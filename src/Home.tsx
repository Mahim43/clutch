import { useEffect, useState } from "react";
import { clock, type Item, type Settings, type Status } from "./api";
import { Card } from "./Library";
import { Button, Icon, Switch } from "./ui";

const PRESETS = [30, 60, 120, 300, 600, 900];

function Source({ icon, name, on, set, level, note }: { icon: "speaker" | "mic"; name: string; on: boolean; set: (v: boolean) => void; level: number; note: string }) {
  return (
    <div className="flex flex-1 items-center gap-3 rounded-xl bg-panel px-4 py-3">
      <span className={on ? "text-ink" : "text-dim"}><Icon name={icon} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex justify-between"><span className="font-medium">{name}</span><span className="text-dim num">{on ? note : "Off"}</span></div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
          <div className="h-full origin-left rounded-full bg-good transition-transform duration-200" style={{ transform: `scaleX(${on ? Math.sqrt(level) : 0})` }} />
        </div>
      </div>
      <Switch on={on} set={set} label={name} />
    </div>
  );
}

export function Home({ st, s, items, update, record, open, go }: {
  st: Status; s: Settings; items: Item[]; update: (p: Partial<Settings>) => void; record: () => void;
  open: (i: Item) => void; go: (p: "library") => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  const rec = st.recordingSince !== null;
  const names: Record<string, string> = { nvenc: "NVIDIA encoder", amf: "AMD encoder", qsv: "Intel encoder", x264: "CPU encoder" };
  const presets = PRESETS.includes(s.replaySecs) ? PRESETS : [...PRESETS, s.replaySecs].sort((a, b) => a - b);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-7">
      <div className="rise grid grid-cols-2 gap-3">
        <section aria-label="Instant replay" className="flex items-center gap-3 rounded-xl bg-panel py-3 pl-5 pr-4 max-[959px]:gap-2 max-[959px]:pl-4">
          <span className={`hidden min-[960px]:block ${s.replayOn ? "text-replay" : "text-dim"}`}><Icon name="replay" size={28} /></span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-semibold">Instant replay</h1>
            <p className="text-dim">{s.hotkeyClip || "No hotkey"}</p>
          </div>
          <select aria-label="Clip length" value={s.replaySecs} onChange={(e) => update({ replaySecs: +e.target.value })} className="num h-9 rounded-lg bg-raised px-1.5 transition-colors hover:bg-line">
            {presets.map((p) => <option key={p} value={p}>{p < 60 ? `${p} sec` : p % 60 ? clock(p) : `${p / 60} min`}</option>)}
          </select>
          <Switch on={s.replayOn} set={(v) => update({ replayOn: v })} label="Instant replay" />
        </section>
        <button type="button" onClick={record} className={`flex items-center gap-4 rounded-xl px-5 py-3 text-left transition active:scale-[0.98] ${rec ? "bg-rec text-[#2b0507]" : "bg-panel hover:bg-raised"}`}>
          <span className={`grid h-8 w-8 place-items-center rounded-full border-2 ${rec ? "border-[#2b0507]" : "border-rec"}`}>
            <span className={`bg-current transition-all duration-200 ${rec ? "h-3 w-3 rounded-[3px]" : "h-4 w-4 rounded-full text-rec"}`} />
          </span>
          <span>
            <span className="block font-semibold num">{rec ? `Stop recording ${clock((now - st.recordingSince!) / 1000)}` : "Start recording"}</span>
            <span className={rec ? "opacity-75" : "text-dim"}>{s.hotkeyRecord || "No hotkey"}</span>
          </span>
        </button>
        <Source icon="speaker" name="PC sound" on={s.systemOn} set={(v) => update({ systemOn: v })} level={st.systemLevel} note={`${s.systemVolume}%`} />
        <Source icon="mic" name="Microphone" on={s.micOn} set={(v) => update({ micOn: v })} level={st.micLevel} note={`${s.micVolume}%`} />
      </div>

      {st.capturing && (
        <p className="-mt-1 px-1 text-dim num">
          {st.width} × {st.height} at {st.fps} fps, {s.bitrateMbps} Mbps, {names[st.encoder] ?? st.encoder}
        </p>
      )}
      {st.capturing && st.realFps !== null && st.realFps < st.fps * 0.85 && (
        <p role="status" className="-mt-3 px-1 text-replay num">
          Only {Math.round(st.realFps)} of {st.fps} fps are reaching the file. {st.method === "gdi" ? "Fast screen capture did not start on this PC." : "The PC may be too busy to keep up."} Settings has a "Copy report" button that helps find out why.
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
