import { useEffect, useState } from "react";
import { clock, useDevices, type Item, type Settings, type Status } from "./api";
import { Card } from "./Library";
import { Button, Icon, Select, Switch } from "./ui";

const PRESETS = [30, 60, 120, 300, 600, 900];

// All four cards share one size and one layout.
const CARD = "flex h-[72px] items-center gap-3 rounded-xl px-4 text-left max-[959px]:gap-2 max-[959px]:px-3";
const ICON = "grid w-8 shrink-0 place-items-center max-[959px]:hidden";
const PICK = "w-36 max-[1099px]:w-28 max-[959px]:w-24";

function Source({ icon, name, on, set, level, device, pick, options }: {
  icon: "speaker" | "mic"; name: string; on: boolean; set: (v: boolean) => void; level: number;
  device: string; pick: (v: string) => void; options: [string, string][];
}) {
  return (
    <section aria-label={name} className={`${CARD} bg-panel`}>
      <span className={`${ICON} ${on ? "text-ink" : "text-dim"}`}><Icon name={icon} size={24} /></span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate font-semibold">{name}</h2>
        <div className="mb-1 mt-2 h-1.5 overflow-hidden rounded-full bg-line">
          <div className="h-full origin-left rounded-full bg-good transition-transform duration-200" style={{ transform: `scaleX(${on ? Math.sqrt(Math.min(level, 1)) : 0})` }} />
        </div>
      </div>
      <Select compact className={PICK} label={`${name} device`} value={device} set={pick} options={options} />
      <Switch on={on} set={set} label={name} />
    </section>
  );
}

export function Home({ st, s, items, update, record, open, go }: {
  st: Status; s: Settings; items: Item[]; update: (p: Partial<Settings>) => void; record: () => void;
  open: (i: Item) => void; go: (p: "library") => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  const mics = useDevices("mics", "Default"), speakers = useDevices("speakers", "Default");
  const rec = st.recordingSince !== null;
  const names: Record<string, string> = { nvenc: "NVIDIA encoder", amf: "AMD encoder", qsv: "Intel encoder", x264: "CPU encoder" };
  const presets = PRESETS.includes(s.replaySecs) ? PRESETS : [...PRESETS, s.replaySecs].sort((a, b) => a - b);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-7">
      <div className="rise grid grid-cols-2 gap-3">
        <section aria-label="Instant replay" className={`${CARD} bg-panel`}>
          <span className={`${ICON} ${s.replayOn ? "text-replay" : "text-dim"}`}><Icon name="replay" size={24} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold">Instant replay</h2>
            <p className="truncate text-dim">{s.hotkeyClip || "No hotkey"}</p>
          </div>
          <Select compact className={PICK} label="Clip length" value={s.replaySecs} set={(v) => update({ replaySecs: +v })} options={presets.map((p) => [p, p < 60 ? `${p} sec` : p % 60 ? clock(p) : `${p / 60} min`])} />
          <Switch on={s.replayOn} set={(v) => update({ replayOn: v })} label="Instant replay" />
        </section>
        <button type="button" onClick={record} className={`${CARD} transition active:scale-[0.98] ${rec ? "bg-rec text-[#2b0507]" : "bg-panel hover:bg-raised"}`}>
          <span className="grid w-8 shrink-0 place-items-center">
            <span className={`grid h-7 w-7 place-items-center rounded-full border-2 ${rec ? "border-[#2b0507]" : "border-rec"}`}>
              <span className={`bg-current transition-all duration-200 ${rec ? "h-2.5 w-2.5 rounded-[3px]" : "h-3.5 w-3.5 rounded-full text-rec"}`} />
            </span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="num block truncate font-semibold">{rec ? `Stop recording ${clock((now - st.recordingSince!) / 1000)}` : "Start recording"}</span>
            <span className={`block truncate ${rec ? "opacity-75" : "text-dim"}`}>{s.hotkeyRecord || "No hotkey"}</span>
          </span>
        </button>
        <Source icon="speaker" name="PC sound" on={s.systemOn} set={(v) => update({ systemOn: v })} level={st.systemLevel} device={s.systemDevice} pick={(v) => update({ systemDevice: v })} options={speakers(s.systemDevice)} />
        <Source icon="mic" name="Microphone" on={s.micOn} set={(v) => update({ micOn: v })} level={st.micLevel} device={s.micDevice} pick={(v) => update({ micDevice: v })} options={mics(s.micDevice)} />
      </div>

      {st.capturing && (
        <p className="-mt-1 px-1 text-dim num">
          {st.width} × {st.height} at {st.fps} fps, {s.bitrateMbps} Mbps, {names[st.encoder] ?? st.encoder}
        </p>
      )}
      {st.capturing && st.slowFps !== null && (
        <p role="status" className="-mt-3 px-1 text-replay num">
          Only {Math.round(st.slowFps)} of {st.fps} fps are reaching the file. {st.method === "gdi" ? "Fast screen capture did not start on this PC." : "The PC may be too busy to keep up."} Settings has a "Copy report" button that helps find out why.
        </p>
      )}

      <section className="rise" style={{ animationDelay: "100ms" }}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">Latest</h2>
          {items.length > 0 && <Button tone="ghost" onClick={() => go("library")}>Open library</Button>}
        </div>
        {items.length ? (
          <div className="grid grid-cols-3 gap-4">{items.slice(0, 3).map((i) => <Card key={i.path} item={i} open={() => open(i)} />)}</div>
        ) : (
          <p className="rounded-xl border border-dashed border-line px-6 py-8 text-center text-dim">Your clips and recordings show up here. {s.hotkeyClip ? `Press ${s.hotkeyClip} in a game to save the first one.` : ""}</p>
        )}
      </section>
    </div>
  );
}
