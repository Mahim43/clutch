import { useEffect, useRef, useState } from "react";
import { bytes, clock, spoken, type Item, type Settings, type Status } from "./api";
import { Card } from "./Library";
import { Button, Icon, Switch } from "./ui";

/** Loudness over time, kept outside React so it survives page switches. */
const history: { t: number; sys: number; mic: number }[] = [];
export function recordLevels(s: Status) {
  const t = Date.now();
  history.push({ t, sys: s.systemLevel, mic: s.micLevel });
  while (history.length && history[0].t < t - 1_020_000) history.shift();
}

const PRESETS = [30, 60, 120, 300, 600, 900];

/** The last few minutes as a strip of tape: right edge is now, the lit part is
 *  what the clip button would save. */
function Tape({ secs, buffered, on, flash }: { secs: number; buffered: number; on: boolean; flash: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ secs, buffered, on, flashAt: 0 });
  Object.assign(live.current, { secs, buffered, on });
  useEffect(() => { if (flash) live.current.flashAt = performance.now(); }, [flash]);

  useEffect(() => {
    const c = ref.current!, g = c.getContext("2d")!;
    let raf = 0, span = live.current.secs, last = 0;
    const draw = (at: number) => {
      raf = requestAnimationFrame(draw);
      if (at - last < 32) return; // 30 fps is plenty and leaves the GPU to the game
      last = at;
      const L = live.current, dpr = devicePixelRatio, W = c.clientWidth, H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      span += (L.secs - span) * 0.18; // glide when the length changes
      const now = Date.now(), view = span * 1.12, px = W / view, mid = (H - 22) / 2;
      const x = (t: number) => W - ((now - t) / 1000) * px;

      const step = view > 700 ? 120 : view > 240 ? 30 : view > 70 ? 15 : 5;
      g.font = "12px 'Instrument Sans Variable', sans-serif"; g.textAlign = "center";
      for (let s = step; s < view; s += step) {
        const X = W - s * px;
        g.fillStyle = "#3a3546"; g.fillRect(X, 0, 1, H - 22);
        g.fillStyle = "#a79fb5"; if (X > 24 && X < W - 24) g.fillText(`-${clock(s)}`, X, H - 5);
      }

      // Bars stick to absolute time, so they travel with the tape.
      const bar = 5, every = (bar / px) * 1000, bins = new Map<number, [number, number]>();
      for (const h of history) {
        const k = Math.floor(h.t / every), b = bins.get(k);
        if (b) { b[0] = Math.max(b[0], h.sys); b[1] = Math.max(b[1], h.mic); } else bins.set(k, [h.sys, h.mic]);
      }
      const from = now - Math.min(L.buffered, L.secs) * 1000, sweep = (at - L.flashAt) / 600;
      for (let k = Math.floor((now - view * 1000) / every); k <= now / every; k++) {
        const X = x(k * every), held = L.on && k * every >= from, v = bins.get(k) ?? [0, 0];
        const h = 3 + Math.sqrt(Math.max(v[0], v[1])) * (mid - 10);
        const lit = sweep < 1 && Math.abs((X - W * (1 - sweep)) / W) < 0.08;
        g.fillStyle = lit ? "#fff" : held ? "#ffc24b" : "#4a4458";
        g.beginPath(); g.roundRect(X, mid - h, bar - 2, h * 2, 1.5); g.fill();
      }
      if (L.on && L.buffered > 1) {
        const X = Math.max(x(from), 2);
        g.fillStyle = "#ffc24b"; g.fillRect(X - 2, 0, 2, H - 22); g.fillRect(X - 2, 0, 12, 2); g.fillRect(X - 2, H - 24, 12, 2);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="block h-44 w-full" role="img" aria-label={`${clock(Math.min(buffered, secs))} of ${clock(secs)} held in the replay buffer`} />;
}

function Source({ icon, name, on, set, level, note }: { icon: "speaker" | "mic"; name: string; on: boolean; set: (v: boolean) => void; level: number; note: string }) {
  return (
    <div className="flex flex-1 items-center gap-3 rounded-xl bg-panel px-4 py-3">
      <span className={on ? "text-ink" : "text-dim"}><Icon name={icon} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex justify-between"><span className="font-medium">{name}</span><span className="text-dim num">{on ? note : "Off"}</span></div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
          <div className="h-full origin-left rounded-full bg-good transition-transform duration-200" style={{ transform: `scaleX(${on ? Math.sqrt(level) : 0})` }} />
        </div>
      </div>
      <Switch on={on} set={set} label={name} />
    </div>
  );
}

export function Home({ st, s, items, update, clip, record, flash, open, go }: {
  st: Status; s: Settings; items: Item[]; update: (p: Partial<Settings>) => void; clip: () => void; record: () => void;
  flash: number; open: (i: Item) => void; go: (p: "library") => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  const rec = st.recordingSince !== null, held = Math.min(st.bufferedSecs, s.replaySecs);
  const names: Record<string, string> = { nvenc: "NVIDIA encoder", amf: "AMD encoder", qsv: "Intel encoder", x264: "CPU encoder" };
  const presets = PRESETS.includes(s.replaySecs) ? PRESETS : [...PRESETS, s.replaySecs].sort((a, b) => a - b);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 p-7">
      <section className="rise overflow-hidden rounded-2xl bg-panel">
        <header className="flex items-center gap-4 px-6 pt-5">
          <div className="flex-1">
            <h1 className="text-xl font-semibold">Instant replay</h1>
            <p className="mt-0.5 text-dim num">
              {!s.replayOn ? "Off. Nothing is kept until you turn it on." : !st.capturing ? "Starting the capture" : held < s.replaySecs - 1 ? `Holding ${clock(held)} of ${clock(s.replaySecs)}` : `Holding the last ${spoken(s.replaySecs)}`}
            </p>
          </div>
          <Switch on={s.replayOn} set={(v) => update({ replayOn: v })} label="Instant replay" />
        </header>
        <div className="mt-4"><Tape secs={s.replaySecs} buffered={held} on={s.replayOn} flash={flash} /></div>
        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-6 py-4">
          <div role="radiogroup" aria-label="Clip length" className="flex flex-1 flex-wrap gap-1">
            {presets.map((p) => (
              <button key={p} type="button" role="radio" aria-checked={p === s.replaySecs} onClick={() => update({ replaySecs: p })}
                className={`num h-8 rounded-md px-3 transition active:scale-95 ${p === s.replaySecs ? "bg-raised text-replay font-semibold" : "text-dim hover:text-ink"}`}>
                {p < 60 ? `${p}s` : p % 60 ? clock(p) : `${p / 60} min`}
              </button>
            ))}
          </div>
          <Button tone="replay" className="h-11 px-5 text-[15px]" onClick={clip} disabled={!s.replayOn || held < 1}>
            <Icon name="scissors" /> Save the last {spoken(s.replaySecs)}
            {s.hotkeyClip && <kbd className="rounded bg-black/15 px-1.5 py-0.5 font-sans text-[12px] font-medium">{s.hotkeyClip}</kbd>}
          </Button>
        </footer>
      </section>

      <div className="rise flex flex-wrap gap-3" style={{ animationDelay: "50ms" }}>
        <button type="button" onClick={record} className={`flex min-w-60 items-center gap-4 rounded-xl px-5 py-3 text-left transition active:scale-[0.98] ${rec ? "bg-rec text-[#2b0507]" : "bg-panel hover:bg-raised"}`}>
          <span className={`grid h-8 w-8 place-items-center rounded-full border-2 ${rec ? "border-[#2b0507]" : "border-rec"}`}>
            <span className={`bg-current transition-all duration-200 ${rec ? "h-3 w-3 rounded-[3px]" : "h-4 w-4 rounded-full text-rec"}`} />
          </span>
          <span>
            <span className="block font-semibold num">{rec ? `Stop recording ${clock((now - st.recordingSince!) / 1000)}` : "Start recording"}</span>
            <span className={rec ? "opacity-75" : "text-dim"}>{s.hotkeyRecord || "No hotkey"}</span>
          </span>
        </button>
        <Source icon="speaker" name="PC sound" on={s.systemOn} set={(v) => update({ systemOn: v })} level={st.systemLevel} note={`${s.systemVolume}%`} />
        <Source icon="mic" name="Microphone" on={s.micOn} set={(v) => update({ micOn: v })} level={st.micLevel} note={`${s.micVolume}%`} />
      </div>

      {st.capturing && (
        <p className="-mt-1 px-1 text-dim num">
          {st.width} × {st.height} at {st.fps} fps, {s.bitrateMbps} Mbps, {names[st.encoder] ?? st.encoder}. Buffer: {bytes(st.bufferBytes)}
        </p>
      )}
      {st.capturing && st.realFps !== null && st.realFps < st.fps * 0.85 && (
        <p role="status" className="-mt-3 px-1 text-replay num">
          Only {Math.round(st.realFps)} of {st.fps} fps are reaching the file. {st.method === "gdi" ? "Fast screen capture did not start on this PC." : "The PC may be too busy to keep up."} Settings has a "Copy report" button that helps find out why.
        </p>
      )}

      <section className="rise" style={{ animationDelay: "100ms" }}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">Latest</h2>
          {items.length > 0 && <Button tone="ghost" onClick={() => go("library")}>Open library</Button>}
        </div>
        {items.length ? (
          <div className="grid grid-cols-3 gap-4">{items.slice(0, 3).map((i) => <Card key={i.path} item={i} open={() => open(i)} />)}</div>
        ) : (
          <p className="rounded-xl border border-dashed border-line px-6 py-8 text-center text-dim">Your clips and recordings show up here. {s.hotkeyClip ? `Press ${s.hotkeyClip} in a game to save the first one.` : ""}</p>
        )}
      </section>
    </div>
  );
}
