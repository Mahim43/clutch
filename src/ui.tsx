import { useEffect, useRef, useState, type ReactNode } from "react";

const paths = {
  home: "M3 12h3l3-8 5 16 3-8h4",
  library: "M4 5h16v14H4zM4 9h16M4 15h16M8 5v14M16 5v14",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4.5v5M8 14.5v5",
  star: "m12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8L7 19l1.1-5.5L4 9.7 9.6 9z",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5",
  edit: "m4 20 1-4L16 5l3 3L8 19zM14 7l3 3",
  folder: "M3 6h6l2 2h10v11H3z",
  play: "M8 5v14l11-7z",
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  muted: "M4 9v6h4l5 4V5L8 9zM17 9.5l5 5M22 9.5l-5 5",
  expand: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  shrink: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  replay: "M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5M12 8v4.5l3 1.8",
  close: "M6 6l12 12M18 6 6 18",
  scissors: "M8.5 8.5 20 18M8.5 15.5 20 6M6 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M6 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5",
  speaker: "M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11",
  mic: "M12 4a2.5 2.5 0 0 0-2.5 2.5v5a2.5 2.5 0 0 0 5 0v-5A2.5 2.5 0 0 0 12 4M6 11.5a6 6 0 0 0 12 0M12 17.5V21",
};
export const Icon = ({ name, size = 18, fill }: { name: keyof typeof paths; size?: number; fill?: boolean }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
    <path d={paths[name]} />
  </svg>
);

export function Button({ tone = "plain", className = "", ...p }: { tone?: "plain" | "replay" | "rec" | "ghost" } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const t = {
    plain: "bg-raised hover:bg-line text-ink",
    replay: "bg-replay hover:brightness-110 text-[#2a1c00] font-semibold",
    rec: "bg-rec text-[#2b0507] hover:brightness-110 font-semibold",
    ghost: "text-dim hover:text-ink hover:bg-raised",
  }[tone];
  return <button type="button" className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 h-9 transition active:scale-[0.97] disabled:opacity-40 disabled:active:scale-100 ${t} ${className}`} {...p} />;
}

export function Switch({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => set(!on)} className={`relative block h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${on ? "bg-replay" : "bg-line"}`}>
      <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full transition-transform duration-200 ease-out ${on ? "translate-x-5 bg-[#2a1c00]" : "bg-dim"}`} />
    </button>
  );
}

export function Select({ value, set, options, label }: { value: string | number; set: (v: string) => void; options: [string | number, string][]; label: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => set(e.target.value)} className="h-9 min-w-44 max-w-72 rounded-lg bg-raised px-3 text-ink hover:bg-line transition-colors">
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
  );
}

/** Moves freely while dragging and reports the value once it is let go. */
export function Slider({ value, set, min, max, step = 1, label, show }: { value: number; set: (v: number) => void; min: number; max: number; step?: number; label: string; show: (v: number) => string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = () => v !== value && set(v);
  return (
    <div className="flex items-center gap-3">
      <input type="range" aria-label={label} aria-valuetext={show(v)} min={min} max={max} step={step} value={v} className="w-52"
        style={{ "--fill": `${((v - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onChange={(e) => setV(+e.target.value)} onPointerUp={done} onKeyUp={done} onBlur={done} />
      <span className="num w-20 text-right text-dim">{show(v)}</span>
    </div>
  );
}

export function Dialog({ title, close, locked, children }: { title: string; close: () => void; locked?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); ref.current?.querySelector<HTMLElement>("[data-first]")?.focus(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={close} onCancel={(e) => (locked || document.fullscreenElement) && e.preventDefault()} onClick={(e) => e.target === ref.current && close()} className="rise m-auto rounded-2xl max-h-none max-w-none overflow-hidden bg-panel p-0 text-ink backdrop:bg-black/65">
      {children}
    </dialog>
  );
}
