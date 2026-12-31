//! End-to-end run of the engine. Flashes a window and plays a synthetic beep at
//! the same wall-clock moments so the result can be checked for A/V sync.
//! Usage: scenario <ffmpeg> <workdir> <steps>, steps like `w14,clip,rec,w5,kill,w6,stop,w3`. `set` changes a video setting.
use clutch_engine::{audio, config::Settings, engine::Engine};
use std::{path::PathBuf, process::Command, sync::Arc, time::{Duration, Instant}};

fn on() -> bool {
    clutch_engine::engine::now_ms() % 2000 < 200
}

#[cfg(windows)]
fn flash() {
    use windows::{core::w, Win32::{Foundation::*, Graphics::Gdi::*, UI::WindowsAndMessaging::*}};
    unsafe {
        let h = CreateWindowExW(WS_EX_TOPMOST, w!("STATIC"), w!(""), WS_POPUP | WS_VISIBLE, 0, 0, 1280, 720, None, None, None, None).unwrap();
        let (a, b) = (CreateSolidBrush(COLORREF(0xffffff)), CreateSolidBrush(COLORREF(0x201008)));
        let r = RECT { left: 0, top: 0, right: 1280, bottom: 720 };
        let mut m = MSG::default();
        loop {
            while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() { DispatchMessageW(&m); }
            let dc = GetDC(Some(h));
            FillRect(dc, &r, if on() { a } else { b });
            ReleaseDC(Some(h), dc);
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
#[cfg(not(windows))]
fn flash() {}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let work = PathBuf::from(&a[2]);
    let mut s: Settings = std::env::var("CLUTCH_SETTINGS").ok().map(|j| serde_json::from_str(&j).unwrap())
        .unwrap_or(Settings { replay_secs: 10, fps: 30, height: 360, bitrate_mbps: 4, mic_on: false, ..Default::default() });
    s.buffer_dir = work.join("buffer");
    s.output_dir = work.join("out");
    let fake = std::env::var("REAL_AUDIO").is_err();
    (s.system_on, s.replay_on) = (true, true);
    println!("monitors {:?}\nmics {:?}", clutch_engine::sys::monitors(), clutch_engine::sys::mics());
    let e = Engine::start(s, a[1].clone().into(), Arc::new(|ev| println!("EVENT {ev:?}")));
    std::thread::spawn(flash);
    if fake {
        let m = e.mixer.clone();
        std::thread::spawn(move || loop {
            let at = audio::frame_at(Instant::now());
            let v = if on() { 0.5 } else { 0.0 };
            let f: Vec<[f32; 2]> = (0..480).map(|i| [v * ((at + i) as f32 * 0.13).sin(); 2]).collect();
            m.system.push(at, &f);
            std::thread::sleep(Duration::from_millis(10));
        });
    }
    for step in a[3].split(',') {
        match step {
            "clip" => println!("clip {:?}", e.save_clip()),
            "rec" => println!("rec {:?}", e.start_recording()),
            "stop" => println!("stop {:?}", e.stop_recording()),
            "off" | "on" => { let mut s = e.settings(); s.replay_on = step == "on"; e.set_settings(s) }
            "set" => { let mut s = e.settings(); s.bitrate_mbps += 1; e.set_settings(s) }
            "test" | "quiet" => e.set_mic_test(step == "test"),
            "kill" => { let _ = Command::new("taskkill").args(["/f", "/im", "ffmpeg.exe"]).status(); }
            "crash" => { println!("crash"); std::process::exit(9) }
            w => std::thread::sleep(Duration::from_secs(w[1..].parse().unwrap())),
        }
        let s = e.status();
        println!("[{step}] cap={} buf={}s rec={:?} {}/{} {}x{} slow={:?} lvl={:.2} problem={:?} audio={:?}", s.capturing, s.buffered_secs, s.recording_since, s.encoder, s.method, s.width, s.height, s.slow_fps, s.system_level, s.problem, s.audio_problem);
    }
    e.shutdown();
    println!("{}", e.report().lines().take(7).collect::<Vec<_>>().join("\n"));
    println!("done, encoders {:?}", e.status().encoders);
}
