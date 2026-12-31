import { useCallback, useEffect, useRef, useState } from "react";
import { call, clock, here, on, type EngineEvent, type Item, type Settings, type Status } from "./api";

export interface Note { text: string; bad: boolean; id: number }

/** Settings, status and files, kept up to date while `active`. */
export function useClutch(active = true) {
  const [s, setS] = useState<Settings>(), [st, setSt] = useState<Status>(), [items, setItems] = useState<Item[]>([]);
  const [note, setNote] = useState<Note>();
  const queue = useRef(Promise.resolve());
  const latest = useRef<Settings>(undefined);

  const say = useCallback((text: string, bad = false) => setNote({ text, bad, id: Date.now() }), []);
  const fail = useCallback((e: unknown) => say(String(e), true), [say]);
  const reload = useCallback(() => call<Item[]>("library_list").then(setItems, fail), [fail]);
  const loadSettings = useCallback(() => call<Settings>("settings").then((v) => { latest.current = v; setS(v); }), []);

  useEffect(() => {
    if (!active) return;
    let stop = false, timer = 0;
    const first = () => loadSettings().then(reload, (e) => { fail(e); if (!stop) setTimeout(first, 500); });
    first();
    const poll = async () => {
      clearTimeout(timer);
      try { const v = await call<Status>("status"); if (!stop) setSt(v); } catch (e) { fail(e); }
      // Nobody can see it while the window is closed.
      if (!stop) timer = window.setTimeout(poll, document.hidden ? 2000 : 200);
    };
    poll();
    const seen = () => { if (!document.hidden) poll(); };
    document.addEventListener("visibilitychange", seen);
    const offs = [
      on("library", () => void reload()),
      on<string | null>("settings", (from) => { if (from !== here) void loadSettings(); }),
      on<EngineEvent>("engine", (e) => {
        if (e.kind === "saved") say(`${e.what === "clip" ? "Clip" : "Recording"} saved, ${clock(e.secs)} long`);
        if (e.kind === "failed" || e.kind === "problem") say(e.message, true);
      }),
    ];
    return () => { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", seen); offs.forEach((f) => f()); };
  }, [active]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(undefined), note.bad ? 9000 : 3500);
    return () => clearTimeout(t);
  }, [note]);

  /** Show the change at once, send in order, and go back if it is refused. */
  const update = useCallback((patch: Partial<Settings>) => {
    const next = { ...latest.current!, ...patch };
    latest.current = next;
    setS(next);
    queue.current = queue.current.then(() => call("save_settings", { settings: next })).then(() => {}, (e) => { fail(e); return loadSettings(); });
  }, []);
  return { s, st, items, note, fail, reload, update };
}

/** What the preview shows, and the files it can step through. */
export interface Open { path: string; list: string[] }

const PRESETS = [30, 60, 120, 300, 600, 900];
/** Clip lengths for a drop-down, with the one from Settings if it is another. */
export const lengths = (now: number) => [...new Set([...PRESETS, now])].sort((a, b) => a - b).map((p): [number, string] => [p, p < 60 ? `${p} sec` : p % 60 ? clock(p) : `${p / 60} min`]);
