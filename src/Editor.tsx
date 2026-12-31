import { useEffect, useRef, useState, type RefObject } from "react";
import { bytes, call, clock, fileSrc, on, type Item } from "./api";
import { Button, Icon } from "./ui";
import { savedVolume } from "./VideoPlayer";

/** A stretch of the original that stays, in seconds. */
type Part = { a: number; b: number };
const SHORTEST = 0.2;
const precise = (s: number) => { const t = Math.round(s * 10), m = Math.floor(t / 600); return `${m}:${String(Math.floor(t / 10) % 60).padStart(2, "0")}.${t % 10}`; };

export function Editor({ item, src, ratio, leave, back, saved, fail }: {
  item: Item; src: string; ratio: number; leave: RefObject<(then: () => void) => void>; back: () => void; saved: (path: string) => Promise<void>; fail: (e: unknown) => void;
}) {
  const video = useRef<HTMLVideoElement>(null), track = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null);
  const [length, setLength] = useState(0), [time, setTime] = useState(0), [playing, setPlaying] = useState(false);
  const [parts, setParts] = useState<Part[]>([]), [picked, setPicked] = useState(0), [zoom, setZoom] = useState(1);
  const [past, setPast] = useState<Part[][]>([]), [future, setFuture] = useState<Part[][]>([]);
  const [strip, setStrip] = useState<string[]>([]), [pct, setPct] = useState<number | null>(null);
  const [ask, setAsk] = useState<{ text: string; yes: string; go: () => void } | null>(null);
  const want = useRef(-1), live = useRef({ parts, playing }), grab = useRef<{ i: number; side: "a" | "b"; from: Part[] } | null>(null);
  live.current = { parts, playing };

  const total = parts.reduce((n, p) => n + p.b - p.a, 0);
  const changed = past.length > 0 && !(parts.length === 1 && parts[0].a === 0 && parts[0].b === length);
  const maxZoom = Math.max(1, Math.min(60, length / 8));

  const seek = (t: number) => {
    const v = video.current!, to = Math.min(Math.max(t, 0), length);
    setTime(to);
    if (v.seeking) want.current = to; else v.currentTime = to;
  };
  const commit = (next: Part[], before = parts) => { setPast((p) => [...p, before]); setFuture([]); setParts(next); };
  const undo = () => { if (!past.length) return; setFuture([parts, ...future]); setParts(past[past.length - 1]); setPast(past.slice(0, -1)); setPicked(0); };
  const redo = () => { if (!future.length) return; setPast([...past, parts]); setParts(future[0]); setFuture(future.slice(1)); setPicked(0); };
  const under = parts.findIndex((p) => time > p.a + SHORTEST && time < p.b - SHORTEST);
  const split = () => {
    if (under < 0) return;
    const p = parts[under];
    commit([...parts.slice(0, under), { a: p.a, b: time }, { a: time, b: p.b }, ...parts.slice(under + 1)]);
    setPicked(under + 1);
  };
  const remove = () => {
    if (parts.length < 2 || !parts[picked]) return;
    const next = parts.filter((_, i) => i !== picked);
    commit(next);
    setPicked(Math.min(picked, next.length - 1));
  };
  const toggle = () => {
    const v = video.current!;
    if (!v.paused) return v.pause();
    const last = parts[parts.length - 1];
    if (last && time >= last.b - 0.05) { v.currentTime = parts[0].a; setTime(parts[0].a); }
    v.play().catch(() => {});
  };
  const save = (replace: boolean) => {
    setAsk(null); setPct(0); video.current!.pause();
    call<string>("library_edit", { path: item.path, parts: parts.map((p) => [p.a, p.b]), replace })
      .then(saved, (e) => { setPct(null); if (e !== "Cancelled") fail(e); });
  };

  leave.current = (then) => {
    if (pct !== null) return;
    if (changed) setAsk({ text: "Leave without saving your edit?", yes: "Leave", go: then }); else then();
  };
  useEffect(() => () => { leave.current = (f) => f(); }, []);
  useEffect(() => on<number>("edit-progress", (p) => setPct((o) => (o === null ? o : p))), []);
  useEffect(() => { call<string[]>("library_strip", { path: item.path }).then(setStrip, () => {}); }, [item.path]);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const v = video.current, { parts } = live.current;
      if (!v || v.paused || v.seeking || !parts.length) return;
      const t = v.currentTime;
      // Jump over what was removed, so it plays like the finished clip.
      if (!parts.some((p) => t >= p.a - 0.02 && t < p.b)) {
        const next = parts.find((p) => p.a > t);
        if (next) v.currentTime = next.a; else { v.pause(); v.currentTime = parts[parts.length - 1].b; }
      }
      setTime(v.currentTime);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => { video.current!.volume = savedVolume(); }, []);
  // Keep the playhead in sight while zooming and playing.
  useEffect(() => {
    const s = scroll.current;
    if (!s || !length || zoom === 1) return;
    const x = (time / length) * s.scrollWidth;
    if (x < s.scrollLeft + 20 || x > s.scrollLeft + s.clientWidth - 20) s.scrollLeft = x - s.clientWidth / 2;
  }, [zoom, playing && time]);

  const at = (e: { clientX: number }) => { const r = track.current!.getBoundingClientRect(); return Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1) * length; };
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || !length || pct !== null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    video.current!.pause();
    const h = (e.target as HTMLElement).dataset;
    if (h.side) { const i = +h.part!; grab.current = { i, side: h.side as "a" | "b", from: parts }; setPicked(i); return; }
    const t = at(e), i = parts.findIndex((p) => t >= p.a && t <= p.b);
    if (i >= 0) setPicked(i);
    seek(t);
  };
  const move = (e: React.PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const t = at(e), g = grab.current;
    if (!g) return seek(t);
    const p = g.from[g.i], low = g.from[g.i - 1]?.b ?? 0, high = g.from[g.i + 1]?.a ?? length;
    const n = g.side === "a" ? { a: Math.min(Math.max(t, low), p.b - SHORTEST), b: p.b } : { a: p.a, b: Math.max(Math.min(t, high), p.a + SHORTEST) };
    setParts(g.from.map((x, i) => (i === g.i ? n : x)));
    seek(g.side === "a" ? n.a : n.b);
  };
  const up = () => { const g = grab.current; grab.current = null; if (g && parts !== g.from) commit(parts, g.from); };

  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    if (pct !== null || ask) return;
    const k = e.key.toLowerCase();
    const act: Record<string, () => void> = e.ctrlKey ? { z: e.shiftKey ? redo : undo, y: redo } : {
      " ": toggle, k: toggle, s: split, delete: remove, backspace: remove,
      arrowleft: () => seek(time - 1), arrowright: () => seek(time + 1), ",": () => seek(time - 1 / 60), ".": () => seek(time + 1 / 60),
    };
    if (e.altKey || !act[k] || (k === " " && (e.target as HTMLElement).closest("button"))) return;
    e.preventDefault(); act[k]();
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, []);

  const pc = (t: number) => `${length ? (t / length) * 100 : 0}%`;
  return (
    <div className="pb-3">
      <div className="relative mx-auto bg-black" style={{ aspectRatio: ratio, width: `min(100%, (100vh - 290px) * ${ratio})` }}>
        <video ref={video} src={src} preload="auto" className="block h-full w-full" onClick={toggle}
          onDurationChange={(e) => { const d = e.currentTarget.duration; if (isFinite(d)) { setLength(d); setParts((p) => (p.length ? p : [{ a: 0, b: d }])); } }}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={() => { fail("This video cannot be edited here"); back(); }}
          onSeeked={(e) => { if (want.current >= 0) { e.currentTarget.currentTime = want.current; want.current = -1; } }} />
        {!playing && pct === null && <button type="button" tabIndex={-1} aria-hidden="true" onClick={toggle} className="absolute left-1/2 top-1/2 grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-replay text-[#2a1c00] transition hover:scale-105 active:scale-95"><Icon name="play" size={24} fill /></button>}
      </div>

      <div className="flex items-center gap-1 px-3 pt-2.5">
        <Button aria-label={playing ? "Pause" : "Play"} className="w-10 !px-0" onClick={toggle}><Icon name={playing ? "pause" : "play"} fill /></Button>
        <Button title="Split at the playhead (S)" disabled={under < 0} onClick={split} className="ml-1"><Icon name="scissors" /> Split</Button>
        <Button title="Delete the selected section (Delete)" disabled={parts.length < 2} onClick={remove}><Icon name="trash" /> Delete section</Button>
        <Button tone="ghost" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!past.length} onClick={undo} className="ml-1 !px-2.5"><Icon name="undo" /></Button>
        <Button tone="ghost" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!future.length} onClick={redo} className="!px-2.5"><Icon name="redo" /></Button>
        <span className="num flex-1 text-center text-[13px] text-dim">{precise(time)} / {precise(length)}</span>
        {maxZoom > 1 && <>
          <Button tone="ghost" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(Math.max(1, zoom / 2))} className="!px-2.5"><Icon name="minus" /></Button>
          <Button tone="ghost" aria-label="Zoom in" title="Zoom in" disabled={zoom >= maxZoom} onClick={() => setZoom(Math.min(maxZoom, zoom * 2))} className="!px-2.5"><Icon name="plus" /></Button>
        </>}
      </div>

      <div ref={scroll} className="film mx-3 mt-2.5 overflow-x-auto overflow-y-hidden rounded-lg">
        <div ref={track} role="group" aria-label="Timeline" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          className="relative h-16 touch-none overflow-hidden rounded-lg bg-deep" style={{ width: `${zoom * 100}%` }}>
          <div className="pointer-events-none absolute inset-0 flex opacity-25 grayscale">{strip.map((p) => <img key={p} src={fileSrc(p)} alt="" draggable={false} className="h-full min-w-0 flex-1 object-cover" />)}</div>
          {length > 0 && parts.map((p, i) => (
            <div key={i} data-testid="part" aria-label={`Section ${i + 1}, ${precise(p.a)} to ${precise(p.b)}`} className="absolute inset-y-0 overflow-hidden rounded-md" style={{ left: pc(p.a), width: pc(p.b - p.a) }}>
              {/* The same pictures again, in color, cut to this section. */}
              <div className="pointer-events-none absolute inset-y-0 flex" style={{ left: `${(-p.a / (p.b - p.a)) * 100}%`, width: `${(length / (p.b - p.a)) * 100}%` }}>{strip.map((s) => <img key={s} src={fileSrc(s)} alt="" draggable={false} className="h-full min-w-0 flex-1 object-cover" />)}</div>
              <div className={`pointer-events-none absolute inset-0 rounded-md border-y-3 ${i === picked ? "border-replay bg-replay/10" : "border-white/45"}`} />
              {(["a", "b"] as const).map((side) => (
                <div key={side} data-side={side} data-part={i} title={side === "a" ? "Drag to trim the start" : "Drag to trim the end"}
                  className={`absolute inset-y-0 grid w-3 cursor-ew-resize place-items-center ${side === "a" ? "left-0 rounded-l-md" : "right-0 rounded-r-md"} ${i === picked ? "bg-replay" : "bg-[#8d8799]"}`}><span className="pointer-events-none h-5 w-0.5 rounded bg-[#2a1c00]" /></div>
              ))}
            </div>
          ))}
          <div className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_4px_#000]" style={{ left: pc(time) }}><span className="absolute -left-[5px] top-0 h-0 w-0 border-x-6 border-t-8 border-x-transparent border-t-white" /></div>
        </div>
      </div>

      <div className="mt-3 flex h-9 items-center gap-2 px-3">
        {pct !== null ? (
          <>
            <div role="progressbar" aria-label="Saving" aria-valuenow={pct} className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"><div className="h-full origin-left bg-replay transition-transform duration-200" style={{ transform: `scaleX(${pct / 100})` }} /></div>
            <span className="num w-24 text-right text-dim">Saving {pct}%</span>
            <Button onClick={() => call("library_edit_stop").catch(fail)}>Cancel</Button>
          </>
        ) : ask ? (
          <>
            <span role="alert" className="min-w-0 flex-1 truncate">{ask.text}</span>
            <Button autoFocus onClick={() => setAsk(null)}>Keep editing</Button>
            <Button tone="rec" onClick={() => { const f = ask.go; setAsk(null); f(); }}>{ask.yes}</Button>
          </>
        ) : (
          <>
            <Button tone="ghost" onClick={() => leave.current(back)}>Back</Button>
            <span className="num min-w-0 flex-1 truncate text-[13px] text-dim">{changed ? `New length ${clock(total)}, about ${bytes((item.size * total) / (length || 1))}` : "Drag the ends to trim. Split, then delete the part you don't want."}</span>
            <Button disabled={!changed} onClick={() => setAsk({ text: "Replace the original? It moves to the Recycle Bin.", yes: "Replace", go: () => save(true) })}>Replace original</Button>
            <Button tone="replay" disabled={!changed} onClick={() => save(false)}>Save as new</Button>
          </>
        )}
      </div>
    </div>
  );
}
