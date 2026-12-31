//! Keeps the capture process alive, prunes the buffer, and turns hotkey presses
//! into files.
use crate::audio::{self, Mixer};
use crate::config::{write_atomic, Settings};
use crate::ff::{self, Plan};
use crate::segments::{self, Format, Gen, SEG_MS};
use crate::sys::{self, AudioControl, Monitor};
use crate::export;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MIN_FREE: u64 = 1 << 30;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Saving { what: What },
    Saved { what: What, path: PathBuf, secs: u32 },
    Failed { what: What, message: String },
    RecordingStarted,
    Problem { message: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    Clip,
    Recording,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub replay_on: bool,
    pub capturing: bool,
    pub buffered_secs: u32,
    pub buffer_bytes: u64,
    pub recording_since: Option<u64>,
    pub encoder: String,
    pub method: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// Frames per second that really arrive, once known.
    pub real_fps: Option<f32>,
    pub saving: u32,
    pub save_progress: f32,
    pub system_level: f32,
    pub mic_level: f32,
    pub audio_problem: Option<String>,
    pub problem: Option<String>,
    /// A capture setting changed while recording and waits for the stop.
    pub pending_settings: bool,
    pub encoders: Vec<&'static str>,
    pub probed: bool,
}

#[derive(Serialize, Deserialize)]
struct RecordingNote {
    start_ms: u64,
    dir: PathBuf,
    name: String,
}

struct Live {
    child: Child,
    sound: Child,
    epoch_ms: u64,
    dir: PathBuf,
    plan: Plan,
    format: Format,
    monitor: Monitor,
    settings: Settings,
    stop_audio: Arc<AtomicBool>,
    log: Arc<Mutex<Vec<String>>>,
    real_fps: Arc<Mutex<Option<f32>>>,
    /// Newest second that has both picture and sound. Those before it are complete.
    last_seg: u32,
    last_new: Instant,
}

struct Recording {
    start_ms: u64,
    name: String,
}

#[derive(Default)]
struct State {
    settings: Settings,
    live: Option<Live>,
    recording: Option<Recording>,
    encoders: Vec<&'static str>,
    probed: bool,
    /// Position in the plan list, and whether that plan has ever worked.
    plan: usize,
    proven: bool,
    failures: u32,
    retry_at: Option<Instant>,
    problem: Option<String>,
    /// Oldest moment each running export still needs.
    holds: Vec<(u64, u64)>,
    next_hold: u64,
    /// Saves still waiting for their last second to reach the disk.
    waiting: u32,
    last_tick: Option<Instant>,
    save_progress: f32,
    quitting: bool,
    crash_note: Option<RecordingNote>,
    buffer: (u32, u64),
    /// How the last few capture processes ended, for the report.
    ends: Vec<String>,
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

#[derive(Clone)]
pub struct Engine {
    st: Arc<Mutex<State>>,
    pub mixer: Arc<Mixer>,
    ctl: Arc<AudioControl>,
    ffmpeg: Arc<PathBuf>,
    sink: Sink,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn note_path(buffer: &Path) -> PathBuf {
    buffer.join("recording.json")
}

impl Engine {
    pub fn start(settings: Settings, ffmpeg: PathBuf, sink: Sink) -> Engine {
        let e = Engine {
            st: Arc::new(Mutex::new(State::default())),
            mixer: Arc::new(Mixer::default()),
            ctl: Arc::new(AudioControl::default()),
            ffmpeg: Arc::new(ffmpeg),
            sink,
        };
        let _ = std::fs::create_dir_all(&settings.buffer_dir);
        // A note left behind means the last recording was cut off by a crash.
        let note: Option<RecordingNote> =
            std::fs::read(note_path(&settings.buffer_dir)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        {
            let mut st = e.st.lock().unwrap();
            st.crash_note = note;
            st.settings = settings;
        }
        e.apply_audio();
        sys::start_audio(e.mixer.clone(), e.ctl.clone());
        let t = e.clone();
        std::thread::spawn(move || t.supervise());
        e
    }

    fn emit(&self, e: Event) {
        (self.sink)(e)
    }

    fn apply_audio(&self) {
        let st = self.st.lock().unwrap();
        let s = &st.settings;
        self.ctl.system.store(s.system_on, Relaxed);
        self.ctl.mic.store(s.mic_on, Relaxed);
        *self.ctl.mic_device.lock().unwrap() = s.mic_device.clone();
        self.mixer.system_gain.store(if s.system_on { s.system_volume } else { 0 }, Relaxed);
        self.mixer.mic_gain.store(if s.mic_on { s.mic_volume } else { 0 }, Relaxed);
    }

    pub fn settings(&self) -> Settings {
        self.st.lock().unwrap().settings.clone()
    }

    pub fn set_settings(&self, mut s: Settings) {
        s.sanitize();
        {
            let mut st = self.st.lock().unwrap();
            if st.recording.is_some() {
                // Moving the buffer now would strand the recording in it.
                s.buffer_dir = st.settings.buffer_dir.clone();
            }
            if s.capture_differs(&st.settings) {
                (st.plan, st.proven, st.failures, st.retry_at, st.problem) = (0, false, 0, None, None);
            }
            st.settings = s;
        }
        self.apply_audio();
    }

    pub fn is_recording(&self) -> bool {
        self.st.lock().unwrap().recording.is_some()
    }

    pub fn busy(&self) -> bool {
        let st = self.st.lock().unwrap();
        st.recording.is_some() || !st.holds.is_empty()
    }

    pub fn status(&self) -> Status {
        let st = self.st.lock().unwrap();
        let l = st.live.as_ref();
        let err = |m: &Mutex<Option<String>>, name: &str| m.lock().unwrap().as_ref().map(|e| format!("{name}: {e}"));
        Status {
            replay_on: st.settings.replay_on,
            capturing: l.is_some_and(|l| l.last_seg > 0),
            buffered_secs: st.buffer.0.min(st.settings.replay_secs),
            buffer_bytes: st.buffer.1,
            recording_since: st.recording.as_ref().map(|r| r.start_ms),
            encoder: l.map(|l| l.plan.enc.to_string()).unwrap_or_default(),
            method: l.map(|l| format!("{:?}", l.plan.cap).to_lowercase()).unwrap_or_default(),
            width: l.map_or(0, |l| l.format.width),
            height: l.map_or(0, |l| l.format.height),
            fps: l.map_or(0, |l| l.format.fps),
            real_fps: l.and_then(|l| *l.real_fps.lock().unwrap()),
            saving: st.holds.len() as u32,
            save_progress: st.save_progress,
            system_level: self.mixer.system.take_peak(),
            mic_level: self.mixer.mic.take_peak(),
            audio_problem: match (err(&self.ctl.system_error, "PC sound"), err(&self.ctl.mic_error, "Microphone")) {
                (Some(a), Some(b)) => Some(format!("{a}. {b}")),
                (a, b) => a.or(b),
            },
            problem: st.problem.clone(),
            pending_settings: st.recording.is_some() && l.is_some_and(|l| l.settings.capture_differs(&st.settings)),
            encoders: st.encoders.clone(),
            probed: st.probed,
        }
    }

    /// Plain text for a bug report. Holds no paths, file names or device names.
    pub fn report(&self) -> String {
        let s = self.status();
        let st = self.st.lock().unwrap();
        let c = &st.settings;
        let mons: Vec<String> = sys::monitors().iter().map(|m| format!("{}x{}@{} adapter {} output {}", m.width, m.height, m.hz, m.adapter, m.output)).collect();
        let hide = c.buffer_dir.to_string_lossy().into_owned();
        format!(
            "windows 11: {}\nscreens: {}\nencoders: {:?}\nset: {} {}p {} fps {} Mbps, encoder {}\nnow: capturing {} with {}/{} at {}x{}, real fps {:?}\nmicrophone: {}\nproblem: {:?} / {:?}\n\n{}",
            sys::is_win11(), mons.join("; "), s.encoders, c.codec, c.height, c.fps, c.bitrate_mbps, c.encoder,
            s.capturing, s.encoder, s.method, s.width, s.height, s.real_fps, self.ctl.mic_format.lock().unwrap(), s.problem, s.audio_problem,
            st.ends.join("\n\n").replace(&hide, "<buffer>").replace(&hide.replace('\\', "/"), "<buffer>"),
        )
    }

    // ---- capture process ----

    fn supervise(self) {
        let found = ff::probe_encoders(&self.ffmpeg);
        {
            let mut st = self.st.lock().unwrap();
            st.encoders = found;
            st.probed = true;
        }
        self.recover();
        loop {
            {
                let mut st = self.st.lock().unwrap();
                if st.quitting {
                    self.stop_live(&mut st);
                    return;
                }
                self.tick(&mut st);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    fn tick(&self, st: &mut State) {
        let wanted = st.settings.replay_on || st.recording.is_some() || st.waiting > 0;
        self.ctl.active.store(wanted, Relaxed);
        if !wanted {
            self.stop_live(st);
            st.problem = None;
            if st.holds.is_empty() {
                segments::prune(&segments::scan(&st.settings.buffer_dir), u64::MAX, None);
            }
            st.buffer = (0, 0);
            return;
        }

        // The PC slept. ffmpeg would try to fill the whole gap with frames.
        let slept = st.last_tick.replace(Instant::now()).is_some_and(|t| t.elapsed() > Duration::from_secs(4));
        if slept {
            self.stop_live(st);
        }

        let mut ended = None;
        if let Some(l) = st.live.as_mut() {
            let gone = [&mut l.child, &mut l.sound].into_iter().find_map(|c| c.try_wait().ok().flatten());
            if let Some(code) = gone {
                let log = l.log.lock().unwrap();
                ended = Some(log.last().cloned().unwrap_or_else(|| format!("capture stopped ({code})")));
            } else {
                let mut newest = l.last_seg;
                while l.dir.join(format!("{:06}.ts", newest + 1)).exists() && segments::audio_path(&l.dir, newest + 1).exists() {
                    newest += 1;
                }
                if newest > l.last_seg {
                    l.last_seg = newest;
                    l.last_new = Instant::now();
                } else if l.last_new.elapsed() > Duration::from_secs(12) {
                    ended = Some("capture stopped delivering frames".into());
                }
            }
        }
        if let Some(l) = &st.live {
            if l.last_seg > 0 && !st.proven {
                st.proven = true;
            }
            if l.last_seg > 0 {
                (st.failures, st.problem) = (0, None);
            }
        }

        if let Some(why) = ended {
            self.stop_live(st);
            st.failures += 1;
            // A plan that has worked before gets retried: the usual cause is a
            // resolution switch or the secure desktop, which pass by themselves.
            if !st.proven {
                st.plan += 1;
            }
            let wait = if st.proven { 300 * st.failures.min(10) as u64 } else { 50 };
            st.retry_at = Some(Instant::now() + Duration::from_millis(wait));
            if st.failures > 5 {
                st.problem = Some(format!("Screen capture is not working: {why}"));
            }
        }

        // New settings, or the monitor changed shape. Never while recording,
        // since one recording should stay one file.
        let stale = st.recording.is_none()
            && st.live.as_ref().is_some_and(|l| l.settings.capture_differs(&st.settings));
        if stale {
            self.stop_live(st);
        }

        if st.live.is_none() && st.retry_at.is_none_or(|t| Instant::now() >= t) {
            if let Err(e) = self.spawn(st) {
                st.problem = Some(e);
                st.retry_at = Some(Instant::now() + Duration::from_secs(2));
            }
        }
        self.housekeep(st);
    }

    fn housekeep(&self, st: &mut State) {
        let gens = segments::scan(&st.settings.buffer_dir);
        let now = now_ms();
        let floor = now - (st.settings.replay_secs as u64 + 3) * 1000;
        let keep = st.holds.iter().map(|h| h.1).chain(st.recording.as_ref().map(|r| r.start_ms)).fold(floor, u64::min);
        segments::prune(&gens, keep, st.live.as_ref().map(|l| l.epoch_ms));
        let secs = gens.iter().flat_map(|g| g.segs.iter().map(move |&n| g.start_of(n))).filter(|&t| t >= floor).count();
        // The size on disk is only informative, so refresh it about once a second.
        if now % 1000 < 110 {
            st.buffer.1 = gens.iter().flat_map(|g| g.segs.iter().map(move |&n| g.path(n))).filter_map(|p| p.metadata().ok()).map(|m| m.len()).sum();
            if fs4::available_space(&st.settings.buffer_dir).unwrap_or(u64::MAX) < MIN_FREE {
                let msg = "Less than 1 GB is free on the buffer drive";
                if st.recording.is_some() {
                    let e = self.clone();
                    std::thread::spawn(move || e.stop_recording());
                    self.emit(Event::Problem { message: format!("{msg}, so the recording was stopped") });
                }
                st.settings.replay_on = false;
                st.problem = Some(msg.into());
            }
        }
        st.buffer.0 = secs.saturating_sub(1) as u32;
    }

    fn spawn(&self, st: &mut State) -> Result<(), String> {
        let mut s = st.settings.clone();
        let mons = sys::monitors();
        let mon = mons.iter().find(|m| m.id == s.monitor).or(mons.first()).cloned().ok_or("No monitor was found")?;
        if let (Some(_), Some(prev)) = (&st.recording, last_format(&s.buffer_dir)) {
            // Keep the picture size of the recording that is already running.
            if s.height == 0 && prev.height < mon.height {
                s.height = prev.height;
            }
        }
        let plans = ff::plans(&s, &st.encoders, sys::is_win11());
        let plan = plans[st.plan % plans.len()].clone();
        let format = ff::format_of(&s, &mon, &plan);

        let start = Instant::now();
        let epoch_us = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_micros() as u64;
        let epoch_ms = epoch_us / 1000;
        let dir = segments::create(&s.buffer_dir, epoch_ms, &format)
            .map_err(|e| format!("Cannot write to the buffer folder: {e}"))?;
        let mut child = ff::command(&self.ffmpeg)
            .args(ff::capture_args(&s, &mon, &plan, epoch_us, &dir))
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot start ffmpeg: {e}"))?;
        sys::tie_to_us(&child);
        let mut sound = match ff::command(&self.ffmpeg).args(ff::audio_args(&s, format.tracks, &dir)).stdin(Stdio::piped()).spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = child.kill();
                return Err(format!("Cannot start ffmpeg: {e}"));
            }
        };
        sys::tie_to_us(&sound);
        if plan.enc != "x264" {
            sys::raise_priority(&child);
        }

        let log = Arc::new(Mutex::new(vec![]));
        collect(child.stderr.take().unwrap(), log.clone());
        collect(sound.stderr.take().unwrap(), log.clone());
        let real_fps = Arc::new(Mutex::new(None));
        measure(child.stdout.take().unwrap(), real_fps.clone());
        let stop_audio = Arc::new(AtomicBool::new(false));
        let (m, stdin, stop, split) = (self.mixer.clone(), sound.stdin.take().unwrap(), stop_audio.clone(), s.separate_tracks);
        std::thread::spawn(move || audio::pump(m, start, split, stdin, stop));
        st.retry_at = None;
        st.live = Some(Live {
            child, sound, real_fps, epoch_ms, dir, plan, format, stop_audio, log,
            monitor: mon,
            settings: st.settings.clone(),
            last_seg: 0,
            last_new: Instant::now(),
        });
        Ok(())
    }

    fn stop_live(&self, st: &mut State) {
        if let Some(mut l) = st.live.take() {
            l.stop_audio.store(true, Relaxed);
            // Segments are complete on their own, so nothing is lost by this.
            let _ = l.child.kill();
            let _ = l.child.wait();
            let _ = l.sound.kill();
            let _ = l.sound.wait();
            let log = l.log.lock().unwrap();
            let fps = l.real_fps.lock().unwrap().map_or("unknown".into(), |f| format!("{f:.1}"));
            st.ends.push(format!("{:?} on {}, {} s, real fps {fps}\n{}", l.plan, l.monitor.id, l.last_seg, log.join("\n")));
            if st.ends.len() > 12 {
                st.ends.remove(0);
            }
            let _ = std::fs::write(st.settings.buffer_dir.join("last-capture.log"), st.ends.join("\n\n"));
        }
    }

    // ---- saving ----

    pub fn save_clip(&self) -> Result<(), String> {
        let now = now_ms();
        let (from, base) = {
            let st = self.st.lock().unwrap();
            if !st.settings.replay_on {
                return Err("Instant replay is off".into());
            }
            if st.buffer.0 == 0 {
                return Err(st.problem.clone().unwrap_or("Nothing has been captured yet".into()));
            }
            (now - st.settings.replay_secs as u64 * 1000, st.settings.output_dir.join("Clips"))
        };
        self.save(What::Clip, from, now, base, file_name(now))
    }

    pub fn start_recording(&self) -> Result<(), String> {
        let mut st = self.st.lock().unwrap();
        if st.recording.is_some() {
            return Ok(());
        }
        let now = now_ms();
        let name = file_name(now);
        let note = RecordingNote { start_ms: now, dir: st.settings.output_dir.join("Recordings"), name: name.clone() };
        write_atomic(&note_path(&st.settings.buffer_dir), &serde_json::to_vec(&note).unwrap())
            .map_err(|e| format!("Cannot write to the buffer folder: {e}"))?;
        st.recording = Some(Recording { start_ms: now, name });
        drop(st);
        self.emit(Event::RecordingStarted);
        Ok(())
    }

    pub fn stop_recording(&self) -> Result<(), String> {
        let now = now_ms();
        let mut st = self.st.lock().unwrap();
        let Some(r) = st.recording.take() else { return Ok(()) };
        // Capture has to live on until the last second is on disk, and the hold
        // below keeps the footage. `save` takes over from here.
        let dir = st.settings.output_dir.join("Recordings");
        let hold = Self::hold(&mut st, r.start_ms);
        st.waiting += 1;
        drop(st);
        self.save_held(What::Recording, r.start_ms, now, dir, r.name, hold);
        Ok(())
    }

    fn hold(st: &mut State, from: u64) -> u64 {
        st.next_hold += 1;
        let id = st.next_hold;
        st.holds.push((id, from));
        id
    }

    fn save(&self, what: What, from: u64, to: u64, dir: PathBuf, name: String) -> Result<(), String> {
        let hold = {
            let mut st = self.st.lock().unwrap();
            st.waiting += 1;
            Self::hold(&mut st, from)
        };
        self.save_held(what, from, to, dir, name, hold);
        Ok(())
    }

    fn save_held(&self, what: What, from: u64, to: u64, dir: PathBuf, name: String, hold: u64) {
        let e = self.clone();
        self.emit(Event::Saving { what });
        let buffer = self.st.lock().unwrap().settings.buffer_dir.clone();
        std::thread::spawn(move || {
            e.wait_for(to);
            let live = {
                let mut st = e.st.lock().unwrap();
                st.waiting -= 1;
                st.live.as_ref().map(|l| (l.epoch_ms, l.last_seg))
            };
            e.write_files(what, &buffer, from, to, &dir, &name, live);
            let mut st = e.st.lock().unwrap();
            st.holds.retain(|h| h.0 != hold);
            st.save_progress = 0.0;
        });
    }

    /// Wait until the second that contains `t` is finished on disk.
    fn wait_for(&self, t: u64) {
        let give_up = Instant::now() + Duration::from_secs(6);
        while Instant::now() < give_up {
            match self.st.lock().unwrap().live.as_ref() {
                Some(l) if l.epoch_ms < t && l.epoch_ms + l.last_seg as u64 * SEG_MS < t => {}
                _ => return,
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn write_files(&self, what: What, buffer: &Path, from: u64, to: u64, dir: &Path, name: &str, live: Option<(u64, u32)>) {
        let mut gens = segments::scan(buffer);
        if let Some((epoch, writing)) = live {
            gens.iter_mut().filter(|g| g.epoch_ms == epoch).for_each(|g| g.segs.retain(|&n| n < writing));
        }
        let runs = segments::select(&gens, from, to);
        if runs.is_empty() {
            return self.emit(Event::Failed { what, message: "No footage was captured in that time".into() });
        }
        for run in runs {
            let secs = run.iter().map(|g: &Gen| g.segs.len() as u32).sum();
            let out = export::free_path(dir, name, "mp4");
            let mut progress = |p| self.st.lock().unwrap().save_progress = p;
            match export::export(&self.ffmpeg, &run, &out, what == What::Clip, &mut progress) {
                Ok(()) => self.emit(Event::Saved { what, path: out, secs }),
                Err(f) => {
                    let mut message = f.message;
                    if !f.kept && what == What::Recording {
                        if let Some(d) = set_aside(buffer, name, &run) {
                            message += &format!(". The footage was kept in {}", d.display());
                        }
                    }
                    self.emit(Event::Failed { what, message })
                }
            }
        }
        if what == What::Recording && !self.is_recording() {
            let _ = std::fs::remove_file(note_path(buffer));
        }
    }

    /// Finish a recording that a crash or power cut interrupted.
    fn recover(&self) {
        let (note, buffer) = {
            let mut st = self.st.lock().unwrap();
            (st.crash_note.take(), st.settings.buffer_dir.clone())
        };
        let Some(n) = note else { return };
        let to = now_ms();
        let hold = Self::hold(&mut self.st.lock().unwrap(), n.start_ms);
        let e = self.clone();
        self.emit(Event::Saving { what: What::Recording });
        std::thread::spawn(move || {
            e.write_files(What::Recording, &buffer, n.start_ms, to, &n.dir, &format!("{} (recovered)", n.name), None);
            e.st.lock().unwrap().holds.retain(|h| h.0 != hold);
        });
    }

    /// Finish what is running, then stop. Blocks until files are written.
    pub fn shutdown(&self) {
        let _ = self.stop_recording();
        while self.busy() {
            std::thread::sleep(Duration::from_millis(50));
        }
        let mut st = self.st.lock().unwrap();
        st.quitting = true;
        self.stop_live(&mut st);
        segments::prune(&segments::scan(&st.settings.buffer_dir), u64::MAX, None);
    }
}

fn collect(from: impl Read + Send + 'static, log: Arc<Mutex<Vec<String>>>) {
    std::thread::spawn(move || {
        for line in BufReader::new(from).lines().map_while(Result::ok) {
            let mut l = log.lock().unwrap();
            l.push(line);
            if l.len() > 40 {
                l.remove(0);
            }
        }
    });
}

/// Work out the real frame rate from ffmpeg's progress report: frames written
/// minus the copies it made to fill gaps, over the last five seconds.
fn measure(from: impl Read + Send + 'static, out: Arc<Mutex<Option<f32>>>) {
    std::thread::spawn(move || {
        let (mut frame, mut dup) = (0i64, 0i64);
        let mut past: Vec<(Instant, i64)> = vec![];
        for line in BufReader::new(from).lines().map_while(Result::ok) {
            let Some((k, v)) = line.split_once('=') else { continue };
            match k {
                "frame" => frame = v.trim().parse().unwrap_or(frame),
                "dup_frames" => dup = v.trim().parse().unwrap_or(dup),
                "progress" => {
                    past.push((Instant::now(), frame - dup));
                    if past.len() > 6 {
                        past.remove(0);
                        let (a, b) = (past[0], past[5]);
                        *out.lock().unwrap() = Some((b.1 - a.1) as f32 / (b.0 - a.0).as_secs_f32().max(0.1));
                    }
                }
                _ => {}
            }
        }
    });
}

/// Move footage out of reach of the pruning. Costs no disk space.
fn set_aside(buffer: &Path, name: &str, run: &[Gen]) -> Option<PathBuf> {
    let d = buffer.join(format!("unsaved {name}"));
    std::fs::create_dir_all(&d).ok()?;
    for g in run {
        for &n in &g.segs {
            std::fs::rename(g.path(n), d.join(format!("{}-{n:06}.ts", g.epoch_ms))).ok()?;
            let _ = std::fs::rename(g.audio(n), d.join(format!("{}-{n:06}-sound.ts", g.epoch_ms)));
        }
    }
    Some(d)
}

fn last_format(buffer: &Path) -> Option<Format> {
    segments::scan(buffer).pop().map(|g| g.format)
}

fn file_name(ms: u64) -> String {
    let app = sys::foreground_app().unwrap_or_default();
    let app = app.trim_end_matches("-Win64-Shipping").trim_end_matches("-WinGDK-Shipping");
    let app = if app.is_empty() || app.eq_ignore_ascii_case("explorer") { "Desktop" } else { app };
    format!("{app} {}", sys::local_stamp(ms))
}
