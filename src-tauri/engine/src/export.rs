//! Turn buffered segments into a finished MP4, and prove that it plays before
//! anything reports success.
use crate::ff;
use crate::segments::Gen;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// First free name: `base.mp4`, `base (2).mp4`, ...
pub fn free_path(dir: &Path, base: &str, ext: &str) -> PathBuf {
    (1..)
        .map(|n| dir.join(if n == 1 { format!("{base}.{ext}") } else { format!("{base} ({n}).{ext}") }))
        .find(|p| !p.exists() && !p.with_extension("part").exists())
        .unwrap()
}

fn feed(g: &Gen, mut to: impl Write, done: &mut dyn FnMut(u64)) -> std::io::Result<()> {
    let mut buf = vec![0u8; 1 << 20];
    for &n in &g.segs {
        // A segment can be missing only if someone emptied the folder by hand.
        let Ok(mut f) = std::fs::File::open(g.path(n)) else { continue };
        loop {
            let k = f.read(&mut buf)?;
            if k == 0 {
                break;
            }
            to.write_all(&buf[..k])?;
            done(k as u64);
        }
    }
    Ok(())
}

fn remux(ffmpeg: &Path, g: &Gen, extra: &[&str], out: &Path, done: &mut dyn FnMut(u64)) -> Result<(), String> {
    // Sound is small, so its pieces are joined on disk. The video goes through stdin.
    let sound = out.with_extension("sound");
    let has_sound = join_audio(g, &sound).map_err(|e| format!("could not write the sound: {e}"))?;
    let result = remux_with(ffmpeg, g, has_sound.then_some(sound.as_path()), extra, out, done);
    let _ = std::fs::remove_file(sound);
    result
}

fn join_audio(g: &Gen, to: &Path) -> std::io::Result<bool> {
    let mut out = std::fs::File::create(to)?;
    let mut any = 0;
    for &n in &g.segs {
        if let Ok(mut f) = std::fs::File::open(g.audio(n)) {
            any += std::io::copy(&mut f, &mut out)?;
        }
    }
    Ok(any > 0)
}

fn remux_with(ffmpeg: &Path, g: &Gen, sound: Option<&Path>, extra: &[&str], out: &Path, done: &mut dyn FnMut(u64)) -> Result<(), String> {
    let mut c = ff::command(ffmpeg);
    // Both carry times on one clock, and -copyts keeps them that way.
    c.args(["-hide_banner", "-v", "error", "-copyts", "-probesize", "20M", "-analyzeduration", "3M", "-f", "mpegts", "-i", "pipe:0"]);
    if let Some(s) = sound {
        c.args(["-f", "mpegts", "-i"]).arg(s).args(["-map", "0:v", "-map", "1:a"]);
    } else {
        c.args(["-map", "0:v"]);
    }
    c.args(["-avoid_negative_ts", "make_zero", "-c", "copy"]).args(extra).arg("-y").arg(out).stdin(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("could not start ffmpeg: {e}"))?;
    let mut err = child.stderr.take().unwrap();
    let log = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = err.read_to_end(&mut s);
        String::from_utf8_lossy(&s).trim().to_string()
    });
    let fed = feed(g, child.stdin.take().unwrap(), done);
    let st = child.wait().map_err(|e| e.to_string())?;
    let log = log.join().unwrap_or_default();
    if !st.success() {
        return Err(if log.is_empty() { "ffmpeg could not write the file".into() } else { log });
    }
    fed.map_err(|e| e.to_string())
}

#[derive(Debug)]
pub struct Failure {
    pub message: String,
    /// The footage still exists as a raw file next to the target.
    pub kept: bool,
}

/// `run` must share one format. `progress` gets 0 to 1.
pub fn export(ffmpeg: &Path, run: &[Gen], out: &Path, faststart: bool, progress: &mut dyn FnMut(f32)) -> Result<(), Failure> {
    let total: u64 = run.iter().flat_map(|g| g.segs.iter().map(|&n| g.path(n))).filter_map(|p| p.metadata().ok()).map(|m| m.len()).sum();
    let mut fed = 0u64;
    let mut done = |n: u64| {
        fed += n;
        progress((fed as f32 / total.max(1) as f32).min(1.0));
    };
    if let Some(d) = out.parent() {
        std::fs::create_dir_all(d).map_err(|e| Failure { message: format!("could not create {}: {e}", d.display()), kept: false })?;
        let free = fs4::available_space(d).unwrap_or(u64::MAX);
        if free < total * if run.len() > 1 { 2 } else { 1 } + (64 << 20) {
            return Err(Failure { message: "not enough free disk space".into(), kept: false });
        }
    }
    let part = out.with_extension("part");
    let mut args = vec!["-f", "mp4"];
    if run[0].format.codec == "hevc" {
        args.extend(["-tag:v", "hvc1"]);
    }
    if faststart {
        args.extend(["-movflags", "+faststart"]);
    }

    let result = if let [g] = run {
        remux(ffmpeg, g, &args, &part, &mut done)
    } else {
        // The capture restarted in between. Clean up each stretch, then join them.
        let mut tmp = vec![];
        let r = (|| {
            for (i, g) in run.iter().enumerate() {
                let t = out.with_extension(format!("join{i}"));
                tmp.push(t.clone());
                remux(ffmpeg, g, &["-f", "mpegts"], &t, &mut done)?;
            }
            let list = out.with_extension("joinlist");
            let text: String = tmp
                .iter()
                .map(|t| format!("file '{}'\n", t.to_string_lossy().replace('\\', "/").replace('\'', "'\\''")))
                .collect();
            tmp.push(list.clone());
            std::fs::write(&list, text).map_err(|e| e.to_string())?;
            let (l, p) = (list.to_string_lossy(), part.to_string_lossy());
            let mut a = vec!["-hide_banner", "-v", "error", "-f", "concat", "-safe", "0", "-i", &l, "-map", "0", "-c", "copy"];
            a.extend(&args);
            a.extend(["-y", &p]);
            ff::run(ffmpeg, &a).map(|_| ())
        })();
        for t in tmp {
            let _ = std::fs::remove_file(t);
        }
        r
    };

    let secs: usize = run.iter().map(|g| g.segs.len()).sum();
    let result = result.and_then(|_| verify(ffmpeg, &part, secs as f64)).and_then(|_| {
        std::fs::rename(&part, out).map_err(|e| format!("could not name the file: {e}"))
    });
    if let Err(e) = &result {
        let _ = std::fs::remove_file(&part);
        // Never lose footage: MPEG-TS pieces can simply be put end to end.
        let raw = out.with_extension("ts");
        let saved = std::fs::File::create(&raw).and_then(|mut f| run.iter().try_for_each(|g| feed(g, &mut f, &mut |_| {})));
        if saved.is_err() {
            let _ = std::fs::remove_file(&raw);
            return Err(Failure { message: e.clone(), kept: false });
        }
        return Err(Failure { message: format!("{e}. The raw footage was kept as {}", raw.display()), kept: true });
    }
    Ok(())
}

/// The index must read back whole, the length must match what was captured, and
/// the start and the end must decode. Decoding is in software on purpose, so a
/// GPU driver fault cannot hide or cause a failure here.
pub fn verify(ffmpeg: &Path, file: &Path, expect_secs: f64) -> Result<(), String> {
    let i = ff::info(ffmpeg, file).ok_or("the saved file could not be read back")?;
    if i.width == 0 || i.seconds < (expect_secs - 3.0).min(expect_secs * 0.8) {
        return Err(format!("the saved file is incomplete ({:.0}s of {expect_secs:.0}s)", i.seconds));
    }
    let f = file.to_string_lossy();
    for args in [
        vec!["-v", "error", "-xerror", "-t", "1", "-i", &f, "-f", "null", "-"],
        vec!["-v", "error", "-xerror", "-sseof", "-1", "-i", &f, "-f", "null", "-"],
    ] {
        ff::run(ffmpeg, &args).map_err(|e| format!("the saved file does not play back: {e}"))?;
    }
    Ok(())
}
