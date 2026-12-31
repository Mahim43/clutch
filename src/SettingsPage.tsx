import { useEffect, useState, type ReactNode } from "react";
import { bytes, call, clock, useDevices, type Monitor, type Settings, type Status } from "./api";
import { UpdateRow } from "./Updates";
import { Button, Select, Slider, Switch } from "./ui";

export const Row = ({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) => (
  <div className="flex min-h-14 items-center justify-between gap-6 border-t border-line py-3 first:border-0">
    <div className="min-w-0"><div>{name}</div>{hint && <div className="mt-0.5 max-w-md text-[13px] text-dim">{hint}</div>}</div>
    <div className="shrink-0">{children}</div>
  </div>
);
const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="rise"><h2 className="mb-2 text-base font-semibold">{title}</h2><div className="rounded-xl bg-panel px-5">{children}</div></section>
);

/** Turn a key press into the name that the hotkey system expects. */
export function keyName(e: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  if (/^(Control|Alt|Shift|Meta)/.test(e.code)) return null;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean);
  const key = e.code.replace(/^Key|^Digit/, "");
  // A bare letter would swallow normal typing everywhere.
  const alone = /^(F\d+|PrintScreen|Pause|ScrollLock|Insert|Home|End|PageUp|PageDown|Numpad.+)$/.test(key);
  if (!mods.filter((m) => m !== "Shift").length && !alone) return null;
  return [...mods, key].join("+");
}

function Hotkey({ value, set, label, taken, failed }: { value: string; set: (v: string) => void; label: string; taken: string[]; failed: boolean }) {
  const [listening, setListening] = useState(false), [note, setNote] = useState("");
  useEffect(() => {
    if (!listening) return;
    call("pause_hotkeys", { paused: true });
    const down = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.code === "Escape") return setListening(false);
      const k = keyName(e);
      if (!k) return void (/^(Control|Alt|Shift|Meta)/.test(e.code) || setNote("Add Ctrl or Alt"));
      if (taken.includes(k)) return setNote("Already used here");
      setNote(""); setListening(false); set(k);
    };
    window.addEventListener("keydown", down, true);
    return () => { window.removeEventListener("keydown", down, true); call("pause_hotkeys", { paused: false }); };
  }, [listening]);
  return (
    <div className="flex items-center gap-2">
      {(note || failed) && <span className="text-[13px] text-rec">{note || "Another app uses this"}</span>}
      <Button aria-label={`${label}: ${value || "not set"}`} onClick={() => { setNote(""); setListening(!listening); }} onBlur={() => setListening(false)} className={`min-w-36 ${listening ? "ring-2 ring-replay" : ""}`}>{listening ? "Press keys" : value || "Not set"}</Button>
      {value && <Button tone="ghost" onClick={() => set("")}>Clear</Button>}
    </div>
  );
}

/** Plays the microphone back, just like it will sound in a recording. */
function MicTest({ st, systemOn, fail }: { st: Status; systemOn: boolean; fail: (e: unknown) => void }) {
  const [wish, setWish] = useState<boolean | null>(null), on = wish ?? st.micTest;
  const turn = (v: boolean) => { setWish(v); call("mic_test", { on: v }).catch((e) => { setWish(null); fail(e); }); };
  // The app also ends the test by itself, when the window is closed.
  useEffect(() => { if (wish === st.micTest) setWish(null); }, [wish, st.micTest]);
  useEffect(() => () => void call("mic_test", { on: false }), []);
  const level = on ? Math.sqrt(Math.min(st.micLevel, 1)) : 0;
  return (
    <Row name="Test microphone" hint={!on ? "Talk and hear yourself the way a recording will sound. Use headphones to avoid an echo." : st.capturing && systemOn ? "You can hear yourself now. This also ends up in what is being recorded." : "You can hear yourself now. Change the volume above until it sounds right."}>
      <div className="flex items-center gap-3">
        <div role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)} className="h-2 w-40 overflow-hidden rounded-full bg-line">
          <div className={`h-full origin-left rounded-full transition-transform duration-100 ${level > 0.95 ? "bg-rec" : "bg-good"}`} style={{ transform: `scaleX(${level})` }} />
        </div>
        <Button className="w-32" aria-pressed={on} tone={on ? "replay" : "plain"} onClick={() => turn(!on)}>{on ? "Stop test" : "Start test"}</Button>
      </div>
    </Row>
  );
}

export function SettingsPage({ s, st, update, fail }: { s: Settings; st: Status; update: (p: Partial<Settings>) => void; fail: (e: unknown) => void }) {
  const [mons, setMons] = useState<Monitor[]>([]);
  const mics = useDevices("mics"), speakers = useDevices("speakers");
  const [copied, setCopied] = useState(false);
  useEffect(() => { call<Monitor[]>("monitors").then(setMons, fail); }, []);
  const mon = mons.find((m) => m.id === s.monitor) ?? mons[0];
  const heights = [2160, 1440, 1080, 720, 480].filter((h) => !mon || h < mon.height);
  const perHour = (s.bitrateMbps * 1e6 / 8) * 3600, buffer = (s.bitrateMbps * 1e6 / 8) * s.replaySecs;
  const enc: [string, string][] = [["auto", "Automatic"], ["nvenc", "NVIDIA (NVENC)"], ["amf", "AMD (AMF)"], ["qsv", "Intel (Quick Sync)"], ["x264", "CPU (x264)"]];
  const folder = (key: "outputDir" | "bufferDir") => call<string | null>("pick_folder", { from: s[key] }).then((p) => p && update({ [key]: p }), fail);
  const keys = [s.hotkeyClip, s.hotkeyRecord, s.hotkeyReplay];

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-7 p-7">
      <h1 className="text-xl font-semibold">Settings</h1>
      {st.pendingSettings && <p className="-mt-3 text-replay">Video changes start after this recording.</p>}

      <Group title="Instant replay">
        <Row name="Keep replay running" hint="Holds the last moments all the time so you can clip them afterwards."><Switch label="Keep replay running" on={s.replayOn} set={(v) => update({ replayOn: v })} /></Row>
        <Row name="Clip length" hint={`A new clip starts where the last one ended, so nothing is saved twice. Uses about ${bytes(buffer)} of disk.`}><Slider label="Clip length" min={15} max={900} step={15} value={s.replaySecs} set={(v) => update({ replaySecs: v })} show={clock} /></Row>
      </Group>

      <Group title="Hotkeys">
        {([["Save a clip", "hotkeyClip", "clip"], ["Start or stop recording", "hotkeyRecord", "record"], ["Turn replay on or off", "hotkeyReplay", "replay"]] as const).map(([n, k, id]) => (
          <Row key={k} name={n}><Hotkey label={n} value={s[k]} set={(v) => update({ [k]: v })} taken={keys.filter((x) => x && x !== s[k])} failed={st.hotkeyErrors.includes(id)} /></Row>
        ))}
      </Group>

      <Group title="Video">
        <Row name="Screen"><Select label="Screen" value={mons.some((m) => m.id === s.monitor) ? s.monitor : ""} set={(v) => update({ monitor: v })} options={[["", "Main screen"], ...mons.map((m, i): [string, string] => [m.id, `Screen ${i + 1}: ${m.width} × ${m.height}, ${m.hz} Hz`])]} /></Row>
        <Row name="Resolution"><Select label="Resolution" value={heights.includes(s.height) ? s.height : 0} set={(v) => update({ height: +v })} options={[[0, mon ? `Same as screen (${mon.height}p)` : "Same as screen"], ...heights.map((h): [number, string] => [h, `${h}p`])]} /></Row>
        <Row name="Frame rate"><Select label="Frame rate" value={s.fps} set={(v) => update({ fps: +v })} options={[30, 60].map((f) => [f, `${f} fps`])} /></Row>
        <Row name="Bitrate" hint={`A recording takes about ${bytes(perHour)} per hour.`}><Slider label="Bitrate" min={5} max={150} step={5} value={s.bitrateMbps} set={(v) => update({ bitrateMbps: v })} show={(v) => `${v} Mbps`} /></Row>
        <Row name="Format" hint="H.264 plays everywhere. HEVC looks better at the same size but needs a newer player."><Select label="Format" value={s.codec} set={(v) => update({ codec: v })} options={[["h264", "H.264"], ["hevc", "HEVC (H.265)"]]} /></Row>
        <Row name="Encoder" hint="If clips ever come out broken, switch to CPU. It avoids the graphics driver but costs game performance.">
          <Select label="Encoder" value={s.encoder} set={(v) => update({ encoder: v })} options={enc.filter(([k]) => k === "auto" || k === s.encoder || !st.probed || st.encoders.includes(k))} />
        </Row>
        <Row name="Show the mouse pointer"><Switch label="Show the mouse pointer" on={s.cursor} set={(v) => update({ cursor: v })} /></Row>
      </Group>

      <Group title="Audio">
        <Row name="PC sound"><Switch label="PC sound" on={s.systemOn} set={(v) => update({ systemOn: v })} /></Row>
        {s.systemOn && <>
          <Row name="PC sound to record"><Select label="PC sound to record" value={s.systemDevice} set={(v) => update({ systemDevice: v })} options={speakers(s.systemDevice)} /></Row>
          <Row name="PC sound volume"><Slider label="PC sound volume" mark={100} min={0} max={200} step={5} value={s.systemVolume} set={(v) => update({ systemVolume: v })} show={(v) => `${v}%`} /></Row>
        </>}
        <Row name="Microphone"><Switch label="Microphone" on={s.micOn} set={(v) => update({ micOn: v })} /></Row>
        {s.micOn && <>
          <Row name="Microphone to use"><Select label="Microphone to use" value={s.micDevice} set={(v) => update({ micDevice: v })} options={mics(s.micDevice)} /></Row>
          <Row name="Microphone volume"><Slider label="Microphone volume" mark={100} min={0} max={200} step={5} value={s.micVolume} set={(v) => update({ micVolume: v })} show={(v) => `${v}%`} /></Row>
          <MicTest st={st} systemOn={s.systemOn} fail={fail} />
        </>}
        <Row name="Separate tracks for editing" hint="Adds PC sound and microphone as their own tracks next to the normal mix."><Switch label="Separate tracks for editing" on={s.separateTracks} set={(v) => update({ separateTracks: v })} /></Row>
        <Row name="Audio quality"><Select label="Audio quality" value={s.audioKbps} set={(v) => update({ audioKbps: +v })} options={[128, 192, 256, 320].map((k) => [k, `${k} kbps`])} /></Row>
      </Group>

      <Group title="Files">
        <Row name="Save to" hint={<span className="break-all">{s.outputDir}</span>}><Button onClick={() => folder("outputDir")}>Change</Button></Row>
        <Row name="Replay buffer" hint={<><span className="break-all">{s.bufferDir}</span><br />Written to constantly while replay is on. A fast drive with free space is best.</>}><Button disabled={st.recordingSince !== null} onClick={() => folder("bufferDir")}>Change</Button></Row>
        <Row name="Limit space for clips" hint="Above the limit the oldest clips are deleted for good. Favorites and recordings are kept."><Select label="Limit space for clips" value={s.clipsLimitGb} set={(v) => update({ clipsLimitGb: +v })} options={[[0, "No limit"], ...[10, 25, 50, 100, 250, 500].map((g): [number, string] => [g, `${g} GB`])]} /></Row>
      </Group>

      <Group title="App">
        <UpdateRow fail={fail} />
        <Row name="Report a problem" hint="Copies technical details about the capture, without file names or folders, so you can paste them in a message.">
          <Button onClick={() => call<string>("report").then((t) => navigator.clipboard.writeText(t)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, fail)}>{copied ? "Copied" : "Copy report"}</Button>
        </Row>
        <Row name="Show a note when something is saved" hint="Appears in the corner of the screen and is left out of the recording."><Switch label="Show a note when something is saved" on={s.notify} set={(v) => update({ notify: v })} /></Row>
        <Row name="Start with Windows"><Switch label="Start with Windows" on={s.startWithWindows} set={(v) => update({ startWithWindows: v })} /></Row>
        <Row name="Keep running when the window is closed" hint="Clutch stays next to the clock so replay and hotkeys keep working."><Switch label="Keep running when the window is closed" on={s.closeToTray} set={(v) => update({ closeToTray: v })} /></Row>
      </Group>
    </div>
  );
}
