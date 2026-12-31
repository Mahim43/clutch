//! The on-disk ring buffer. Each capture process gets a folder `g<epoch ms>`
//! holding `000000.ts`, `000001.ts`, ... of one second each, so the wall-clock
//! time of any segment follows from its folder and its number.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const SEG_MS: u64 = 1000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Format {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub codec: String,
    pub encoder: String,
    pub tracks: u32,
}

#[derive(Clone, Debug)]
pub struct Gen {
    pub epoch_ms: u64,
    pub dir: PathBuf,
    pub format: Format,
    /// Sorted segment numbers present on disk.
    pub segs: Vec<u32>,
}

impl Gen {
    pub fn path(&self, n: u32) -> PathBuf {
        self.dir.join(format!("{n:06}.ts"))
    }
    pub fn audio(&self, n: u32) -> PathBuf {
        audio_path(&self.dir, n)
    }
    pub fn start_of(&self, n: u32) -> u64 {
        self.epoch_ms + n as u64 * SEG_MS
    }
}

pub fn audio_path(dir: &Path, n: u32) -> PathBuf {
    dir.join(format!("a{n:06}.ts"))
}

pub fn create(buffer: &Path, epoch_ms: u64, format: &Format) -> std::io::Result<PathBuf> {
    let dir = buffer.join(format!("g{epoch_ms}"));
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join("format.json"), serde_json::to_vec(format)?)?;
    Ok(dir)
}

pub fn scan(buffer: &Path) -> Vec<Gen> {
    let mut out = vec![];
    for e in std::fs::read_dir(buffer).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(epoch_ms) = name.strip_prefix('g').and_then(|s| s.parse().ok()) else { continue };
        let Some(format) = std::fs::read(e.path().join("format.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
        else {
            continue;
        };
        let mut segs: Vec<u32> = std::fs::read_dir(e.path())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| f.file_name().to_str()?.strip_suffix(".ts")?.parse().ok())
            .collect();
        segs.sort_unstable();
        out.push(Gen { epoch_ms, dir: e.path(), format, segs });
    }
    out.sort_by_key(|g| g.epoch_ms);
    out
}

/// Segments that overlap `[from, to)`, grouped by capture process. Neighbouring
/// groups with one format can be joined into one file, so they share a run.
pub fn select(gens: &[Gen], from: u64, to: u64) -> Vec<Vec<Gen>> {
    let mut runs: Vec<Vec<Gen>> = vec![];
    for g in gens {
        let segs: Vec<u32> = g
            .segs
            .iter()
            .copied()
            .filter(|&n| g.start_of(n) + SEG_MS > from && g.start_of(n) < to)
            .collect();
        if segs.is_empty() {
            continue;
        }
        let part = Gen { segs, ..g.clone() };
        match runs.last_mut() {
            Some(r) if r[0].format == part.format => r.push(part),
            _ => runs.push(vec![part]),
        }
    }
    runs
}

/// Drop segments that ended before `keep_from`, and folders left empty.
/// `live` is the folder that ffmpeg is still writing to.
pub fn prune(gens: &[Gen], keep_from: u64, live: Option<u64>) {
    for g in gens {
        let mut left = g.segs.len();
        for &n in &g.segs {
            if g.start_of(n) + SEG_MS <= keep_from && std::fs::remove_file(g.path(n)).is_ok() {
                let _ = std::fs::remove_file(g.audio(n));
                left -= 1;
            }
        }
        if left == 0 && live != Some(g.epoch_ms) {
            let _ = std::fs::remove_dir_all(&g.dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fmt(w: u32) -> Format {
        Format { width: w, height: 2, fps: 60, codec: "h264".into(), encoder: "x".into(), tracks: 1 }
    }
    fn gen(epoch_ms: u64, segs: std::ops::Range<u32>, w: u32) -> Gen {
        Gen { epoch_ms, dir: PathBuf::from(format!("g{epoch_ms}")), format: fmt(w), segs: segs.collect() }
    }

    #[test]
    fn selects_the_last_n_seconds() {
        let runs = select(&[gen(10_000, 0..100, 1)], 70_500, 100_200);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0][0].segs.first(), Some(&60));
        assert_eq!(runs[0][0].segs.last(), Some(&90));
    }

    #[test]
    fn joins_restarts_but_splits_on_format_change() {
        let g = [gen(0, 0..5, 1), gen(6_000, 0..5, 1), gen(20_000, 0..5, 2)];
        let runs = select(&g, 0, 99_000);
        assert_eq!(runs.iter().map(|r| r.len()).collect::<Vec<_>>(), [2, 1]);
    }

    #[test]
    fn prune_keeps_what_is_needed() {
        let tmp = std::env::temp_dir().join(format!("clutch-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let old = create(&tmp, 1_000, &fmt(1)).unwrap();
        std::fs::write(old.join("000000.ts"), b"x").unwrap();
        let live = create(&tmp, 10_000, &fmt(1)).unwrap();
        for n in 0..5 {
            std::fs::write(live.join(format!("{n:06}.ts")), b"x").unwrap();
        }
        prune(&scan(&tmp), 12_000, Some(10_000));
        let left = scan(&tmp);
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].segs, [2, 3, 4]);
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
