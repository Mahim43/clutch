import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { call, on, type Item } from "./api";
import { Home } from "./Home";
import { Library } from "./Library";
import { Preview } from "./Preview";
import { useClutch, type Open } from "./state";
import { SettingsPage } from "./SettingsPage";
import { UpdateDialog } from "./Updates";
import { Icon } from "./ui";
import logo from "./logo.png";
import "./style.css";

type Page = "home" | "library" | "settings";

function App() {
  const [page, setPage] = useState<Page>("home");
  const { s, st, items, note, fail, reload, update } = useClutch();
  const [open, setOpen] = useState<Open>();
  const show = (i: Item, list: Item[]) => setOpen({ path: i.path, list: list.map((x) => x.path) });
  useEffect(() => on<Page>("page", (p) => { setOpen(undefined); setPage(p); }), []);

  if (!s || !st) return note?.bad ? <p className="p-8 text-rec">{note.text}</p> : null;
  const rec = st.recordingSince !== null, problem = st.problem ?? st.audioProblem;
  const nav: [Page, string][] = [["home", "Replay"], ["library", "Library"], ["settings", "Settings"]];

  return (
    <div className="flex h-full">
      <nav className="flex w-48 shrink-0 flex-col gap-1 border-r border-line p-4">
        <div className="mb-4 flex items-center gap-2.5 px-2 pt-1 text-lg font-bold">
          <img src={logo} alt="" className="h-7 w-7" />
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
        {page === "home" && <Home st={st} s={s} items={items} update={update} open={(i) => show(i, items)} go={setPage} record={() => call("toggle_recording").catch(fail)} />}
        {page === "library" && <Library items={items} open={show} fail={fail} reload={reload} />}
        {page === "settings" && <SettingsPage s={s} st={st} update={update} fail={fail} />}
      </main>
      {open && <Preview open={open} setOpen={setOpen} items={items} fail={fail} reload={reload} />}
      <UpdateDialog recording={rec} />
      {note && <div key={note.id} role={note.bad ? "alert" : "status"} className={`rise fixed bottom-6 left-1/2 z-10 max-w-lg -translate-x-1/2 rounded-xl px-5 py-3 shadow-xl ${note.bad ? "bg-rec text-[#2b0507]" : "bg-ink text-base font-medium"} text-[14px]`} style={{ color: note.bad ? undefined : "#17151d" }}>{note.text}</div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
