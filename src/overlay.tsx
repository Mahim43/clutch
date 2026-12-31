import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { call, clock, on, real, useMics, type Item } from "./api";
import { Card } from "./Library";
import { Viewer } from "./Preview";
import { lengths, useClutch, type Open } from "./state";
import { CloseButton, Keys, loudness, Meter, Select, Slider, Switch } from "./ui";
import logo from "./logo.png";
import "./style.css";

/** For the problem report: whether the menu is really being drawn. */
function count() {
  let frames = 0, raf = 0;
  const tick = () => { frames++; raf = requestAnimationFrame(tick); };
  raf = requestAnimationFrame(tick);
  setTimeout(() => { cancelAnimationFrame(raf); call("overlay_drawn", { frames, seen: !document.hidden }).catch(() => {}); }, 1000);
}

/** The side menu that slides in over a game. */
function Overlay() {
  const [open, setOpen] = useState(!real), [leaving, setLeaving] = useState(false);
  useEffect(() => on<boolean>("overlay", (v) => { setLeaving(!v); if (v) { setOpen(true); count(); } }), []);
  // The game keeps the keyboard then, so nothing can be typed here.
  useEffect(() => on<boolean>("overlay-passive", (v) => void document.body.classList.toggle("passive", v)), []);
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
    // Over a full screen game the keyboard stays with the game, and only Escape comes here.
    const off = on("overlay-escape", () => {
      const d = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].pop();
      if (d) d.close();
      else if (document.fullscreenElement) void document.exitFullscreen();
      else (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    });
    return () => { window.removeEventListener("keydown", esc); off(); };
  }, []);
  if (!s || !st) return null;
  const rec = st.recordingSince !== null;
  const to = (page: string) => call("open_main", { page }).catch(fail);
  const show = (i: Item) => setShown({ path: i.path, list: items.map((x) => x.path) });
  const big = "flex h-24 flex-col items-start justify-between rounded-lg p-4 text-left transition-[background-color,transform] active:scale-[0.98]";
  const problem = st.problem ?? st.audioProblem;

  return (
    <div className="h-screen">
      <div aria-hidden="true" onClick={() => back.current()} className={`shade absolute inset-0 bg-black/45 ${leaving ? "opacity-0 transition-opacity duration-150" : ""}`} />
      <aside aria-label="Clutch side menu" className={`slide absolute inset-y-0 left-0 flex w-[392px] flex-col border-r border-line bg-page ${leaving ? "-translate-x-full transition-transform duration-150 ease-in" : ""}`}>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line pl-5 pr-3 text-[16px] font-medium">
          <img src={logo} alt="" className="h-6 w-6" /><span className="flex-1">Clutch</span>
          <CloseButton onClick={close} label="Close side menu" />
        </header>
        <div className="film flex-1 overflow-y-auto pb-5">
          {problem && <p role="alert" className="border-b border-line bg-panel px-5 py-3 text-[13px] text-alarm">{problem}</p>}
          <div className="grid grid-cols-2 gap-2 px-5 pb-4 pt-5">
            <button type="button" disabled={!s.replayOn} onClick={() => call("save_clip").catch(fail)} className={`${big} ${s.replayOn ? "bg-replay text-deep hover:bg-[#ffb52e]" : "bg-raised text-mute"}`}>
              <span className="font-medium">Save clip</span>
              <span className="flex h-5 items-center text-[13px]">{!s.replayOn ? "Replay is off" : s.hotkeyClip ? <Keys of={s.hotkeyClip} /> : `Last ${lengths(s.replaySecs).find(([v]) => v === s.replaySecs)![1]}`}</span>
            </button>
            <button type="button" onClick={() => call("toggle_recording").catch(fail)} className={`${big} ${rec ? "bg-rec text-white hover:bg-[#c2333a]" : "bg-raised hover:bg-over"}`}>
              <span className="flex w-full items-center justify-between font-medium"><span className="num">{rec ? `Stop ${clock((now - st.recordingSince!) / 1000)}` : "Record"}</span><span className={`m-1 h-3 w-3 ${rec ? "rounded-[2px] bg-white" : "rounded-full bg-rec"}`} /></span>
              <span className={`flex h-5 items-center text-[13px] ${rec ? "" : "text-dim"}`}>{s.hotkeyRecord ? <Keys of={s.hotkeyRecord} /> : "No hotkey"}</span>
            </button>
          </div>

          <section aria-label="Instant replay" className="mx-5 flex h-14 items-center gap-3 border-t border-line">
            <h2 className="min-w-0 flex-1 truncate font-medium">Instant replay</h2>
            <Select compact className="w-24" label="Clip length" value={s.replaySecs} set={(v) => update({ replaySecs: +v })} options={lengths(s.replaySecs)} />
            <Switch on={s.replayOn} set={(v) => update({ replayOn: v })} label="Instant replay" />
          </section>
          {([["PC sound", "systemOn", "systemVolume", st.systemLevel], ["Microphone", "micOn", "micVolume", st.micLevel]] as const).map(([name, sw, vol, level]) => (
            <section key={name} aria-label={name} className="mx-5 border-t border-line py-4">
              <div className="flex h-5 items-center gap-3"><h2 className="flex-1 font-medium">{name}</h2><Switch on={s[sw]} set={(v) => update({ [sw]: v })} label={name} /></div>
              {s[sw] && <div className="mt-3 flex flex-col gap-2">
                <Meter level={loudness(level)} />
                <Slider wide label={`${name} volume`} mark={100} min={0} max={200} step={5} value={s[vol]} set={(v) => update({ [vol]: v })} show={(v) => `${v}%`} />
                {name === "Microphone" && <Select className="mt-1 w-full !max-w-none" label="Microphone device" value={s.micDevice} set={(v) => update({ micDevice: v })} options={mics(s.micDevice)} />}
              </div>}
            </section>
          ))}

          <section aria-label="Latest" className="mx-5 border-t border-line pt-4">
            <h2 className="mb-3 font-medium">Latest</h2>
            {items.length ? (
              <div className="grid grid-cols-2 gap-x-3 gap-y-4">{items.slice(0, 40).map((i) => <Card key={i.path} item={i} open={() => show(i)} current={shown?.path === i.path} />)}</div>
            ) : <p className="text-dim">Nothing saved yet</p>}
          </section>
        </div>
        <footer className="flex items-center gap-1 border-t border-line p-3">
          {([["library", "Library"], ["settings", "Settings"]] as const).map(([k, t]) => <button key={k} type="button" onClick={() => to(k)} className="h-8 rounded-md px-3 text-dim transition-colors hover:bg-raised hover:text-ink">{t}</button>)}
          {s.hotkeyOverlay && <span className="flex flex-1 items-center justify-end gap-2 pr-2 text-[13px] text-mute">Close <Keys of={s.hotkeyOverlay} /></span>}
        </footer>
        {note && <div key={note.id} role={note.bad ? "alert" : "status"} className={`rise absolute inset-x-5 bottom-20 z-10 rounded-lg border border-line bg-raised px-4 py-3 shadow-[0_8px_24px_rgb(0_0_0/0.4)] ${note.bad ? "text-alarm" : ""}`}>{note.text}</div>}
      </aside>
      {shown && !leaving && (
        // The player has the free side of the screen. The menu stays in use next to it.
        <div className="pointer-events-none absolute inset-y-0 left-[392px] right-0 grid place-items-center">
          <section aria-label="Player" className="rise pointer-events-auto overflow-hidden rounded-xl border border-line bg-panel shadow-[0_8px_32px_rgb(0_0_0/0.4)]">
            <Viewer open={shown} setOpen={setShown} items={items} fail={fail} reload={reload} width="calc(100vw - 392px - 64px)" least={560} other={210} />
          </section>
        </div>
      )}
    </div>
  );
}
document.documentElement.style.background = document.body.style.background = real ? "transparent" : "linear-gradient(120deg,#2b5d6e,#7a4a3a)";
createRoot(document.getElementById("root")!).render(<StrictMode><Overlay /></StrictMode>);
