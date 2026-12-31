import { useEffect, useRef, useState } from "react";
import { clock } from "./api";
import { Icon } from "./ui";

export const savedVolume = () => { const v = parseFloat(localStorage.getItem("volume") ?? "1"); return v >= 0 && v <= 1 ? v : 1; };

const SPEEDS = [1, 1.5, 2, 0.25, 0.5];

/** Clutch's own player. The box takes the shape of the video, so nothing is
 *  left to fill with black, and the controls lie over the picture. */
export function VideoPlayer({ src, width, height, onError, prev, next }: { src: string; width?: number; height?: number; onError: () => void; prev?: () => void; next?: () => void }) {
  const box = useRef<HTMLDivElement>(null), video = useRef<HTMLVideoElement>(null), bar = useRef<HTMLInputElement>(null);
  const [ratio, setRatio] = useState(width && height ? width / height : 16 / 9);
  const [playing, setPlaying] = useState(false), [time, setTime] = useState(0), [length, setLength] = useState(0);
  const [volume, setVolume] = useState(savedVolume), [muted, setMuted] = useState(false), [full, setFull] = useState(false);
  const [shown, setShown] = useState(true), [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [speed, setSpeed] = useState(1);
  const drag = useRef({ on: false, resume: false, want: -1 }), idle = useRef(0);

  const wake = () => { setShown(true); clearTimeout(idle.current); idle.current = window.setTimeout(() => setShown(false), 2200); };
  const toggle = () => { const v = video.current!; if (v.paused) v.play().catch(() => {}); else v.pause(); };
  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : box.current!.requestFullscreen()).catch(() => {});
  // Only one seek runs at a time, so dragging stays smooth on long recordings.
  const seek = (t: number) => {
    const v = video.current!, to = Math.min(Math.max(t, 0), v.duration || 0);
    setTime(to);
    if (v.seeking) drag.current.want = to; else v.currentTime = to;
  };
  const loud = (v: number) => { const n = Math.min(Math.max(v, 0), 1); setVolume(n); setMuted(false); localStorage.setItem("volume", String(n)); };
  const drop = () => { const d = drag.current; if (!d.on) return; d.on = false; if (d.resume) video.current?.play().catch(() => {}); };

  // Another file in the same player keeps full screen, volume and speed.
  useEffect(() => { setTime(0); setLength(0); drag.current = { on: false, resume: false, want: -1 }; }, [src]);
  useEffect(() => { video.current!.playbackRate = video.current!.defaultPlaybackRate = speed; }, [speed, src]);
  useEffect(() => { const v = video.current!; v.volume = volume; v.muted = muted; }, [volume, muted]);
  useEffect(() => {
    wake();
    let raf = 0;
    const tick = () => { raf = requestAnimationFrame(tick); const v = video.current; if (v && !v.paused && !v.seeking && !drag.current.on) setTime(v.currentTime); };
    tick();
    const change = () => { setFull(!!document.fullscreenElement); wake(); };
    document.addEventListener("fullscreenchange", change);
    window.addEventListener("pointerup", drop);
    return () => { cancelAnimationFrame(raf); clearTimeout(idle.current); document.removeEventListener("fullscreenchange", change); window.removeEventListener("pointerup", drop); };
  }, []);

  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    if (e.ctrlKey || e.altKey || e.metaKey || (el instanceof HTMLInputElement && el.type !== "range")) return;
    const act: Record<string, () => void> = {
      " ": toggle, k: toggle, f: fullscreen, m: () => setMuted((m) => !m),
      ArrowLeft: () => seek(video.current!.currentTime - 5), ArrowRight: () => seek(video.current!.currentTime + 5),
      n: () => next?.(), p: () => prev?.(), PageDown: () => next?.(), PageUp: () => prev?.(),
      ArrowUp: () => loud(volume + 0.05), ArrowDown: () => loud(volume - 0.05),
    };
    const f = act[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    // Space on a focused button should press that button.
    if (!f || (e.key === " " && el.closest("button"))) return;
    e.preventDefault(); f(); wake();
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, []);

  const visible = shown || !playing, silent = muted || volume === 0;
  const ctl = "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-white transition hover:bg-white/15 active:scale-90";
  return (
    <div ref={box} data-player onPointerMove={wake} onPointerLeave={() => !drag.current.on && setShown(false)}
      className={`relative overflow-hidden bg-black ${full ? "h-screen w-screen" : "w-full"} ${visible ? "" : "cursor-none"}`} style={full ? undefined : { aspectRatio: ratio }}>
      <video ref={video} src={src} autoPlay className="block h-full w-full" onClick={toggle} onDoubleClick={fullscreen} onError={onError}
        onPlay={() => { setPlaying(true); wake(); }} onPause={() => !drag.current.on && setPlaying(false)}
        onEnded={() => setTime(video.current!.duration)} onDurationChange={(e) => isFinite(e.currentTarget.duration) && setLength(e.currentTarget.duration)}
        onLoadedMetadata={(e) => e.currentTarget.videoWidth && setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
        onSeeked={(e) => { const d = drag.current; if (d.want >= 0) { e.currentTarget.currentTime = d.want; d.want = -1; } }} />
      {!playing && (
        <button type="button" tabIndex={-1} aria-hidden="true" onClick={toggle} className="absolute left-1/2 top-1/2 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-replay text-[#2a1c00] transition hover:scale-105 active:scale-95"><Icon name="play" size={28} fill /></button>
      )}
      {([["Previous", "back", prev, "left-3"], ["Next", "next", next, "right-3"]] as const).map(([label, icon, go, side]) => go && (
        <button key={label} type="button" aria-label={label} title={`${label} (${label[0]})`} onClick={go}
          className={`absolute top-1/2 ${side} grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-black/60 text-white transition hover:bg-black/85 active:scale-90 ${visible ? "" : "pointer-events-none opacity-0"}`}><Icon name={icon} size={26} /></button>
      ))}
      <div className={`absolute inset-x-0 bottom-0 bg-linear-to-t from-black/80 to-transparent px-3 pb-2 pt-12 transition-opacity duration-200 ${visible ? "" : "pointer-events-none opacity-0"}`}>
        <div className="relative px-1.5" onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => { const r = bar.current!.getBoundingClientRect(), p = Math.min(Math.max((e.clientX - r.left - 7) / (r.width - 14), 0), 1); setHover({ x: e.clientX - r.left + 6, t: p * length }); }}>
          {hover && length > 0 && <span className="num pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md bg-deep px-2 py-0.5 text-[12px] text-ink" style={{ left: hover.x }}>{clock(hover.t)}</span>}
          <input ref={bar} type="range" data-first aria-label="Position" aria-valuetext={`${clock(time)} of ${clock(length)}`} min={0} max={length || 1} step="any" value={Math.min(time, length || 1)}
            className="timeline block w-full" style={{ "--fill": `${length ? (time / length) * 100 : 0}%` } as React.CSSProperties}
            onPointerDown={() => { const v = video.current!; drag.current = { on: true, resume: !v.paused && !v.ended, want: -1 }; v.pause(); }} onChange={(e) => seek(+e.target.value)} />
        </div>
        <div className="flex items-center gap-1">
          <button type="button" className={ctl} aria-label={playing ? "Pause" : "Play"} onClick={toggle}><Icon name={playing ? "pause" : "play"} size={20} fill /></button>
          <button type="button" className={ctl} aria-label={silent ? "Unmute" : "Mute"} onClick={() => (volume === 0 ? loud(0.5) : setMuted(!muted))}><Icon name={silent ? "muted" : "speaker"} size={20} /></button>
          <input type="range" aria-label="Volume" aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`} min={0} max={1} step={0.01} value={muted ? 0 : volume} className="timeline w-24"
            style={{ "--fill": `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties} onChange={(e) => loud(+e.target.value)} />
          <span className="num ml-3 flex-1 text-[13px] text-white">{clock(time)} <span className="text-white/60">/ {clock(length)}</span></span>
          <button type="button" className="num h-9 min-w-12 rounded-lg px-2 text-[13px] text-white transition hover:bg-white/15" aria-label={`Speed ${speed}`} title="Speed" onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}>{speed}×</button>
          <button type="button" className={ctl} aria-label={full ? "Leave full screen" : "Full screen"} onClick={fullscreen}><Icon name={full ? "shrink" : "expand"} size={20} /></button>
        </div>
      </div>
    </div>
  );
}
