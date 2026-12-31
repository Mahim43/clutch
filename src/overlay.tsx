import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { call, clock, fileSrc, keys, on, real, useMics, type Item } from "./api";
import { Viewer } from "./Preview";
import { useClutch, type Open } from "./state";
import { CloseButton, Icon, Select, Slider, Switch } from "./ui";
import logo from "./logo.png";
import "./style.css";

const LENGTHS = [30, 60, 120, 300, 600, 900];

/** The side menu that slides in over a game. */
function Overlay() {
  const [open, setOpen] = useState(!real), [leaving, setLeaving] = useState(false);
  useEffect(() => on<boolean>("overlay", (v) => { setLeaving(!v); if (v) setOpen(true); }), []);
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => { setOpen(false); setLeaving(false); call("overlay_hide").catch(() => {}); }, 170);
    return () => clearTimeout(t);
  }, [leaving]);
  return open ? <Menu leaving={leaving} close={() => setLeaving(true)} /> : null;
}

function Menu({ leaving, close }: { leaving: boolean; close: () => void }) {
  const { s, st, items, note, fail, reload, update } = useClutch();
  const [shown, setShown] = useState<Open>(), [now, setNow] = useState(Date.now());
  const mics = useMics("Default microphone");
  // Escape and a click beside the menu close the player first, then the menu.
  const back = useRef(close);
  back.current = shown ? () => setShown(undefined) : close;
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  useEffect(() => {
    // Drop-downs, dialogs and full screen use Escape first.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector("dialog[open]")) back.current(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
  if (!s || !st) return null;
  const rec = st.recordingSince !== null, lengths = LENGTHS.includes(s.replaySecs) ? LENGTHS : [...LENGTHS, s.replaySecs].sort((a, b) => a - b);
  const to = (page: string) => call("open_main", { page }).catch(fail);
  const show = (i: Item) => setShown({ path: i.path, list: items.map((x) => x.path) });
  const big = "flex h-28 flex-col items-start justify-between rounded-xl p-4 text-left transition active:scale-[0.97]";
  const problem = st.problem ?? st.audioProblem;

  return (
    <div className="h-screen">
      <div aria-hidden="true" onClick={() => back.current()} className={`shade absolute inset-0 bg-black/45 ${leaving ? "opacity-0 transition-opacity duration-150" : ""}`} />
      <aside aria-label="Clutch side menu" className={`slide absolute inset-y-0 left-0 flex w-[392px] flex-col bg-deep shadow-[8px_0_40px_rgb(0_0_0/0.5)] ${leaving ? "-translate-x-full transition-transform duration-150 ease-in" : ""}`}>
        <header className="flex items-center gap-2.5 px-5 pb-3 pt-5 text-lg font-bold">
          <img src={logo} alt="" className="h-7 w-7" /><span className="flex-1">Clutch</span>
          <CloseButton onClick={close} label="Close side menu" />
        </header>
        <div className="film flex-1 overflow-y-auto px-5 pb-4">
          {problem && <p role="alert" className="mb-3 rounded-lg bg-rec/15 px-3 py-2 text-[13px] text-[#ffb3b5]">{problem}</p>}
          <div className="grid grid-cols-2 gap-3">
            <button type="button" disabled={!s.replayOn} onClick={() => call("save_clip").catch(fail)} className={`${big} ${s.replayOn ? "bg-replay text-[#2a1c00] hover:brightness-110" : "bg-panel text-dim"}`}>
              <Icon name="scissors" size={26} />
              <span><span className="block font-semibold">Save clip</span><span className="text-[13px] opacity-75">{s.replayOn ? keys(s.hotkeyClip) || "Last moments" : "Replay is off"}</span></span>
            </button>
            <button type="button" onClick={() => call("toggle_recording").catch(fail)} className={`${big} ${rec ? "bg-rec text-[#2b0507]" : "bg-panel hover:bg-raised"}`}>
              <span className={`grid h-7 w-7 place-items-center rounded-full border-2 ${rec ? "border-[#2b0507]" : "border-rec"}`}><span className={`bg-current transition-all duration-200 ${rec ? "h-2.5 w-2.5 rounded-[3px]" : "h-3.5 w-3.5 rounded-full text-rec"}`} /></span>
              <span><span className="num block font-semibold">{rec ? `Stop ${clock((now - st.recordingSince!) / 1000)}` : "Record"}</span><span className={`text-[13px] ${rec ? "opacity-75" : "text-dim"}`}>{keys(s.hotkeyRecord) || "Full recording"}</span></span>
            </button>
          </div>

          <section aria-label="Instant replay" className="mt-3 flex h-16 items-center gap-3 rounded-xl bg-panel px-4">
            <span className={s.replayOn ? "text-replay" : "text-dim"}><Icon name="replay" size={22} /></span>
            <h2 className="min-w-0 flex-1 truncate font-semibold">Instant replay</h2>
            <Select compact className="w-24" label="Clip length" value={s.replaySecs} set={(v) => update({ replaySecs: +v })} options={lengths.map((p) => [p, p < 60 ? `${p} sec` : p % 60 ? clock(p) : `${p / 60} min`])} />
            <Switch on={s.replayOn} set={(v) => update({ replayOn: v })} label="Instant replay" />
          </section>

          <section aria-label="Sound" className="mt-3 rounded-xl bg-panel px-4 py-1">
            {([["PC sound", "speaker", "systemOn", "systemVolume", st.systemLevel], ["Microphone", "mic", "micOn", "micVolume", st.micLevel]] as const).map(([name, icon, sw, vol, level]) => (
              <div key={name} className="border-t border-line py-3 first:border-0">
                <div className="flex items-center gap-3">
                  <span className={s[sw] ? "text-ink" : "text-dim"}><Icon name={icon} size={22} /></span>
                  <h2 className="flex-1 font-semibold">{name}</h2>
                  <Switch on={s[sw]} set={(v) => update({ [sw]: v })} label={name} />
                </div>
                {s[sw] && <>
                  <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-line"><div className="h-full origin-left rounded-full bg-good transition-transform duration-200" style={{ transform: `scaleX(${Math.sqrt(Math.min(level, 1))})` }} /></div>
                  <div className="mt-2.5"><Slider wide label={`${name} volume`} mark={100} min={0} max={200} step={5} value={s[vol]} set={(v) => update({ [vol]: v })} show={(v) => `${v}%`} /></div>
                </>}
                {name === "Microphone" && s.micOn && <div className="mt-2.5"><Select className="w-full !max-w-none" label="Microphone device" value={s.micDevice} set={(v) => update({ micDevice: v })} options={mics(s.micDevice)} /></div>}
              </div>
            ))}
          </section>

          <h2 className="mb-2 mt-5 font-semibold">Latest</h2>
          {items.length ? (
            <div className="grid grid-cols-2 gap-3">
              {items.slice(0, 40).map((i) => (
                <button key={i.path} type="button" title={i.name} aria-label={`Play ${i.name}`} aria-current={shown?.path === i.path ? "true" : undefined} onClick={() => show(i)} className={`group relative aspect-video overflow-hidden rounded-lg bg-panel text-left ${shown?.path === i.path ? "outline-2 outline-offset-2 outline-replay" : ""}`}>
                  {i.meta?.thumb && <img src={fileSrc(i.meta.thumb)} alt="" loading="lazy" className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]" />}
                  <span className="absolute inset-x-0 bottom-0 flex items-end gap-2 bg-linear-to-t from-black/85 to-transparent px-2 pb-1.5 pt-6 text-[12px] text-white"><span className="min-w-0 flex-1 truncate">{i.name}</span>{i.meta && <span className="num">{clock(i.meta.secs)}</span>}</span>
                </button>
              ))}
            </div>
          ) : <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-dim">Your clips show up here.</p>}
        </div>
        <footer className="flex items-center gap-1 border-t border-line px-3 py-3">
          {([["library", "Library"], ["settings", "Settings"]] as const).map(([k, t]) => <button key={k} type="button" onClick={() => to(k)} className="flex h-9 items-center gap-2 rounded-lg px-3 text-dim transition hover:bg-raised hover:text-ink"><Icon name={k} /> {t}</button>)}
          <span className="flex-1 pr-2 text-right text-[13px] text-dim">{s.hotkeyOverlay && `${keys(s.hotkeyOverlay)} closes`}</span>
        </footer>
        {note && <div key={note.id} role={note.bad ? "alert" : "status"} className={`rise absolute inset-x-5 bottom-20 z-10 rounded-xl px-4 py-3 text-[14px] shadow-xl ${note.bad ? "bg-rec text-[#2b0507]" : "bg-ink font-medium text-deep"}`}>{note.text}</div>}
      </aside>
      {shown && !leaving && (
        // The player has the free side of the screen. The menu stays in use next to it.
        <div className="pointer-events-none absolute inset-y-0 left-[392px] right-0 grid place-items-center">
          <section aria-label="Player" className="rise pointer-events-auto overflow-hidden rounded-2xl bg-panel shadow-[0_16px_60px_rgb(0_0_0/0.6)]">
            <Viewer open={shown} setOpen={setShown} items={items} fail={fail} reload={reload} width="calc(100vw - 392px - 64px)" least={560} other={210} />
          </section>
        </div>
      )}
    </div>
  );
}
document.documentElement.style.background = document.body.style.background = real ? "transparent" : "linear-gradient(120deg,#2b5d6e,#7a4a3a)";
createRoot(document.getElementById("root")!).render(<StrictMode><Overlay /></StrictMode>);
