//! Audio is laid out on a wall-clock timeline so that sample N always means the
//! same moment, whatever the devices do. WASAPI loopback delivers nothing while
//! the PC is silent; those stretches come out as zeros instead of a shift.
use std::collections::VecDeque;
use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const RATE: u64 = 48_000;
const KEEP_FRAMES: usize = RATE as usize * 4;
/// How far behind real time the pump reads, so late packets still land.
const PUMP_DELAY_MS: u64 = 150;

pub fn base() -> Instant {
    static B: OnceLock<Instant> = OnceLock::new();
    *B.get_or_init(Instant::now)
}
pub fn frame_at(t: Instant) -> u64 {
    (t.saturating_duration_since(base()).as_nanos() * RATE as u128 / 1_000_000_000) as u64
}

#[derive(Default)]
struct Track {
    /// Frame number of `buf[0]`.
    start: u64,
    buf: VecDeque<[f32; 2]>,
}

#[derive(Default)]
pub struct Timeline {
    t: Mutex<Track>,
    peak: AtomicU32,
}

impl Timeline {
    fn end(t: &Track) -> u64 {
        t.start + t.buf.len() as u64
    }

    /// Place a packet whose first frame was heard at frame `at`.
    pub fn push(&self, at: u64, frames: &[[f32; 2]]) {
        if frames.is_empty() {
            return;
        }
        let peak = frames.iter().fold(0f32, |m, f| m.max(f[0].abs()).max(f[1].abs()));
        self.peak.fetch_max((peak.min(1.0) * 1000.0) as u32, Relaxed);

        let mut t = self.t.lock().unwrap();
        let end = Self::end(&t);
        let drift = at as i64 - end as i64;
        let mut frames = frames;
        if t.buf.is_empty() || drift > KEEP_FRAMES as i64 {
            t.buf.clear();
            t.start = at;
        } else if drift > 2400 {
            // A real gap: the device was silent.
            t.buf.extend(std::iter::repeat([0.0; 2]).take(drift as usize));
        } else if drift < -4800 {
            // Device restarted and overlaps what we have. Skip the overlap.
            frames = &frames[(-drift as usize).min(frames.len())..];
        } else if drift > 240 {
            // The device clock runs slow against ours: stretch by one frame.
            let last = *t.buf.back().unwrap();
            t.buf.push_back(last);
        } else if drift < -240 {
            frames = &frames[1..];
        }
        t.buf.extend(frames);
        let extra = t.buf.len().saturating_sub(KEEP_FRAMES);
        t.buf.drain(..extra);
        t.start += extra as u64;
    }

    /// Frames `[from, from + out.len())`, with silence where nothing arrived.
    pub fn read(&self, from: u64, out: &mut [[f32; 2]]) {
        let t = self.t.lock().unwrap();
        for (i, o) in out.iter_mut().enumerate() {
            let f = from + i as u64;
            *o = if f >= t.start { t.buf.get((f - t.start) as usize).copied() } else { None }
                .unwrap_or([0.0; 2]);
        }
    }

    /// Loudest sample since the last call, 0 to 1.
    pub fn take_peak(&self) -> f32 {
        self.peak.swap(0, Relaxed) as f32 / 1000.0
    }
}

#[derive(Default)]
pub struct Mixer {
    pub system: Timeline,
    pub mic: Timeline,
    /// Percent, 0 while the source is off.
    pub system_gain: AtomicU32,
    pub mic_gain: AtomicU32,
}

impl Mixer {
    /// Interleaved f32: the mix, then system and mic on their own if `split`.
    fn render(&self, from: u64, frames: usize, split: bool, out: &mut Vec<u8>) {
        let (mut s, mut m) = (vec![[0f32; 2]; frames], vec![[0f32; 2]; frames]);
        self.system.read(from, &mut s);
        self.mic.read(from, &mut m);
        let gs = self.system_gain.load(Relaxed) as f32 / 100.0;
        let gm = self.mic_gain.load(Relaxed) as f32 / 100.0;
        out.clear();
        for (s, m) in s.iter().zip(&m) {
            let (s, m) = (s.map(|x| x * gs), m.map(|x| x * gm));
            let mut put = |x: f32| out.extend_from_slice(&x.clamp(-1.0, 1.0).to_le_bytes());
            put(s[0] + m[0]);
            put(s[1] + m[1]);
            if split {
                [s[0], s[1], m[0], m[1]].into_iter().for_each(&mut put);
            }
        }
    }
}

/// Feed ffmpeg's stdin in real time. Frame 0 is the moment `start`.
pub fn pump(mixer: Arc<Mixer>, start: Instant, split: bool, mut sink: impl Write + Send + 'static, stop: Arc<AtomicBool>) {
    let first = frame_at(start);
    let mut sent = 0u64;
    let mut bytes = Vec::new();
    while !stop.load(Relaxed) {
        let due = frame_at(Instant::now()).saturating_sub(first + PUMP_DELAY_MS * RATE / 1000);
        if due > sent {
            let n = (due - sent).min(RATE / 5) as usize;
            mixer.render(first + sent, n, split, &mut bytes);
            if sink.write_all(&bytes).is_err() {
                return;
            }
            sent += n as u64;
        }
        if due <= sent {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_does_not_shift_later_sound() {
        let t = Timeline::default();
        t.push(1000, &[[0.5; 2]; 480]);
        t.push(48_000, &[[0.9; 2]; 480]); // nothing for almost a second
        let mut o = [[0f32; 2]; 3];
        t.read(1479, &mut o);
        assert_eq!(o, [[0.5; 2], [0.0; 2], [0.0; 2]]);
        t.read(47_999, &mut o);
        assert_eq!(o, [[0.0; 2], [0.9; 2], [0.9; 2]]);
    }

    #[test]
    fn jittery_timestamps_stay_gapless() {
        let t = Timeline::default();
        for i in 0..50u64 {
            t.push(10_000 + i * 480 + (i % 3) * 60, &[[0.5; 2]; 480]);
        }
        let mut o = vec![[0f32; 2]; 480 * 50];
        t.read(10_000, &mut o);
        assert!(o.iter().all(|f| f[0] == 0.5));
    }

    #[test]
    fn slow_device_clock_is_corrected() {
        let t = Timeline::default();
        // Device hands over 480 frames for every 480.4 of wall clock.
        for i in 0..20_000u64 {
            t.push(i * 4804 / 10, &[[0.5; 2]; 480]);
        }
        let end = Timeline::end(&t.t.lock().unwrap()) as i64;
        assert!((end - 20_000 * 4804 / 10).abs() < 1000, "{end}");
    }

    #[test]
    fn memory_is_bounded() {
        let t = Timeline::default();
        for i in 0..2000u64 {
            t.push(i * 480, &[[0.1; 2]; 480]);
        }
        assert_eq!(t.t.lock().unwrap().buf.len(), KEEP_FRAMES);
    }

    #[test]
    fn mix_applies_volume_and_split() {
        let m = Mixer::default();
        m.system_gain.store(50, Relaxed);
        m.mic_gain.store(100, Relaxed);
        m.system.push(0, &[[0.4; 2]; 4]);
        m.mic.push(0, &[[0.1; 2]; 4]);
        let mut b = vec![];
        m.render(0, 1, true, &mut b);
        let f: Vec<f32> = b.chunks(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
        let want = [0.3, 0.3, 0.2, 0.2, 0.1, 0.1];
        assert!(f.iter().zip(want).all(|(a, b)| (a - b).abs() < 1e-6), "{f:?}");
    }
}
