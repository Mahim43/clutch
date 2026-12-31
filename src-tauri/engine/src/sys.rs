//! Windows pieces: monitors, audio devices, child processes. The other
//! platforms get stubs so the rest of the engine can be tested anywhere.
use crate::audio::Mixer;
use serde::Serialize;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Monitor {
    pub id: String,
    pub adapter: u32,
    pub output: u32,
    #[serde(skip)]
    pub handle: u64,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub hz: u32,
    pub primary: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
}

/// What the audio threads should be doing right now.
#[derive(Default)]
pub struct AudioControl {
    pub active: AtomicBool,
    pub system: AtomicBool,
    pub mic: AtomicBool,
    pub mic_device: Mutex<String>,
    pub system_error: Mutex<Option<String>>,
    pub mic_error: Mutex<Option<String>>,
    /// For the report.
    pub mic_format: Mutex<String>,
}

#[cfg(windows)]
pub use win::*;

#[cfg(windows)]
mod win {
    use super::*;
    use crate::audio;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};
    use std::sync::atomic::Ordering::Relaxed;
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    use windows::Win32::Graphics::Gdi::{EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS};
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;
    use windows::Win32::System::JobObjects::*;
    use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
    use windows::Win32::System::Threading::*;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    pub fn hide_window(c: &mut Command) {
        c.creation_flags(CREATE_NO_WINDOW.0);
    }

    /// Children die with us, even if this process is killed.
    pub fn tie_to_us(child: &Child) {
        static JOB: OnceLock<usize> = OnceLock::new();
        unsafe {
            let job = *JOB.get_or_init(|| {
                let Ok(job) = CreateJobObjectW(None, PCWSTR::null()) else { return 0 };
                let mut i = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                i.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let _ = SetInformationJobObject(job, JobObjectExtendedLimitInformation, &i as *const _ as _, size_of_val(&i) as u32);
                job.0 as usize
            });
            if job != 0 {
                let _ = AssignProcessToJobObject(HANDLE(job as _), HANDLE(child.as_raw_handle()));
            }
        }
    }

    pub fn raise_priority(child: &Child) {
        unsafe {
            let h = HANDLE(child.as_raw_handle());
            let _ = SetPriorityClass(h, ABOVE_NORMAL_PRIORITY_CLASS);
            // A game can fill the graphics card and starve the capture. Ask Windows
            // to serve us first, as other recorders do. Refusal is fine.
            use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
            if let Ok(gdi) = LoadLibraryW(windows::core::w!("gdi32.dll")) {
                if let Some(f) = GetProcAddress(gdi, windows::core::s!("D3DKMTSetProcessSchedulingPriorityClass")) {
                    let set: unsafe extern "system" fn(HANDLE, i32) -> i32 = std::mem::transmute(f);
                    const HIGH: i32 = 4;
                    const ABOVE_NORMAL: i32 = 3;
                    if set(h, HIGH) < 0 {
                        set(h, ABOVE_NORMAL);
                    }
                }
            }
        }
    }

    pub fn is_win11() -> bool {
        #[link(name = "ntdll")]
        extern "system" {
            fn RtlGetNtVersionNumbers(major: *mut u32, minor: *mut u32, build: *mut u32);
        }
        let (mut a, mut b, mut c) = (0, 0, 0);
        unsafe { RtlGetNtVersionNumbers(&mut a, &mut b, &mut c) };
        a >= 10 && (c & 0xFFFF) >= 22000
    }

    pub fn monitors() -> Vec<Monitor> {
        let mut out = vec![];
        unsafe {
            let Ok(f) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
            for ai in 0.. {
                let Ok(a) = f.EnumAdapters1(ai) else { break };
                for oi in 0.. {
                    let Ok(o) = a.EnumOutputs(oi) else { break };
                    let Ok(d) = o.GetDesc() else { continue };
                    if !d.AttachedToDesktop.as_bool() {
                        continue;
                    }
                    let r = d.DesktopCoordinates;
                    let mut m = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
                    let _ = EnumDisplaySettingsW(PCWSTR(d.DeviceName.as_ptr()), ENUM_CURRENT_SETTINGS, &mut m);
                    out.push(Monitor {
                        id: String::from_utf16_lossy(&d.DeviceName).trim_end_matches('\0').to_string(),
                        adapter: ai,
                        output: oi,
                        handle: d.Monitor.0 as u64,
                        x: r.left,
                        y: r.top,
                        width: (r.right - r.left) as u32,
                        height: (r.bottom - r.top) as u32,
                        hz: m.dmDisplayFrequency,
                        primary: r.left == 0 && r.top == 0,
                    });
                }
            }
        }
        out.sort_by_key(|m| !m.primary);
        out
    }

    /// Program name of the window in front, such as `VALORANT-Win64-Shipping`.
    pub fn foreground_app() -> Option<String> {
        unsafe {
            let w: HWND = GetForegroundWindow();
            let mut pid = 0;
            GetWindowThreadProcessId(w, Some(&mut pid));
            if pid == 0 || pid == std::process::id() {
                return None;
            }
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let r = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n);
            let _ = CloseHandle(h);
            r.ok()?;
            let path = String::from_utf16_lossy(&buf[..n as usize]);
            Some(std::path::Path::new(&path).file_stem()?.to_string_lossy().into_owned())
        }
    }

    pub fn local_stamp(_ms: u64) -> String {
        let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
        format!("{:04}-{:02}-{:02} {:02}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond)
    }

    fn shell(verb: &str, file: &str, args: &str) -> Result<(), String> {
        use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let r = unsafe { ShellExecuteW(None, &HSTRING::from(verb), &HSTRING::from(file), &HSTRING::from(args), PCWSTR::null(), SW_SHOWNORMAL) };
        if r.0 as usize > 32 { Ok(()) } else { Err("Windows could not open it".into()) }
    }
    /// Windows remembers icons per file, so a new one can stay hidden after an update.
    /// Give the taskbar ours directly, and drop the remembered ones when `renew` is set.
    pub fn show_icon(window: isize, renew: bool) {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::Shell::{ExtractIconExW, SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_IDLIST, SHCNF_PATHW};
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageW, HICON, ICON_BIG, WM_SETICON};
        let Ok(exe) = std::env::current_exe() else { return };
        let exe = HSTRING::from(exe.as_os_str());
        unsafe {
            let mut big = HICON::default();
            // The icon has to live as long as the window, so it is never freed.
            if ExtractIconExW(&exe, 0, Some(&mut big), None, 1) > 0 && !big.is_invalid() {
                SendMessageW(HWND(window as _), WM_SETICON, Some(WPARAM(ICON_BIG as usize)), Some(LPARAM(big.0 as isize)));
            }
            if renew {
                SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW, Some(exe.as_ptr() as _), None);
                SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
            }
        }
    }

    pub fn open(p: &Path) -> Result<(), String> {
        shell("open", &p.to_string_lossy(), "")
    }
    pub fn reveal(p: &Path) -> Result<(), String> {
        shell("open", "explorer.exe", &format!("/select,\"{}\"", p.display()))
    }

    /// Move files to the Recycle Bin.
    pub fn recycle(paths: &[PathBuf]) -> Result<(), String> {
        use windows::Win32::UI::Shell::*;
        if paths.is_empty() {
            return Ok(());
        }
        let mut from: Vec<u16> = vec![];
        for p in paths {
            from.extend(p.to_string_lossy().encode_utf16());
            from.push(0);
        }
        from.push(0);
        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: PCWSTR(from.as_ptr()),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT).0 as u16,
            ..Default::default()
        };
        let r = unsafe { SHFileOperationW(&mut op) };
        if r == 0 && !op.fAnyOperationsAborted.as_bool() { Ok(()) } else { Err("Could not delete. The file may be open somewhere".into()) }
    }

    fn com() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    pub fn mics() -> Vec<Device> {
        std::thread::spawn(|| unsafe {
            com();
            let list = || -> windows::core::Result<Vec<Device>> {
                let e: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let c = e.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
                let mut out = vec![];
                for i in 0..c.GetCount()? {
                    let d = c.Item(i)?;
                    let v = d.OpenPropertyStore(STGM_READ)?.GetValue(&PKEY_Device_FriendlyName)?;
                    let v = &v.Anonymous.Anonymous;
                    let name = if v.vt.0 == 31 && !v.Anonymous.pwszVal.is_null() {
                        v.Anonymous.pwszVal.to_string().unwrap_or_default()
                    } else {
                        "Microphone".into()
                    };
                    out.push(Device { id: device_id(&d)?, name });
                }
                Ok(out)
            };
            list().unwrap_or_default()
        })
        .join()
        .unwrap_or_default()
    }

    unsafe fn device_id(d: &IMMDevice) -> windows::core::Result<String> {
        let p = d.GetId()?;
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as _));
        Ok(s)
    }

    pub fn start_audio(mixer: Arc<Mixer>, ctl: Arc<AudioControl>) {
        audio::base();
        for mic in [false, true] {
            let (mixer, ctl) = (mixer.clone(), ctl.clone());
            std::thread::spawn(move || {
                com();
                loop {
                    if wanted(&ctl, mic) {
                        let r = unsafe { capture(&mixer, &ctl, mic) };
                        let slot = if mic { &ctl.mic_error } else { &ctl.system_error };
                        *slot.lock().unwrap() = r.err().map(|e| format!("{} (0x{:08X})", e.message(), e.code().0).trim().to_string());
                    }
                    std::thread::sleep(Duration::from_millis(300));
                }
            });
        }
    }

    fn wanted(c: &AudioControl, mic: bool) -> bool {
        c.active.load(Relaxed) && if mic { &c.mic } else { &c.system }.load(Relaxed)
    }

    /// Capture until the source is switched off or the default device changes.
    unsafe fn capture(mixer: &Mixer, ctl: &AudioControl, mic: bool) -> windows::core::Result<()> {
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let wish = if mic { ctl.mic_device.lock().unwrap().clone() } else { String::new() };
        let default = || en.GetDefaultAudioEndpoint(if mic { eCapture } else { eRender }, if mic { eCommunications } else { eConsole });
        let dev = if wish.is_empty() {
            default()?
        } else {
            // Unplugged? Use the default until it is back.
            match en.GetDevice(&HSTRING::from(&wish)) {
                Ok(d) if d.GetState()? == DEVICE_STATE_ACTIVE => d,
                _ => default()?,
            }
        };
        let id = device_id(&dev)?;
        let client: IAudioClient = dev.Activate(CLSCTX_ALL, None)?;
        let fmt = WAVEFORMATEX {
            wFormatTag: 3, // IEEE float
            nChannels: 2,
            nSamplesPerSec: audio::RATE as u32,
            nAvgBytesPerSec: audio::RATE as u32 * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        let ours = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        let mut convert = audio::Convert::new(audio::RATE as u32, 2);
        if mic {
            // Take the microphone in its own format, the way OBS does. Asking Windows for
            // another one can keep effects such as noise suppression from being applied.
            let own = client.GetMixFormat()?;
            let (tag, bits, rate, ch) = ((*own).wFormatTag, (*own).wBitsPerSample, (*own).nSamplesPerSec, (*own).nChannels);
            let float = tag == 3 || tag == 0xFFFE && std::ptr::read_unaligned(std::ptr::addr_of!((*(own as *const WAVEFORMATEXTENSIBLE)).SubFormat)).data1 == 3;
            let r = if float && bits == 32 {
                convert = audio::Convert::new(rate, ch);
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 2_000_000, 0, own, None)
            } else {
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, ours, 2_000_000, 0, &fmt, None)
            };
            CoTaskMemFree(Some(own as _));
            r?;
            *ctl.mic_format.lock().unwrap() = format!("{rate} Hz, {ch} channels, {bits} bit, own format {}, {}", float && bits == 32, if wish.is_empty() { "default device" } else { "chosen device" });
        } else {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, ours | AUDCLNT_STREAMFLAGS_LOOPBACK, 2_000_000, 0, &fmt, None)?;
        }
        let (rate, channels) = (convert.rate, convert.channels);
        let cap: IAudioCaptureClient = client.GetService()?;
        client.Start()?;
        *if mic { &ctl.mic_error } else { &ctl.system_error }.lock().unwrap() = None;
        let line = if mic { &mixer.mic } else { &mixer.system };

        let mut freq = 0i64;
        QueryPerformanceFrequency(&mut freq)?;
        let mut frames: Vec<[f32; 2]> = vec![];
        let mut checked = Instant::now();
        while wanted(ctl, mic) {
            loop {
                if cap.GetNextPacketSize()? == 0 {
                    break;
                }
                let (mut data, mut n, mut fl, mut qpc) = (std::ptr::null_mut(), 0u32, 0u32, 0u64);
                cap.GetBuffer(&mut data, &mut n, &mut fl, None, Some(&mut qpc))?;
                frames.clear();
                if fl & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    convert.run(&vec![0.0; n as usize * channels], &mut frames);
                } else {
                    convert.run(std::slice::from_raw_parts(data as *const f32, n as usize * channels), &mut frames);
                }
                cap.ReleaseBuffer(n)?;

                // The packet's own timestamp, in 100 ns units of the same clock.
                let now = Instant::now();
                let mut c = 0i64;
                QueryPerformanceCounter(&mut c)?;
                let now100 = (c as i128 * 10_000_000 / freq as i128) as i64;
                let mut age = now100 - qpc as i64;
                let bad = fl & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 != 0 || !(0..10_000_000).contains(&age);
                if bad {
                    age = n as i64 * 10_000_000 / rate as i64;
                }
                let at = audio::frame_at(now).saturating_sub((age as u64) * audio::RATE / 10_000_000);
                if bad { line.push_next(at, &frames) } else { line.push(at, &frames) }
            }
            if checked.elapsed() > Duration::from_secs(1) {
                checked = Instant::now();
                let changed = if mic {
                    *ctl.mic_device.lock().unwrap() != wish
                } else {
                    false
                };
                if changed || (wish.is_empty() && device_id(&default()?)? != id) {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(8));
        }
        let _ = client.Stop();
        Ok(())
    }
}

#[cfg(not(windows))]
mod stub {
    use super::*;
    use std::process::{Child, Command};
    pub fn hide_window(_: &mut Command) {}
    pub fn tie_to_us(_: &Child) {}
    pub fn raise_priority(_: &Child) {}
    pub fn show_icon(_: isize, _: bool) {}
    pub fn open(_: &Path) -> Result<(), String> {
        Err("only on Windows".into())
    }
    pub fn reveal(p: &Path) -> Result<(), String> {
        open(p)
    }
    pub fn recycle(_: &[PathBuf]) -> Result<(), String> {
        Err("only on Windows".into())
    }
    pub fn is_win11() -> bool {
        true
    }
    pub fn monitors() -> Vec<Monitor> {
        vec![]
    }
    pub fn mics() -> Vec<Device> {
        vec![]
    }
    pub fn foreground_app() -> Option<String> {
        None
    }
    pub fn local_stamp(ms: u64) -> String {
        ms.to_string()
    }
    pub fn start_audio(_: Arc<Mixer>, _: Arc<AudioControl>) {}
}
#[cfg(not(windows))]
pub use stub::*;
