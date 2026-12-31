import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { call, on, type Item } from "./api";
import { Home } from "./Home";
import { Library } from "./Library";
import { Preview } from "./Preview";
import { useClutch, type Open } from "./state";
import { SettingsPage } from "./SettingsPage";
import { UpdateDialog } from "./Updates";
import logo from "./logo.png";
import "./style.css";

type Page = "home" | "library" | "settings";
const PAGES: [Page, string][] = [["home", "Replay"], ["library", "Library"], ["settings", "Settings"]];
const ENCODERS: Record<string, string> = { nvenc: "NVIDIA", amf: "AMD", qsv: "Intel", x264: "CPU" };

function App() {
  const [page, setPage] = useState<Page>("home");
  const { s, st, items, note, fail, reload, update } = useClutch();
  const [open, setOpen] = useState<Open>();
  const show = (i: Item, list: Item[]) => setOpen({ path: i.path, list: list.map((x) => x.path) });
  useEffect(() => on<Page>("page", (p) => { setOpen(undefined); setPage(p); }), []);

  if (!s || !st) return note?.bad ? <p className="p-8 text-alarm">{note.text}</p> : null;
  const rec = st.recordingSince !== null, problem = st.problem ?? st.audioProblem;
  const banner = "flex items-center gap-4 border-b border-line bg-panel px-6 py-3";

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-6 border-b border-line bg-deep px-6">
        <div className="flex items-center gap-2 text-[16px] font-medium"><img src={logo} alt="" className="h-6 w-6" />Clutch</div>
        <nav className="flex gap-1">
          {PAGES.map(([k, t]) => (
            <button key={k} type="button" aria-current={page === k ? "page" : undefined} onClick={() => setPage(k)} className={`h-8 rounded-md px-3 transition-colors ${page === k ? "bg-raised text-ink" : "text-dim hover:text-ink"}`}>{t}</button>
          ))}
        </nav>
        <div className="num ml-auto flex items-center gap-4 text-[13px] text-dim">
          {st.capturing && <span className="text-mute max-[899px]:hidden">{st.width} × {st.height}, {st.fps} fps, {s.bitrateMbps} Mbps, {ENCODERS[st.encoder] ?? st.encoder}</span>}
          <span role="status" className="flex items-center gap-2">
            {st.saving > 0 ? <>Saving {Math.round(st.saveProgress * 100)}%</>
              : rec ? <span className="flex items-center gap-2 text-alarm"><span className="live-dot h-2 w-2 rounded-full bg-current" />Recording</span>
              : <><span className={`h-2 w-2 rounded-full ${s.replayOn && st.capturing ? "bg-replay" : "bg-track"}`} />{!s.replayOn ? "Replay off" : st.capturing ? "Replay on" : "Starting"}</>}
          </span>
        </div>
      </header>
      {problem && <div role="alert" className={banner}><span className="flex-1 text-alarm">{problem}</span><button type="button" className="underline underline-offset-4" onClick={() => setPage("settings")}>Settings</button></div>}
      {st.hotkeyErrors.length > 0 && page !== "settings" && <div role="alert" className={banner}><span className="flex-1 text-replay">Another app is using one of the hotkeys</span><button type="button" className="underline underline-offset-4" onClick={() => setPage("settings")}>Change it</button></div>}
      <main key={page} className="min-h-0 flex-1 overflow-y-auto">
        {page === "home" && <Home st={st} s={s} items={items} update={update} open={(i) => show(i, items)} go={setPage} record={() => call("toggle_recording").catch(fail)} />}
        {page === "library" && <Library items={items} open={show} fail={fail} reload={reload} />}
        {page === "settings" && <SettingsPage s={s} st={st} update={update} fail={fail} />}
      </main>
      {open && <Preview open={open} setOpen={setOpen} items={items} fail={fail} reload={reload} />}
      <UpdateDialog recording={rec} />
      {note && <div key={note.id} role={note.bad ? "alert" : "status"} className={`rise fixed bottom-6 left-6 z-10 max-w-lg rounded-lg border border-line bg-raised px-4 py-3 shadow-[0_8px_24px_rgb(0_0_0/0.4)] ${note.bad ? "text-alarm" : ""}`}>{note.text}</div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
