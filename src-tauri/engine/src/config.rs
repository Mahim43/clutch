use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Raised when saved settings need a one-time change, see `load`.
    #[serde(default)]
    pub version: u32,
    pub replay_on: bool,
    pub replay_secs: u32,
    /// DXGI device name such as `\\.\DISPLAY1`, or empty for the primary monitor.
    pub monitor: String,
    /// 0 keeps the monitor's own resolution, otherwise the output height.
    pub height: u32,
    pub fps: u32,
    pub bitrate_mbps: u32,
    /// h264 | hevc
    pub codec: String,
    /// auto | nvenc | amf | qsv | x264
    pub encoder: String,
    /// auto | wgc | dda
    pub capture: String,
    pub cursor: bool,
    pub system_on: bool,
    pub system_volume: u32,
    pub mic_on: bool,
    pub mic_volume: u32,
    pub mic_device: String,
    pub separate_tracks: bool,
    pub audio_kbps: u32,
    pub output_dir: PathBuf,
    pub buffer_dir: PathBuf,
    pub clips_limit_gb: u32,
    pub hotkey_clip: String,
    pub hotkey_record: String,
    pub hotkey_replay: String,
    pub notify: bool,
    pub start_with_windows: bool,
    pub close_to_tray: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: 2,
            replay_on: false,
            replay_secs: 120,
            monitor: String::new(),
            height: 0,
            fps: 60,
            bitrate_mbps: 40,
            codec: "h264".into(),
            encoder: "auto".into(),
            capture: "auto".into(),
            cursor: true,
            system_on: true,
            system_volume: 100,
            mic_on: true,
            mic_volume: 100,
            mic_device: String::new(),
            separate_tracks: false,
            audio_kbps: 192,
            output_dir: PathBuf::new(),
            buffer_dir: PathBuf::new(),
            clips_limit_gb: 0,
            hotkey_clip: "Alt+F8".into(),
            hotkey_record: "Alt+F7".into(),
            hotkey_replay: String::new(),
            notify: true,
            start_with_windows: false,
            close_to_tray: true,
        }
    }
}

impl Settings {
    /// Pull hand-edited or stale values back into the range the engine supports.
    pub fn sanitize(&mut self) {
        self.replay_secs = self.replay_secs.clamp(10, 900);
        self.fps = if self.fps < 45 { 30 } else { 60 };
        self.bitrate_mbps = self.bitrate_mbps.clamp(15, 150);
        self.audio_kbps = self.audio_kbps.clamp(64, 320);
        self.system_volume = self.system_volume.min(200);
        self.mic_volume = self.mic_volume.min(200);
        if self.height != 0 {
            self.height = self.height.clamp(360, 4320) & !1;
        }
        if !["h264", "hevc"].contains(&self.codec.as_str()) {
            self.codec = "h264".into();
        }
        if !["auto", "nvenc", "amf", "qsv", "x264"].contains(&self.encoder.as_str()) {
            self.encoder = "auto".into();
        }
        if !["auto", "wgc", "dda"].contains(&self.capture.as_str()) {
            self.capture = "auto".into();
        }
    }

    /// True when moving to `o` needs a new capture process.
    pub fn capture_differs(&self, o: &Settings) -> bool {
        let k = |s: &Settings| {
            (
                (s.monitor.clone(), s.height, s.fps, s.bitrate_mbps, s.codec.clone()),
                (s.encoder.clone(), s.capture.clone(), s.cursor),
                (s.separate_tracks, s.audio_kbps, s.buffer_dir.clone()),
            )
        };
        k(self) != k(o)
    }

    pub fn load(path: &Path) -> Option<Settings> {
        let mut s: Settings = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        if s.version < 2 {
            // Up to 0.1.1 replay was on, and the microphone off, without being asked for.
            (s.version, s.replay_on, s.mic_on) = (2, false, true);
        }
        s.sanitize();
        Some(s)
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        write_atomic(path, &serde_json::to_vec_pretty(self)?)
    }
}

/// Write to a temporary neighbour and rename, so a crash never leaves half a file.
pub fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_settings_move_to_the_new_defaults_once() {
        let p = std::env::temp_dir().join(format!("clutch-cfg-{}.json", std::process::id()));
        std::fs::write(&p, r#"{"replayOn":true,"micOn":false,"replaySecs":1800,"fps":144,"bitrateMbps":5}"#).unwrap();
        let mut s = Settings::load(&p).unwrap();
        assert_eq!((s.replay_on, s.mic_on, s.system_on), (false, true, true));
        assert_eq!((s.replay_secs, s.fps, s.bitrate_mbps), (900, 60, 15));
        // A later choice is kept.
        s.replay_on = true;
        s.save(&p).unwrap();
        assert!(Settings::load(&p).unwrap().replay_on);
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn only_sound_is_on_by_default() {
        let s = Settings::default();
        assert_eq!((s.replay_on, s.system_on, s.mic_on, s.separate_tracks, s.start_with_windows), (false, true, true, false, false));
    }
}
