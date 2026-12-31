//! Everything that knows how an ffmpeg command line looks.
use crate::config::Settings;
use crate::segments::Format;
use crate::sys::{self, Monitor};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cap {
    /// Windows.Graphics.Capture
    Wgc,
    /// Desktop Duplication
    Dda,
    /// GDI. Slow, last resort.
    Gdi,
}

/// One way of getting pixels into an encoder. The engine tries them in order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub cap: Cap,
    pub enc: &'static str,
    /// Frames stay in video memory from capture to encoder.
    pub gpu: bool,
}

pub const ENCODERS: [&str; 4] = ["nvenc", "amf", "qsv", "x264"];

pub fn plans(s: &Settings, available: &[&'static str], win11: bool) -> Vec<Plan> {
    let mut encs: Vec<&'static str> = ENCODERS.into_iter().filter(|e| available.contains(e)).collect();
    if !encs.contains(&"x264") {
        encs.push("x264");
    }
    // The chosen encoder goes first and the rest stay as a safety net.
    encs.sort_by_key(|e| *e != s.encoder);
    // Both take the whole screen. Windows 10 draws a yellow border around WGC captures.
    let caps = if win11 { [Cap::Wgc, Cap::Dda] } else { [Cap::Dda, Cap::Wgc] };
    let mut out = vec![];
    for enc in encs {
        for cap in caps {
            if matches!(enc, "nvenc" | "amf") {
                out.push(Plan { cap, enc, gpu: true });
            }
            out.push(Plan { cap, enc, gpu: false });
        }
    }
    out.push(Plan { cap: Cap::Gdi, enc: "x264", gpu: false });
    out
}

pub fn output_size(s: &Settings, m: &Monitor) -> (u32, u32) {
    let (w, h) = (m.width.max(2), m.height.max(2));
    if s.height == 0 || s.height >= h {
        return (w & !1, h & !1);
    }
    let nw = (w as f64 * s.height as f64 / h as f64 / 2.0).round() as u32 * 2;
    (nw, s.height & !1)
}

pub fn format_of(s: &Settings, m: &Monitor, p: &Plan) -> Format {
    let (width, height) = output_size(s, m);
    Format {
        width,
        height,
        fps: s.fps,
        // There is no software HEVC encoder fast enough for this.
        codec: if p.enc == "x264" { "h264".into() } else { s.codec.clone() },
        encoder: p.enc.into(),
        tracks: if s.separate_tracks { 3 } else { 1 },
    }
}

pub(crate) fn encoder_args(enc: &str, codec: &str, mbps: u32, fps: u32) -> Vec<String> {
    let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let mut a = match enc {
        "nvenc" => v(&["-c:v", &format!("{codec}_nvenc"), "-preset", "p4", "-tune", "hq", "-rc", "vbr", "-forced-idr", "1", "-no-scenecut", "1"]),
        "amf" => v(&["-c:v", &format!("{codec}_amf"), "-usage", "transcoding", "-quality", "balanced", "-rc", "vbr_peak", "-forced_idr", "1"]),
        "qsv" => v(&["-c:v", &format!("{codec}_qsv"), "-preset", "fast", "-forced_idr", "1"]),
        _ => v(&["-c:v", "libx264", "-preset", "veryfast", "-forced-idr", "1", "-sc_threshold", "0"]),
    };
    a.extend(v(&[
        "-b:v", &format!("{mbps}M"),
        "-maxrate", &format!("{}M", mbps + mbps / 2),
        "-bufsize", &format!("{}M", mbps * 2),
        "-bf", "0",
        "-g", &(fps * 2).to_string(),
    ]));
    a
}

/// Video only. Sound has its own process: ffmpeg holds back any source that runs
/// ahead of the slowest one, so sharing a process with live audio costs frames.
/// `epoch_us` is the wall-clock moment of audio sample 0. The first video frame
/// is stamped with its distance from that moment, which keeps both in sync no
/// matter how long the capture takes to start.
pub fn capture_args(s: &Settings, m: &Monitor, p: &Plan, epoch_us: u64, dir: &Path) -> Vec<String> {
    let f = format_of(s, m, p);
    let (w, h, fps) = (f.width, f.height, s.fps);
    let cursor = s.cursor as u8;
    let mut a: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "warning".into(), "-nostats".into()];
    a.extend(["-progress", "pipe:1", "-stats_period", "1"].map(String::from));
    let mut add = |x: &[&str]| a.extend(x.iter().map(|s| s.to_string()));

    if p.cap != Cap::Gdi {
        add(&["-init_hw_device", &format!("d3d11va=gfx:{}", m.adapter), "-filter_hw_device", "gfx"]);
    }
    if p.cap == Cap::Gdi {
        add(&["-thread_queue_size", "64", "-f", "gdigrab", "-framerate", &fps.to_string(), "-draw_mouse", &cursor.to_string()]);
        add(&["-offset_x", &m.x.to_string(), "-offset_y", &m.y.to_string()]);
        add(&["-video_size", &format!("{}x{}", m.width, m.height), "-i", "desktop"]);
    }

    let stamp = if p.cap == Cap::Gdi {
        // gdigrab already stamps frames with the wall clock.
        add(&["-copyts"]);
        format!("setpts='PTS-{epoch_us}/(1000000*TB)'")
    } else {
        format!(
        "setpts='PTS-STARTPTS+(if(eq(N,0),st(0,RTCTIME-{epoch_us}),0)*0+ld(0))/(1000000*TB)'"
        )
    };
    let mut g = match p.cap {
        Cap::Wgc => format!(
            "gfxcapture=hmonitor={}:max_framerate={fps}:capture_cursor={cursor}:width={w}:height={h}:resize_mode=scale_aspect:scale_mode=bicubic,{stamp}",
            m.handle
        ),
        Cap::Dda => format!("ddagrab=output_idx={}:framerate={fps}:draw_mouse={cursor},{stamp}", m.output),
        Cap::Gdi => format!("[0:v]{stamp}"),
    };
    let scaled = (w, h) != (m.width, m.height);
    if p.gpu {
        if p.cap == Cap::Dda && scaled {
            g += &format!(",scale_d3d11=width={w}:height={h}:format=nv12");
        }
    } else {
        if p.cap != Cap::Gdi {
            g += ",hwdownload,format=bgra";
        }
        let pix = if p.enc == "x264" { "yuv420p" } else { "nv12" };
        g += &format!(",scale={w}:{h}:flags=bilinear:out_color_matrix=bt709:out_range=tv,format={pix}");
    }
    g += "[v]";
    add(&["-filter_complex", &g, "-map", "[v]"]);
    add(&["-fps_mode", "cfr", "-r", &fps.to_string()]);
    if !p.gpu {
        add(&["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]);
    }
    let enc = encoder_args(p.enc, &f.codec, s.bitrate_mbps, fps);
    add(&enc.iter().map(|s| s.as_str()).collect::<Vec<_>>());
    add(&["-force_key_frames", "expr:gte(t,n_forced)"]);
    add(&["-f", "segment", "-segment_time", "1", "-segment_format", "mpegts", "-y"]);
    add(&[&dir.join("%06d.ts").to_string_lossy()]);
    a
}

/// Sound from stdin into its own one-second segments, `a000000.ts` and so on.
/// Sample 0 is the same moment as `epoch_us` in `capture_args`.
pub fn audio_args(s: &Settings, tracks: u32, dir: &Path) -> Vec<String> {
    let mut a: Vec<String> = vec![];
    let mut add = |x: &[&str]| a.extend(x.iter().map(|s| s.to_string()));
    add(&["-hide_banner", "-loglevel", "warning", "-nostats", "-probesize", "32", "-analyzeduration", "0"]);
    add(&["-f", "f32le", "-ar", "48000", "-ac", &(tracks * 2).to_string(), "-i", "pipe:0"]);
    if tracks == 3 {
        add(&["-filter_complex", "[0:a]asplit=3[x][y][z];[x]pan=stereo|c0=c0|c1=c1[a0];[y]pan=stereo|c0=c2|c1=c3[a1];[z]pan=stereo|c0=c4|c1=c5[a2]"]);
        add(&["-map", "[a0]", "-map", "[a1]", "-map", "[a2]"]);
    }
    add(&["-c:a", "aac", "-b:a", &format!("{}k", s.audio_kbps), "-ac", "2"]);
    add(&["-f", "segment", "-segment_time", "1", "-segment_format", "mpegts", "-y"]);
    add(&[&dir.join("a%06d.ts").to_string_lossy()]);
    a
}

pub fn command(ffmpeg: &Path) -> Command {
    let mut c = Command::new(ffmpeg);
    sys::hide_window(&mut c);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    c
}

/// Run to the end and hand back stderr, as an error if ffmpeg failed.
pub fn run(ffmpeg: &Path, args: &[&str]) -> Result<String, String> {
    let o = command(ffmpeg).args(args).output().map_err(|e| format!("could not start ffmpeg: {e}"))?;
    let log = String::from_utf8_lossy(&o.stderr).trim().to_string();
    if o.status.success() { Ok(log) } else { Err(if log.is_empty() { format!("ffmpeg stopped: {}", o.status) } else { log }) }
}

/// Which encoders this PC can really use, found by encoding a few frames.
pub fn probe_encoders(ffmpeg: &Path) -> Vec<&'static str> {
    std::thread::scope(|sc| {
        let jobs: Vec<_> = ENCODERS
            .into_iter()
            .map(|e| {
                sc.spawn(move || {
                    let name = if e == "x264" { "libx264".to_string() } else { format!("h264_{e}") };
                    let ok = run(ffmpeg, &["-v", "error", "-f", "lavfi", "-i", "color=s=640x360:r=30:d=0.2", "-pix_fmt", "nv12", "-c:v", &name, "-f", "null", "-"]).is_ok();
                    ok.then_some(e)
                })
            })
            .collect();
        jobs.into_iter().filter_map(|j| j.join().ok().flatten()).collect()
    })
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Info {
    pub seconds: f64,
    pub width: u32,
    pub height: u32,
    pub audio_tracks: u32,
    pub fps: f64,
    /// Of the picture, in kbit/s. 0 if the file does not say.
    pub kbps: u32,
    pub hevc: bool,
}

pub fn info(ffmpeg: &Path, file: &Path) -> Option<Info> {
    // Without an output ffmpeg always exits with an error; the header is what counts.
    let o = command(ffmpeg).args(["-hide_banner", "-i"]).arg(file).output().ok()?;
    parse_info(&String::from_utf8_lossy(&o.stderr))
}

fn parse_info(log: &str) -> Option<Info> {
    let d = log.split("Duration: ").nth(1)?.split(',').next()?;
    let mut seconds = 0.0;
    for p in d.split(':') {
        seconds = seconds * 60.0 + p.trim().parse::<f64>().ok()?;
    }
    let mut i = Info { seconds, ..Default::default() };
    for l in log.lines().filter(|l| l.contains("Stream #")) {
        if l.contains("Audio:") {
            i.audio_tracks += 1;
        } else if l.contains("Video:") && i.width == 0 {
            i.hevc = l.contains("Video: hevc");
            for part in l.split(',') {
                let mut w = part.split_whitespace();
                match (w.next().and_then(|n| n.parse::<f64>().ok()), w.next()) {
                    (Some(n), Some("fps")) => i.fps = n,
                    (Some(n), Some("kb/s")) => i.kbps = n as u32,
                    _ => {}
                }
            }
            for tok in l.split([' ', ',']) {
                if let Some((w, h)) = tok.split_once('x') {
                    if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
                        (i.width, i.height) = (w, h);
                        break;
                    }
                }
            }
        }
    }
    Some(i)
}

pub fn thumbnail(ffmpeg: &Path, file: &Path, at: f64, width: u32, out: &Path) -> Result<(), String> {
    let (f, o) = (file.to_string_lossy(), out.to_string_lossy());
    run(ffmpeg, &["-v", "error", "-ss", &format!("{at:.2}"), "-i", &f, "-frames:v", "1", "-vf", &format!("scale={width}:-2"), "-q:v", "4", "-update", "1", "-y", &o]).map(|_| ())
}

pub fn find_ffmpeg(beside: &Path) -> PathBuf {
    let p = beside.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
    if p.exists() { p } else { PathBuf::from("ffmpeg") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon() -> Monitor {
        Monitor { width: 2560, height: 1440, handle: 7, ..Default::default() }
    }

    #[test]
    fn scales_down_only() {
        let mut s = Settings { height: 1080, ..Default::default() };
        assert_eq!(output_size(&s, &mon()), (1920, 1080));
        s.height = 2160;
        assert_eq!(output_size(&s, &mon()), (2560, 1440));
    }

    #[test]
    fn chosen_encoder_first_and_always_a_fallback() {
        let s = Settings { encoder: "x264".into(), ..Default::default() };
        let p = plans(&s, &["nvenc", "x264"], true);
        assert_eq!((p[0].enc, p[0].cap), ("x264", Cap::Wgc));
        assert_eq!(p.last().unwrap().cap, Cap::Gdi);
        let p = plans(&Settings::default(), &["nvenc"], false);
        assert_eq!(p[0], Plan { cap: Cap::Dda, enc: "nvenc", gpu: true });
        assert!(p.iter().any(|p| p.enc == "x264"));
    }

    #[test]
    fn software_fallback_never_claims_hevc() {
        let s = Settings { codec: "hevc".into(), ..Default::default() };
        let p = Plan { cap: Cap::Dda, enc: "x264", gpu: false };
        assert_eq!(format_of(&s, &mon(), &p).codec, "h264");
        assert!(capture_args(&s, &mon(), &p, 0, Path::new("d")).contains(&"libx264".to_string()));
    }

    #[test]
    fn reads_header() {
        let i = parse_info("  Duration: 00:02:01.50, start: 0\n  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv), 1920x1080 [SAR 1:1], 40012 kb/s, 60 fps, 60 tbr\n  Stream #0:1: Audio: aac").unwrap();
        assert_eq!(i, Info { seconds: 121.5, width: 1920, height: 1080, audio_tracks: 1, fps: 60.0, kbps: 40012, hevc: false });
    }
}
