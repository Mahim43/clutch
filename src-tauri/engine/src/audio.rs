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
    /// Average distance between the packets' own times and where they landed.
    drift: f32,
}

/// Spread a packet over `n` frames. Repeating or dropping a single frame instead
/// would be heard as faint static.
fn fit(prev: [f32; 2], f: &[[f32; 2]], n: usize) -> Vec<[f32; 2]> {
    // Index -1 is the frame before the packet, and 4 points keep the curve smooth.
    let at = |i: i64| if i < 0 { prev } else { f[(i as usize).min(f.len() - 1)] };
    (1..=n)
        .map(|j| {
            let p = j as f64 * f.len() as f64 / n as f64 - 1.0;
            let (i, x) = (p.floor() as i64, p.fract().rem_euclid(1.0) as f32);
            let (a, b, c, d) = (at(i - 1), at(i), at(i + 1), at(i + 2));
            std::array::from_fn(|k| {
                b[k] + 0.5 * x * (c[k] - a[k] + x * (2.0 * a[k] - 5.0 * b[k] + 4.0 * c[k] - d[k] + x * (3.0 * (b[k] - c[k]) + d[k] - a[k])))
            })
        })
        .collect()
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
        let fitted;
        if t.buf.is_empty() || drift > KEEP_FRAMES as i64 {
            t.buf.clear();
            t.start = at;
            t.drift = 0.0;
        } else if drift > 2400 {
            // A real gap: the device was silent.
            t.buf.extend(std::iter::repeat([0.0; 2]).take(drift as usize));
            t.drift = 0.0;
        } else if drift < -4800 {
            // Device restarted and overlaps what we have. Skip the overlap.
            frames = &frames[(-drift as usize).min(frames.len())..];
        } else {
            // Single packets arrive a little early or late. Only a lasting difference
            // means the device clock runs at another speed; fix that a frame at a time.
            t.drift += (drift as f32 - t.drift) * 0.02;
            let more = if t.drift > 240.0 { 1 } else if t.drift < -240.0 && frames.len() > 1 { -1 } else { 0 };
            if more != 0 {
                fitted = fit(*t.buf.back().unwrap(), frames, (frames.len() as i64 + more) as usize);
                frames = &fitted;
                t.drift -= more as f32;
            }
        }
        t.buf.extend(frames);
        let extra = t.buf.len().saturating_sub(KEEP_FRAMES);
        t.buf.drain(..extra);
        t.start += extra as u64;
    }

    /// Place a packet whose time is unknown right after the last one, if that was recent.
    pub fn push_next(&self, guess: u64, frames: &[[f32; 2]]) {
        let end = Self::end(&self.t.lock().unwrap());
        self.push(if guess.abs_diff(end) < 4800 { end } else { guess }, frames)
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

/// Turns the microphone's own format into 48 kHz stereo.
pub struct Convert {
    pub rate: u32,
    pub channels: usize,
    step: f64,
    /// Lowers the filter when the device runs faster than 48 kHz.
    cut: f64,
    pos: f64,
    hist: Vec<[f32; 2]>,
}

const TAPS: usize = 32;

impl Convert {
    pub fn new(rate: u32, channels: u16) -> Self {
        let step = rate as f64 / RATE as f64;
        Convert { rate, channels: channels.max(1) as usize, step, cut: (1.0 / step).min(1.0) * 0.95, pos: 0.0, hist: vec![[0.0; 2]; TAPS] }
    }

    pub fn run(&mut self, data: &[f32], out: &mut Vec<[f32; 2]>) {
        // One channel goes to both sides, and from more than two the first pair is used.
        let frames = data.chunks_exact(self.channels).map(|c| [c[0], if c.len() > 1 { c[1] } else { c[0] }]);
        if self.step == 1.0 {
            return out.extend(frames);
        }
        self.hist.extend(frames);
        while self.pos as usize + TAPS < self.hist.len() {
            let (i, frac) = (self.pos as usize, self.pos.fract());
            let (mut sum, mut norm) = ([0f64; 2], 0f64);
            for k in 0..TAPS {
                let x = k as f64 - (TAPS / 2 - 1) as f64 - frac;
                let a = std::f64::consts::PI * x * self.cut;
                let sinc = if a.abs() < 1e-9 { 1.0 } else { a.sin() / a };
                let w = sinc * (std::f64::consts::PI * x / TAPS as f64).cos().powi(2);
                let f = self.hist[i + k];
                sum[0] += f[0] as f64 * w;
                sum[1] += f[1] as f64 * w;
                norm += w;
            }
            out.push(sum.map(|s| (s / norm) as f32));
            self.pos += self.step;
        }
        let used = (self.pos as usize).min(self.hist.len());
        self.hist.drain(..used);
        self.pos -= used as f64;
    }
}

#[derive(Default)]
pub struct Mixer {
    pub system: Timeline,
    pub mic: Timeline,
    /// Percent, 0 while the source is off.
    pub system_gain: AtomicU32,
    pub mic_gain: AtomicU32,
    /// The microphone volume, also while the microphone is off for recordings.
    pub test_gain: AtomicU32,
}

/// Volumes above 100% round off loud peaks instead of cutting them flat.
pub fn soften(x: f32) -> f32 {
    let a = x.abs();
    if a <= 0.9 { x } else { (0.9 + 0.1 * ((a - 0.9) / 0.1).tanh()).copysign(x) }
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
            let mut put = |x: f32| out.extend_from_slice(&soften(x).to_le_bytes());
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
    fn converts_rate_and_channels() {
        for (rate, ch) in [(44_100u32, 1u16), (96_000, 2), (16_000, 1), (48_000, 4)] {
            let mut c = Convert::new(rate, ch);
            let tone = |i: u64, r: u32| (i as f64 * 1000.0 * std::f64::consts::TAU / r as f64).sin() as f32 * 0.5;
            let input: Vec<f32> = (0..rate as u64).flat_map(|i| vec![tone(i, rate); ch as usize]).collect();
            let mut out = vec![];
            input.chunks(ch as usize * 441).for_each(|p| c.run(p, &mut out));
            assert!((out.len() as i64 - RATE as i64).abs() < 100, "{rate}: {}", out.len());
            // Same tone, same level, nothing added: compare with the best-fitting sine.
            let (mut s, mut k, mut e) = (0f64, 0f64, 0f64);
            let body = &out[4800..43_200];
            for (i, f) in body.iter().enumerate() {
                let p = i as f64 * 1000.0 * std::f64::consts::TAU / RATE as f64;
                s += f[0] as f64 * p.sin();
                k += f[0] as f64 * p.cos();
                e += (f[1] as f64).powi(2);
            }
            let n = body.len() as f64;
            let tone_power = 2.0 * (s * s + k * k) / n / n;
            let noise = (e / n - tone_power).abs() / tone_power;
            assert!((tone_power - 0.125).abs() < 0.002 && noise < 1e-5, "{rate}: {tone_power} {noise}");
        }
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
    fn clock_correction_adds_no_static() {
        for gain in [4_804u64, 4_796] {
            let t = Timeline::default();
            for i in 0..3000u64 {
                let f: Vec<[f32; 2]> = (0..480).map(|k| [((i * 480 + k) as f32 % 48.0 / 48.0 * std::f32::consts::TAU).sin() * 0.5; 2]).collect();
                t.push(i * gain / 10, &f);
            }
            let b = &t.t.lock().unwrap().buf;
            // A sine obeys x[n+1] + x[n-1] = 2cos(w) x[n]. Anything else is noise.
            let c = 2.0 * (std::f32::consts::TAU / 48.0).cos();
            let worst = (1..b.len() - 1).map(|i| (b[i + 1][0] + b[i - 1][0] - c * b[i][0]).abs()).fold(0f32, f32::max);
            assert!(worst < 0.004, "{gain}: {worst}");
        }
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
    fn loud_sound_never_goes_past_full_level() {
        for i in -400..=400 {
            let (x, y) = (i as f32 / 100.0, soften(i as f32 / 100.0));
            assert!(y.abs() <= 1.0 && (x.abs() > 0.9 || y == x) && y >= soften(x - 0.01));
        }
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
