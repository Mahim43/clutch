import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { call, clock, on, type EngineEvent, type Item, type Settings, type Status } from "./api";
import { Home, recordLevels } from "./Home";
import { Library, Player } from "./Library";
import { SettingsPage } from "./SettingsPage";
import { Icon } from "./ui";
import "./style.css";

type Page = "home" | "library" | "settings";

function App() {
  const [page, setPage] = useState<Page>("home");
  const [s, setS] = useState<Settings>(), [st, setSt] = useState<Status>(), [items, setItems] = useState<Item[]>([]);
  const [playing, setPlaying] = useState<string>(), [flash, setFlash] = useState(0);
  const [note, setNote] = useState<{ text: string; bad: boolean; id: number }>();
  const queue = useRef(Promise.resolve());
  const latest = useRef<Settings>(undefined);

  const say = useCallback((text: string, bad = false) => setNote({ text, bad, id: Date.now() }), []);
  const fail = useCallback((e: unknown) => say(String(e), true), [say]);
  const loadLibrary = useCallback(() => void call<Item[]>("library_list").then(setItems, fail), [fail]);
  const loadSettings = useCallback(() => call<Settings>("settings").then((v) => { latest.current = v; setS(v); }), []);

  useEffect(() => {
    let stop = false;
    const first = () => loadSettings().then(loadLibrary, (e) => { fail(e); if (!stop) setTimeout(first, 500); });
    first();
    const poll = async () => {
      if (stop) return;
      try { const v = await call<Status>("status"); recordLevels(v); setSt(v); } catch (e) { fail(e); }
      setTimeout(poll, 200);
    };
    poll();
    const offs = [
      on("library", loadLibrary),
      on("settings", () => void loadSettings()),
      on<EngineEvent>("engine", (e) => {
        if (e.kind === "saving" && e.what === "clip") setFlash((n) => n + 1);
        if (e.kind === "saved") say(`${e.what === "clip" ? "Clip" : "Recording"} saved, ${clock(e.secs)} long`);
        if (e.kind === "failed" || e.kind === "problem") say(e.message, true);
      }),
    ];
    return () => { stop = true; offs.forEach((f) => f()); };
  }, []);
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

  if (!s || !st) return note?.bad ? <p className="p-8 text-rec">{note.text}</p> : null;
  const current = items.find((i) => i.path === playing);
  const rec = st.recordingSince !== null, problem = st.problem ?? st.audioProblem;
  const nav: [Page, string][] = [["home", "Replay"], ["library", "Library"], ["settings", "Settings"]];

  return (
    <div className="flex h-full">
      <nav className="flex w-48 shrink-0 flex-col gap-1 border-r border-line p-4">
        <div className="mb-4 flex items-center gap-2.5 px-2 pt-1 text-lg font-bold">
          <span className="flex h-5 items-center gap-[3px]" aria-hidden="true">{[8, 14, 20, 12].map((h, i) => <span key={i} className={`w-[4px] rounded-full ${i < 2 ? "bg-dim" : "bg-replay"}`} style={{ height: h }} />)}</span>
          Clutch
        </div>
        {nav.map(([k, t]) => (
          <button key={k} type="button" aria-current={page === k ? "page" : undefined} onClick={() => setPage(k)} className={`flex h-10 items-center gap-3 rounded-lg px-3 transition ${page === k ? "bg-raised font-medium" : "text-dim hover:text-ink"}`}>
            <Icon name={k} /> {t}
          </button>
        ))}
        <div className="mt-auto px-3 pb-1 text-[13px] text-dim" role="status">
          {st.saving > 0 ? <span className="num">Saving {Math.round(st.saveProgress * 100)}%</span>
            : rec ? <span className="flex items-center gap-2 text-rec"><span className="live-dot h-2 w-2 rounded-full bg-rec" /> Recording</span>
            : s.replayOn ? <span className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${st.capturing ? "bg-replay" : "bg-line"}`} /> {st.capturing ? "Replay on" : "Starting"}</span> : "Replay off"}
        </div>
      </nav>
      <main className="flex-1 overflow-y-auto">
        {problem && <div role="alert" className="flex items-center gap-3 bg-rec/15 px-7 py-3 text-[#ffb3b5]"><span className="flex-1">{problem}</span><button type="button" className="underline" onClick={() => setPage("settings")}>Settings</button></div>}
        {st.hotkeyErrors.length > 0 && page !== "settings" && <div role="alert" className="flex items-center gap-3 bg-replay/12 px-7 py-3 text-replay"><span className="flex-1">A hotkey is taken by another app and does not work here.</span><button type="button" className="underline" onClick={() => setPage("settings")}>Change it</button></div>}
        {page === "home" && <Home st={st} s={s} items={items} update={update} flash={flash} open={(i) => setPlaying(i.path)} go={setPage} clip={() => call("save_clip").catch(fail)} record={() => call("toggle_recording").catch(fail)} />}
        {page === "library" && <Library items={items} open={(i) => setPlaying(i.path)} fail={fail} reload={loadLibrary} />}
        {page === "settings" && <SettingsPage s={s} st={st} update={update} fail={fail} />}
      </main>
      {current && <Player key={current.path} item={current} close={() => setPlaying(undefined)} fail={fail} reload={loadLibrary} />}
      {note && <div key={note.id} role={note.bad ? "alert" : "status"} className={`rise fixed bottom-6 left-1/2 z-10 max-w-lg -translate-x-1/2 rounded-xl px-5 py-3 shadow-xl ${note.bad ? "bg-rec text-[#2b0507]" : "bg-ink text-base font-medium"} text-[14px]`} style={{ color: note.bad ? undefined : "#17151d" }}>{note.text}</div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
