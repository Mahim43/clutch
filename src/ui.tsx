import { Check, ChevronDown, ChevronLeft, ChevronRight, FolderOpen, Maximize, Minimize, Minus, Pause, Pencil, Play, Plus, Redo2, Scissors, Star, Trash2, Undo2, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { keys } from "./api";

const icons = {
  star: Star, trash: Trash2, edit: Pencil, folder: FolderOpen, play: Play, pause: Pause, muted: VolumeX, speaker: Volume2, expand: Maximize, shrink: Minimize,
  down: ChevronDown, check: Check, close: X, scissors: Scissors, back: ChevronLeft, next: ChevronRight, undo: Undo2, redo: Redo2, plus: Plus, minus: Minus,
};
export const Icon = ({ name, size = 16, fill }: { name: keyof typeof icons; size?: number; fill?: boolean }) => {
  const I = icons[name];
  return <I size={size} strokeWidth={1.5} fill={fill ? "currentColor" : "none"} aria-hidden="true" className="shrink-0" />;
};

/** A hotkey, drawn as the keys to press. */
export const Keys = ({ of, className = "" }: { of: string; className?: string }) => (
  <kbd aria-label={keys(of)} className={`inline-flex gap-1 align-middle font-sans ${className}`}>
    {keys(of).split("+").map((k) => <span key={k} className="grid h-5 min-w-5 place-items-center rounded border border-b-2 border-current/25 px-1 text-[12px] leading-none">{k}</span>)}
  </kbd>
);

/** The mark from the icon: play between two brackets. */
export const PlayMark = ({ size = 44 }: { size?: number }) => (
  <span className="grid place-items-center rounded-lg bg-black/70 text-replay" style={{ width: size * 1.3, height: size }}>
    <svg width={size * 0.95} height={size * 0.62} viewBox="0 0 38 25" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 2H5a3 3 0 0 0-3 3v15a3 3 0 0 0 3 3h4M29 2h4a3 3 0 0 1 3 3v15a3 3 0 0 1-3 3h-4" />
      <path d="M15.5 8v9l8-4.5z" fill="currentColor" strokeWidth="2" />
    </svg>
  </span>
);

export function Button({ tone = "plain", className = "", ...p }: { tone?: "plain" | "main" | "rec" | "ghost" } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const t = {
    plain: "bg-raised hover:bg-over text-ink",
    main: "bg-ink hover:bg-white text-deep font-medium",
    rec: "bg-rec text-white hover:bg-[#c2333a] font-medium",
    ghost: "text-dim hover:text-ink hover:bg-raised",
  }[tone];
  return <button type="button" className={`inline-flex h-8 items-center justify-center gap-2 rounded-md px-3 transition-[color,background-color,transform] active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100 ${t} ${className}`} {...p} />;
}

/** Red, so the way out is easy to find. */
export const CloseButton = ({ onClick, label = "Close" }: { onClick: () => void; label?: string }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick} className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-rec text-white transition-colors hover:bg-[#c2333a]"><Icon name="close" size={18} /></button>
);

/** `level` goes from 0 to 1. */
export const Meter = ({ level, label }: { level: number; label?: string }) => (
  <div className="meter" {...(label ? { role: "meter", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(level * 100) } : {})}>
    <div style={{ clipPath: `inset(0 ${100 - level * 100}% 0 0)` }} />
  </div>
);
export const loudness = (v: number) => Math.sqrt(Math.min(v, 1));

export const Progress = ({ pct, label, className = "" }: { pct: number; label: string; className?: string }) => (
  <div role="progressbar" aria-label={label} aria-valuenow={pct} className={`h-1 overflow-hidden rounded-xs bg-track ${className}`}><div className="h-full origin-left bg-replay transition-transform" style={{ transform: `scaleX(${pct / 100})` }} /></div>
);

export function Switch({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => set(!on)} className={`relative block h-5 w-9 shrink-0 rounded-[5px] transition-colors ${on ? "bg-replay" : "bg-track"}`}>
      <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-[3px] transition-[transform,background-color] ${on ? "translate-x-4 bg-deep" : "bg-dim"}`} />
    </button>
  );
}

/** A drop-down in Clutch's own style. The list opens above everything else. */
export function Select({ value, set, options, label, compact, className = "" }: { value: string | number; set: (v: string) => void; options: [string | number, string][]; label: string; compact?: boolean; className?: string }) {
  const id = useId(), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [at, setAt] = useState(0), typed = useRef({ text: "", time: 0 });
  const now = Math.max(0, options.findIndex(([v]) => v === value));
  const show = () => { setAt(now); setOpen(true); };
  const pick = (i: number) => { setOpen(false); if (options[i][0] !== value) set(String(options[i][0])); };

  useLayoutEffect(() => {
    if (!open) return;
    const l = list.current!, r = button.current!.getBoundingClientRect();
    l.showPopover();
    const below = innerHeight - r.bottom - 14, above = r.top - 14, up = l.scrollHeight > below && above > below;
    l.style.minWidth = `${r.width}px`;
    l.style.maxHeight = `${Math.min(up ? above : below, 340)}px`;
    // A list wider than its button grows inwards.
    const left = compact || r.left < innerWidth / 2 ? r.left : r.right - l.offsetWidth;
    l.style.left = `${Math.max(8, Math.min(left, innerWidth - l.offsetWidth - 8))}px`;
    if (up) l.style.bottom = `${innerHeight - r.top + 6}px`; else l.style.top = `${r.bottom + 6}px`;
    l.style.transformOrigin = up ? "bottom" : "top";
    const away = (e: Event) => { const t = e.target as Node; if (!l.contains(t) && !button.current?.contains(t)) setOpen(false); };
    const shut = () => setOpen(false);
    const moved = () => { if (button.current?.getBoundingClientRect().top !== r.top) shut(); };
    document.addEventListener("pointerdown", away, true); document.addEventListener("scroll", moved, true);
    window.addEventListener("resize", shut); window.addEventListener("blur", shut);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("scroll", moved, true); window.removeEventListener("resize", shut); window.removeEventListener("blur", shut); };
  }, [open]);
  useEffect(() => { if (open) list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [open, at]);

  const key = (e: React.KeyboardEvent) => {
    const last = options.length - 1;
    const move: Record<string, number> = { ArrowDown: Math.min(at + 1, last), ArrowUp: Math.max(at - 1, 0), Home: 0, End: last };
    if (e.key === "Tab") return setOpen(false);
    if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); return setOpen(false); }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); return open ? pick(at) : show(); }
    if (e.key in move) { e.preventDefault(); return open ? setAt(move[e.key]) : show(); }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      const t = typed.current, fresh = Date.now() - t.time > 700;
      typed.current = { text: (fresh ? "" : t.text) + e.key.toLowerCase(), time: Date.now() };
      const i = options.findIndex(([, n]) => n.toLowerCase().startsWith(typed.current.text));
      if (i >= 0) { if (!open) setOpen(true); setAt(i); }
    }
  };
  return (
    <>
      <button ref={button} type="button" role="combobox" title={compact ? options[now]?.[1] : undefined} aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open ? `${id}-${at}` : undefined}
        onClick={() => (open ? setOpen(false) : show())} onKeyDown={key}
        className={`num flex h-8 max-w-72 shrink-0 items-center gap-2 rounded-md pl-3 pr-2 text-left transition-colors ${open ? "bg-over" : "bg-raised hover:bg-over"} ${compact ? "" : "min-w-44"} ${className}`}>
        <span className="min-w-0 flex-1 truncate">{options[now]?.[1]}</span>
        <span className={`text-mute transition-transform ${open ? "rotate-180" : ""}`}><Icon name="down" size={16} /></span>
      </button>
      {open && (
        <div ref={list} id={id} role="listbox" aria-label={label} popover="manual"
          className="drop num fixed inset-auto m-0 max-w-[min(420px,90vw)] overflow-y-auto rounded-lg border border-line bg-raised p-1 text-[14px] text-ink shadow-[0_8px_24px_rgb(0_0_0/0.4)]">
          {options.map(([v, t], i) => (
            <div key={v} id={`${id}-${i}`} role="option" aria-selected={i === now} onPointerMove={() => i !== at && setAt(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(i)}
              className={`flex h-8 cursor-pointer items-center gap-3 rounded pl-2 pr-2 ${i === at ? "bg-over" : ""} ${i === now ? "" : "text-dim"}`}>
              <span className="flex-1 truncate">{t}</span>
              <span className={i === now ? "text-replay" : "invisible"}><Icon name="check" size={16} /></span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Moves freely while dragging and reports the value once it is let go. */
export function Slider({ value, set, min, max, step = 1, label, show, mark, wide }: { value: number; set: (v: number) => void; min: number; max: number; step?: number; label: string; show: (v: number) => string; mark?: number; wide?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = () => v !== value && set(v);
  return (
    <div className="flex items-center gap-3">
      <span className={`relative flex ${wide ? "flex-1" : ""}`}>
        {mark !== undefined && <span aria-hidden="true" className="pointer-events-none absolute top-full h-1 w-px -translate-x-1/2 bg-mute" style={{ left: `calc(5px + (100% - 10px) * ${(mark - min) / (max - min)})` }} />}
      <input type="range" aria-label={label} aria-valuetext={show(v)} min={min} max={max} step={step} value={v} className={wide ? "w-full" : "w-52"}
        style={{ "--fill": `${((v - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onChange={(e) => setV(+e.target.value)} onPointerUp={done} onKeyUp={done} onBlur={done} />
      </span>
      <span className={`num ${wide ? "w-11" : "w-20"} text-right text-dim`}>{show(v)}</span>
    </div>
  );
}

export function Dialog({ title, close, locked, children }: { title: string; close: () => void; locked?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); ref.current?.querySelector<HTMLElement>("[data-first]")?.focus(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={close} onCancel={(e) => (locked || document.fullscreenElement) && e.preventDefault()} onClick={(e) => e.target === ref.current && close()} className="rise m-auto rounded-xl border border-line outline-none max-h-none max-w-none overflow-hidden bg-panel p-0 text-ink backdrop:bg-black/70">
      {children}
    </dialog>
  );
}
