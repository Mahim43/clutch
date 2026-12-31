//! Cut a finished file down to the parts worth keeping.
use crate::{export, ff};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};

pub const CANCELLED: &str = "Cancelled";
/// Anything shorter is not a part but a slip of the mouse.
const SHORTEST: f64 = 0.1;

/// In order, without overlaps, inside the file. Parts that touch become one.
pub fn tidy(parts: &[(f64, f64)], length: f64) -> Result<Vec<(f64, f64)>, String> {
    if parts.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
        return Err("That selection is not valid".into());
    }
    let mut all: Vec<_> = parts.iter().map(|p| (p.0.max(0.0), p.1.min(length))).filter(|p| p.1 - p.0 > 0.0).collect();
    all.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out: Vec<(f64, f64)> = vec![];
    for p in all {
        match out.last_mut() {
            Some(l) if p.0 <= l.1 + 0.001 => l.1 = l.1.max(p.1),
            _ => out.push(p),
        }
    }
    out.retain(|p| p.1 - p.0 >= SHORTEST);
    if out.is_empty() { Err("Nothing would be left of this clip".into()) } else { Ok(out) }
}

/// Every part is its own input: ffmpeg jumps straight to it and still starts on
/// the exact frame, so a short cut from a long recording is quick.
fn args(file: &str, parts: &[(f64, f64)], i: &ff::Info, enc: &str, out: &str) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-v", "error", "-nostats", "-progress", "pipe:1"].map(String::from).into();
    let mut add = |x: &[&str]| a.extend(x.iter().map(|s| s.to_string()));
    let mut g = String::new();
    let mut pads = String::new();
    for (n, (from, to)) in parts.iter().enumerate() {
        let len = to - from;
        add(&["-ss", &format!("{from:.4}"), "-t", &format!("{len:.4}"), "-i", file]);
        g += &format!("[{n}:v:0]setpts=PTS-STARTPTS[v{n}];");
        pads += &format!("[v{n}]");
        for t in 0..i.audio_tracks {
            // A few milliseconds of fade, or the seam would click.
            g += &format!("[{n}:a:{t}]asetpts=PTS-STARTPTS,afade=t=in:d=0.004,afade=t=out:st={:.4}:d=0.004[a{n}_{t}];", len - 0.004);
            pads += &format!("[a{n}_{t}]");
        }
    }
    let pix = if enc == "x264" { "yuv420p" } else { "nv12" };
    g += &format!("{pads}concat=n={}:v=1:a={}[vv]", parts.len(), i.audio_tracks);
    (0..i.audio_tracks).for_each(|t| g += &format!("[s{t}]"));
    g += &format!(";[vv]format={pix}[v]");
    add(&["-filter_complex", &g, "-map", "[v]"]);
    (0..i.audio_tracks).for_each(|t| add(&["-map", &format!("[s{t}]")]));
    let fps = if (1.0..=240.0).contains(&i.fps) { i.fps } else { 60.0 };
    add(&["-fps_mode", "cfr", "-r", &fps.to_string()]);
    let codec = if i.hevc && enc != "x264" { "hevc" } else { "h264" };
    // A little more than the original, so the second pass is not visible.
    let mbps = if i.kbps == 0 { 40 } else { (i.kbps as f64 * 1.25 / 1000.0).ceil() as u32 }.clamp(5, 200);
    let enc = ff::encoder_args(enc, codec, mbps, fps.round() as u32);
    add(&enc.iter().map(|s| s.as_str()).collect::<Vec<_>>());
    if codec == "hevc" {
        add(&["-tag:v", "hvc1"]);
    }
    add(&["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", "-f", "mp4", "-y", out]);
    a
}

/// Write the kept parts of `file` to `out`, which must not exist yet.
pub fn cut(ffmpeg: &Path, file: &Path, parts: &[(f64, f64)], encoders: &[&str], out: &Path, stop: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<(), String> {
    let info = ff::info(ffmpeg, file).filter(|i| i.width > 0).ok_or("This file could not be read")?;
    let parts = tidy(parts, info.seconds)?;
    let length: f64 = parts.iter().map(|p| p.1 - p.0).sum();
    let need = (info.kbps.max(1000) as f64 * 1000.0 / 8.0 * length * 1.4) as u64 + (64 << 20);
    if out.parent().and_then(|d| fs4::available_space(d).ok()).is_some_and(|free| free < need) {
        return Err("Not enough free disk space".into());
    }
    let (f, o) = (file.to_string_lossy(), out.to_string_lossy());
    let mut list: Vec<&str> = encoders.iter().copied().filter(|e| *e != "x264").collect();
    list.push("x264");
    let mut last = String::new();
    for enc in list {
        progress(0.0);
        match encode(ffmpeg, &args(&f, &parts, &info, enc, &o), length, stop, progress).and_then(|_| export::verify(ffmpeg, out, length)) {
            Ok(()) => return Ok(()),
            Err(e) => last = e,
        }
        let _ = std::fs::remove_file(out);
        if stop.load(Relaxed) {
            return Err(CANCELLED.into());
        }
    }
    Err(last)
}

fn encode(ffmpeg: &Path, args: &[String], length: f64, stop: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<(), String> {
    let mut child = ff::command(ffmpeg).args(args).stdout(Stdio::piped()).spawn().map_err(|e| format!("could not start ffmpeg: {e}"))?;
    let mut err = child.stderr.take().unwrap();
    let log = std::thread::spawn(move || {
        let mut s = vec![];
        let _ = err.read_to_end(&mut s);
        String::from_utf8_lossy(&s).trim().to_string()
    });
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        if stop.load(Relaxed) {
            let _ = child.kill();
            break;
        }
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
            progress((us / 1e6 / length).clamp(0.0, 1.0) as f32);
        }
    }
    let st = child.wait().map_err(|e| e.to_string())?;
    let log = log.join().unwrap_or_default();
    if stop.load(Relaxed) {
        return Err(CANCELLED.into());
    }
    if st.success() { Ok(()) } else { Err(if log.is_empty() { "ffmpeg could not write the file".into() } else { log }) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_are_put_in_order() {
        assert_eq!(tidy(&[(5.0, 7.0), (0.0, 2.0), (2.0, 3.0)], 6.0).unwrap(), [(0.0, 3.0), (5.0, 6.0)]);
        assert!(tidy(&[(1.0, 1.01)], 6.0).is_err());
        assert!(tidy(&[(f64::NAN, 1.0)], 6.0).is_err());
        assert!(tidy(&[], 6.0).is_err());
    }

    /// One second per grey level, so every frame says where it came from.
    #[test]
    fn keeps_exactly_the_chosen_parts() {
        let ff = Path::new("ffmpeg");
        if ff::run(ff, &["-version"]).is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("clutch-edit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (src, out) = (dir.join("a.mp4"), dir.join("b.part"));
        ff::run(ff, &["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=10,geq=lum='16+20*floor(T)':cb=128:cr=128", "-f", "lavfi", "-i", "sine=440:d=10",
            "-map", "0", "-map", "1", "-map", "1", "-c:v", "libx264", "-g", "60", "-c:a", "aac", "-y", &src.to_string_lossy()]).unwrap();
        let mut seen = 0.0;
        cut(ff, &src, &[(1.5, 3.0), (7.0, 9.5)], &[], &out, &AtomicBool::new(false), &mut |p| seen = p).unwrap();
        assert!(seen > 0.9);
        let i = ff::info(ff, &out).unwrap();
        assert!((i.seconds - 4.0).abs() < 0.05 && i.audio_tracks == 2, "{i:?}");
        let raw = std::process::Command::new(ff).args(["-v", "error", "-i"]).arg(&out).args(["-map", "0:v", "-vf", "crop=2:2,format=yuv420p", "-f", "rawvideo", "-"]).output().unwrap().stdout;
        let secs: Vec<i32> = raw.chunks(6).map(|f| (f[0] as i32 - 16 + 10) / 20).collect();
        let want: Vec<i32> = [(1, 15), (2, 30), (7, 30), (8, 30), (9, 15)].iter().flat_map(|&(s, n)| std::iter::repeat_n(s, n)).collect();
        assert_eq!(secs, want);
        assert_eq!(cut(ff, &src, &[(0.0, 9.0)], &[], &out, &AtomicBool::new(true), &mut |_| {}).unwrap_err(), CANCELLED);
        assert!(!out.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
