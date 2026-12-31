//! Finished files on disk, plus the small facts we keep about them.
use clutch_engine::{config::write_atomic, edit, export::free_path, ff, sys};
use serde::{Deserialize, Serialize};
use std::collections::{hash_map::DefaultHasher, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub path: PathBuf,
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    pub modified: u64,
    pub favorite: bool,
    pub meta: Option<Meta>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub secs: f64,
    pub width: u32,
    pub height: u32,
    pub thumb: Option<PathBuf>,
}

#[derive(Default, Serialize, Deserialize)]
struct Notes {
    favorites: HashSet<PathBuf>,
    /// Files this app wrote. Only these may ever be removed by the size limit.
    ours: HashSet<PathBuf>,
}

pub struct Library {
    dir: PathBuf,
    ffmpeg: PathBuf,
    notes: Mutex<Notes>,
    scanning: Arc<AtomicBool>,
}

/// Refuse anything that is not an MP4 inside the output folder.
pub fn owned(root: &Path, p: &Path) -> Result<(), String> {
    let ok = p.extension().is_some_and(|e| e == "mp4")
        && matches!((p.canonicalize(), root.canonicalize()), (Ok(p), Ok(r)) if p.starts_with(&r));
    if ok { Ok(()) } else { Err("That file is no longer in the library".into()) }
}

fn clean_name(name: &str) -> Result<String, String> {
    let n = name.trim().trim_end_matches('.').trim();
    if n.is_empty() {
        return Err("Type a name first".into());
    }
    if n.len() > 150 || n.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c)) {
        return Err(r#"Names cannot contain < > : " / \ | ? *"#.into());
    }
    Ok(n.into())
}

impl Library {
    pub fn new(dir: PathBuf, ffmpeg: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(dir.join("thumbs"));
        let notes = std::fs::read(dir.join("notes.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { dir, ffmpeg, notes: Mutex::new(notes), scanning: Default::default() }
    }

    pub fn thumbs(&self) -> PathBuf {
        self.dir.join("thumbs")
    }

    fn keep(&self, n: &Notes) -> Result<(), String> {
        write_atomic(&self.dir.join("notes.json"), &serde_json::to_vec(n).unwrap()).map_err(|e| e.to_string())
    }

    fn scan(&self, root: &Path) -> Vec<Item> {
        let notes = self.notes.lock().unwrap();
        let mut out = vec![];
        for (kind, sub) in [("clip", "Clips"), ("recording", "Recordings")] {
            for e in std::fs::read_dir(root.join(sub)).into_iter().flatten().flatten() {
                let path = e.path();
                let Ok(m) = e.metadata() else { continue };
                if !m.is_file() || path.extension().is_none_or(|x| x != "mp4") {
                    continue;
                }
                let modified = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
                let base = self.cache_base(&path, m.len(), modified);
                out.push(Item {
                    name: path.file_stem().unwrap_or_default().to_string_lossy().into_owned(),
                    kind,
                    size: m.len(),
                    modified,
                    favorite: notes.favorites.contains(&path),
                    meta: std::fs::read(base.with_extension("json")).ok().and_then(|b| serde_json::from_slice(&b).ok()),
                    path,
                });
            }
        }
        out.sort_by_key(|i| std::cmp::Reverse(i.modified));
        out
    }

    /// The name is left out, so a rename keeps its thumbnail.
    fn cache_base(&self, path: &Path, size: u64, modified: u64) -> PathBuf {
        let mut h = DefaultHasher::new();
        (path.parent(), size, modified).hash(&mut h);
        self.thumbs().join(format!("{:016x}", h.finish()))
    }

    /// Returns at once. Missing lengths and thumbnails are made in the
    /// background, and `changed` is called as they appear.
    pub fn list(self: &Arc<Self>, root: &Path, changed: impl Fn() + Send + 'static) -> Vec<Item> {
        let items = self.scan(root);
        let todo: Vec<Item> = items.iter().filter(|i| i.meta.is_none()).cloned().collect();
        if !todo.is_empty() && !self.scanning.swap(true, SeqCst) {
            let me = self.clone();
            std::thread::spawn(move || {
                for i in todo {
                    let base = me.cache_base(&i.path, i.size, i.modified);
                    let jpg = base.with_extension("jpg");
                    let info = ff::info(&me.ffmpeg, &i.path).unwrap_or_default();
                    // Clips end on the moment that mattered, so show that.
                    let at = if i.kind == "clip" { (info.seconds - 5.0).max(0.0) } else { info.seconds / 3.0 };
                    let thumb = ff::thumbnail(&me.ffmpeg, &i.path, at, 480, &jpg).is_ok().then_some(jpg);
                    let meta = Meta { secs: info.seconds, width: info.width, height: info.height, thumb };
                    let _ = write_atomic(&base.with_extension("json"), &serde_json::to_vec(&meta).unwrap());
                    me.scanning.store(false, SeqCst);
                    changed();
                    me.scanning.store(true, SeqCst);
                }
                me.scanning.store(false, SeqCst);
                changed();
            });
        }
        items
    }

    /// Small pictures spread over the file, for the editor's timeline.
    pub fn strip(&self, root: &Path, path: &Path) -> Result<Vec<PathBuf>, String> {
        const COUNT: usize = 12;
        owned(root, path)?;
        let m = path.metadata().map_err(|e| e.to_string())?;
        let modified = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        let base = self.cache_base(path, m.len(), modified);
        let name = |i: usize| base.with_extension(format!("{i:02}.jpg"));
        if !name(COUNT - 1).exists() {
            let secs = ff::info(&self.ffmpeg, path).ok_or("This file could not be read")?.seconds;
            // A few at a time, so a game in the background does not notice.
            for group in (0..COUNT).collect::<Vec<_>>().chunks(3) {
                std::thread::scope(|sc| {
                    for &i in group {
                        let to = name(i);
                        sc.spawn(move || ff::thumbnail(&self.ffmpeg, path, secs * (i as f64 + 0.5) / COUNT as f64, 160, &to));
                    }
                });
            }
        }
        Ok((0..COUNT).map(name).filter(|p| p.exists()).collect())
    }

    /// Cut a file down to `parts`, as a new file or in place of the old one.
    /// The old one then goes to the Recycle Bin.
    pub fn edit(&self, root: &Path, path: &Path, parts: &[(f64, f64)], replace: bool, encoders: &[&str], stop: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<PathBuf, String> {
        owned(root, path)?;
        let (dir, stem) = (path.parent().unwrap(), path.file_stem().unwrap_or_default().to_string_lossy().into_owned());
        let new = free_path(dir, &format!("{} (edited)", stem.trim_end_matches(" (edited)")), "mp4");
        let part = new.with_extension("part");
        edit::cut(&self.ffmpeg, path, parts, encoders, &part, stop, progress)?;
        let put = |to: &Path| std::fs::rename(&part, to).map_err(|e| format!("Could not name the file: {e}"));
        if replace {
            if let Err(e) = sys::recycle(&[path.to_path_buf()]) {
                let _ = std::fs::remove_file(&part);
                return Err(e);
            }
            put(path)?;
            return Ok(path.to_path_buf());
        }
        put(&new)?;
        self.remember(&new);
        Ok(new)
    }

    pub fn remember(&self, path: &Path) {
        let mut n = self.notes.lock().unwrap();
        n.ours.insert(path.to_path_buf());
        n.ours.retain(|p| p.exists());
        let _ = self.keep(&n);
    }

    pub fn favorite(&self, path: &Path, on: bool) -> Result<(), String> {
        let mut n = self.notes.lock().unwrap();
        if on { n.favorites.insert(path.into()) } else { n.favorites.remove(path) };
        self.keep(&n)
    }

    pub fn rename(&self, root: &Path, path: &Path, name: &str) -> Result<PathBuf, String> {
        owned(root, path)?;
        let to = path.with_file_name(format!("{}.mp4", clean_name(name)?));
        if to == path {
            return Ok(to);
        }
        // On Windows a change of letter case finds the file itself.
        let same = to.canonicalize().ok().is_some_and(|t| path.canonicalize().ok() == Some(t));
        if to.exists() && !same {
            return Err("A file with that name already exists".into());
        }
        std::fs::rename(path, &to).map_err(|e| format!("Could not rename: {e}"))?;
        let mut n = self.notes.lock().unwrap();
        for set in [0, 1] {
            let s = if set == 0 { &mut n.favorites } else { &mut n.ours };
            if s.remove(path) {
                s.insert(to.clone());
            }
        }
        self.keep(&n)?;
        Ok(to)
    }

    /// Delete the oldest clips above the limit. Favourites, recordings and files
    /// that this app did not write are never touched.
    pub fn enforce_limit(&self, root: &Path, limit_gb: u32) {
        if limit_gb == 0 {
            return;
        }
        let clips: Vec<Item> = self.scan(root).into_iter().filter(|i| i.kind == "clip").collect();
        let ours = self.notes.lock().unwrap().ours.clone();
        for p in over_limit(&clips, &ours, (limit_gb as u64) << 30) {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// `clips` is newest first. The newest clip always stays.
fn over_limit(clips: &[Item], ours: &HashSet<PathBuf>, limit: u64) -> Vec<PathBuf> {
    let mut total: u64 = clips.iter().map(|c| c.size).sum();
    let mut out = vec![];
    for c in clips.iter().skip(1).rev() {
        if total <= limit {
            break;
        }
        if !c.favorite && ours.contains(&c.path) {
            total -= c.size;
            out.push(c.path.clone());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limit_spares_favorites_foreign_files_and_the_newest() {
        let mk = |n: &str, favorite| Item { path: n.into(), name: n.into(), kind: "clip", size: 10, modified: 0, favorite, meta: None };
        let clips = [mk("new", false), mk("b", false), mk("fav", true), mk("foreign", false), mk("old", false)];
        let ours = ["new", "b", "fav", "old"].map(PathBuf::from).into();
        assert_eq!(over_limit(&clips, &ours, 35), ["old", "b"].map(PathBuf::from));
        assert_eq!(over_limit(&clips, &ours, 0), ["old", "b"].map(PathBuf::from));
        assert!(over_limit(&clips, &ours, 50).is_empty());
    }

    #[test]
    fn names_are_checked() {
        assert!(clean_name("a/b").is_err());
        assert!(clean_name(" . ").is_err());
        assert_eq!(clean_name(" ace clutch. ").unwrap(), "ace clutch");
    }

    #[test]
    fn rename_stays_inside_and_moves_notes() {
        let root = std::env::temp_dir().join(format!("clutch-lib-{}", std::process::id()));
        std::fs::create_dir_all(root.join("Clips")).unwrap();
        let (a, b) = (root.join("Clips/a.mp4"), root.join("Clips/b.mp4"));
        std::fs::write(&a, b"1").unwrap();
        std::fs::write(&b, b"2").unwrap();
        let l = Library::new(root.join("lib"), "ffmpeg".into());
        l.favorite(&a, true).unwrap();
        assert!(l.rename(&root, &a, "b").is_err());
        assert!(l.rename(&root, Path::new("/etc/hosts"), "x").is_err());
        let c = l.rename(&root, &a, "c").unwrap();
        assert!(c.exists() && l.scan(&root).iter().any(|i| i.name == "c" && i.favorite));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Needs CLUTCH_FFMPEG. Edits real files, on Windows or Wine.
    #[test]
    #[ignore]
    fn edits_as_new_and_in_place() {
        let ffmpeg = PathBuf::from(std::env::var("CLUTCH_FFMPEG").unwrap());
        let root = std::env::temp_dir().join(format!("clutch-lib-edit-{}", std::process::id()));
        std::fs::create_dir_all(root.join("Clips")).unwrap();
        let a = root.join("Clips/It's a clip, 100%.mp4");
        ff::run(&ffmpeg, &["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=60:d=8", "-f", "lavfi", "-i", "sine=d=8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-y", &a.to_string_lossy()]).unwrap();
        let l = Library::new(root.join("lib"), ffmpeg.clone());
        l.favorite(&a, true).unwrap();
        assert_eq!(l.strip(&root, &a).unwrap().len(), 12);
        let secs = |p: &Path| ff::info(&ffmpeg, p).unwrap().seconds;
        let mut go = |parts: &[(f64, f64)], replace| l.edit(&root, &a, parts, replace, &["nvenc", "x264"], &AtomicBool::new(false), &mut |_| {}).unwrap();
        let new = go(&[(1.0, 2.0), (4.0, 6.5)], false);
        assert_eq!(new.file_name().unwrap(), "It's a clip, 100% (edited).mp4");
        assert!((secs(&new) - 3.5).abs() < 0.05 && (secs(&a) - 8.0).abs() < 0.1);
        assert_eq!(go(&[(0.0, 3.0)], true), a);
        assert!((secs(&a) - 3.0).abs() < 0.05);
        let files = l.scan(&root);
        assert!(files.len() == 2 && files.iter().any(|i| i.path == a && i.favorite));
        assert_eq!(std::fs::read_dir(root.join("Clips")).unwrap().count(), 2);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
