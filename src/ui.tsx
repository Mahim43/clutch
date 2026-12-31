import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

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
  down: "m6 9 6 6 6-6",
  check: "m5 12.5 4.5 4.5L19 7.5",
  close: "M6 6l12 12M18 6 6 18",
  scissors: "M8.5 8.5 20 18M8.5 15.5 20 6M6 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M6 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5",
  speaker: "M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11",
  back: "m14 6-6 6 6 6",
  next: "m10 6 6 6-6 6",
  undo: "M9 7 4 12l5 5M4 12h10a6 6 0 0 1 0 12",
  redo: "m15 7 5 5-5 5M20 12H10a6 6 0 0 0 0 12",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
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

/** Red, so the way out is easy to find. */
export const CloseButton = ({ onClick, label = "Close" }: { onClick: () => void; label?: string }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-rec text-[#2b0507] transition hover:brightness-115 active:scale-90"><Icon name="close" size={20} /></button>
);

export function Switch({ on, set, label }: { on: boolean; set: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => set(!on)} className={`relative block h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ${on ? "bg-replay" : "bg-line"}`}>
      <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full transition-transform duration-200 ease-out ${on ? "translate-x-5 bg-[#2a1c00]" : "bg-dim"}`} />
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
        className={`num flex h-9 max-w-72 shrink-0 items-center gap-2 rounded-lg pl-3 pr-2 text-left transition-colors ${open ? "bg-line" : "bg-raised hover:bg-line"} ${compact ? "" : "min-w-44"} ${className}`}>
        <span className="min-w-0 flex-1 truncate">{options[now]?.[1]}</span>
        <span className={`text-dim transition-transform duration-200 ${open ? "rotate-180" : ""}`}><Icon name="down" size={16} /></span>
      </button>
      {open && (
        <div ref={list} id={id} role="listbox" aria-label={label} popover="manual"
          className="drop num fixed inset-auto m-0 max-w-[min(420px,90vw)] overflow-y-auto rounded-xl border border-line bg-raised p-1 text-[14px] text-ink shadow-[0_12px_32px_rgb(0_0_0/0.45)]">
          {options.map(([v, t], i) => (
            <div key={v} id={`${id}-${i}`} role="option" aria-selected={i === now} onPointerMove={() => i !== at && setAt(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(i)}
              className={`flex h-9 cursor-pointer items-center gap-3 rounded-lg pl-3 pr-2.5 ${i === at ? "bg-line" : ""} ${i === now ? "font-medium text-replay" : ""}`}>
              <span className="flex-1 truncate">{t}</span>
              <span className={i === now ? "" : "invisible"}><Icon name="check" size={16} /></span>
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
        {mark !== undefined && <span aria-hidden="true" className="pointer-events-none absolute top-full h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-dim" style={{ left: `calc(8px + (100% - 16px) * ${(mark - min) / (max - min)})` }} />}
      <input type="range" aria-label={label} aria-valuetext={show(v)} min={min} max={max} step={step} value={v} className={wide ? "w-full" : "w-52"}
        style={{ "--fill": `${((v - min) / (max - min)) * 100}%` } as React.CSSProperties}
        onChange={(e) => setV(+e.target.value)} onPointerUp={done} onKeyUp={done} onBlur={done} />
      </span>
      <span className={`num ${wide ? "w-11" : "w-20"} text-right text-dim`}>{show(v)}</span>
    </div>
  );
}

/** `ask` may hold back a close, to warn about unsaved work first. */
export function Dialog({ title, close, locked, ask, children }: { title: string; close: () => void; locked?: boolean; ask?: (then: () => void) => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); ref.current?.querySelector<HTMLElement>("[data-first]")?.focus(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={close} onCancel={(e) => { if (locked || document.fullscreenElement) e.preventDefault(); else if (ask) { e.preventDefault(); ask(close); } }}
      onClick={(e) => e.target === ref.current && (ask ? ask(close) : close())} className="rise m-auto rounded-2xl outline-none max-h-none max-w-none overflow-hidden bg-panel p-0 text-ink backdrop:bg-black/65">
      {children}
    </dialog>
  );
}
