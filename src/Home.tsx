import { useEffect, useState, type ReactNode } from "react";
import { clock, useMics, type Item, type Settings, type Status } from "./api";
import { Card } from "./Library";
import { lengths } from "./state";
import { Button, Keys, loudness, Meter, Select, Switch } from "./ui";

// Four strips of one size, side by side like on a mixer.
const STRIP = "flex h-32 min-w-0 flex-col justify-between p-4 text-left";
const None = () => <span className="text-[13px] text-mute">No hotkey</span>;

const Strip = ({ name, on, set, children }: { name: string; on: boolean; set: (v: boolean) => void; children: ReactNode }) => (
  <section aria-label={name} className={STRIP}>
    <div className="flex h-5 items-center justify-between gap-2"><h2 className="truncate font-medium">{name}</h2><Switch on={on} set={set} label={name} /></div>
    {children}
  </section>
);

export function Home({ st, s, items, update, record, open, go }: {
  st: Status; s: Settings; items: Item[]; update: (p: Partial<Settings>) => void; record: () => void;
  open: (i: Item) => void; go: (p: "library") => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  const mics = useMics("Default microphone");
  const rec = st.recordingSince !== null;

  return (
    <div className="mx-auto max-w-[1440px] p-6">
      <div className="grid grid-cols-4 divide-x divide-line overflow-hidden rounded-xl border border-line bg-panel">
        <Strip name="Instant replay" on={s.replayOn} set={(v) => update({ replayOn: v })}>
          <Select compact className="w-full" label="Clip length" value={s.replaySecs} set={(v) => update({ replaySecs: +v })} options={lengths(s.replaySecs)} />
          <span className="flex h-5 items-center justify-between text-[13px] text-dim">Save clip {s.hotkeyClip ? <Keys of={s.hotkeyClip} /> : <None />}</span>
        </Strip>
        <button type="button" onClick={record} className={`${STRIP} transition-colors ${rec ? "bg-rec text-white hover:bg-[#c2333a]" : "hover:bg-raised"}`}>
          <span className="flex h-5 w-full items-center justify-between gap-2 font-medium">
            <span className="truncate">{rec ? "Stop recording" : "Start recording"}</span>
            <span className={`m-1 h-3 w-3 shrink-0 ${rec ? "rounded-[2px] bg-white" : "rounded-full bg-rec"}`} />
          </span>
          <span className={`num text-[28px] leading-8 ${rec ? "" : "text-mute"}`}>{clock(rec ? (now - st.recordingSince!) / 1000 : 0)}</span>
          <span className={`flex h-5 w-full items-center justify-between text-[13px] ${rec ? "" : "text-dim"}`}>Start or stop {s.hotkeyRecord ? <Keys of={s.hotkeyRecord} /> : <None />}</span>
        </button>
        <Strip name="PC sound" on={s.systemOn} set={(v) => update({ systemOn: v })}>
          <span className="truncate text-dim">{s.systemOn ? "Everything you hear" : "Not recorded"}</span>
          <div className="py-1.5"><Meter level={s.systemOn ? loudness(st.systemLevel) : 0} /></div>
        </Strip>
        <Strip name="Microphone" on={s.micOn} set={(v) => update({ micOn: v })}>
          <Select compact className="w-full" label="Microphone device" value={s.micDevice} set={(v) => update({ micDevice: v })} options={mics(s.micDevice)} />
          <div className="py-1.5"><Meter level={s.micOn ? loudness(st.micLevel) : 0} /></div>
        </Strip>
      </div>
      {st.capturing && st.slowFps !== null && (
        <p role="status" className="num mt-3 text-replay">
          Only {Math.round(st.slowFps)} of {st.fps} fps are reaching the file. {st.method === "gdi" ? "Fast screen capture did not start on this PC." : "The PC may be too busy to keep up."} "Copy report" in Settings, under App, helps find out why.
        </p>
      )}

      <section className="rise mt-8">
        <div className="mb-3 flex h-8 items-center justify-between">
          <h1 className="text-[20px] font-medium">Latest</h1>
          {items.length > 0 && <Button tone="ghost" onClick={() => go("library")}>All {items.length} files</Button>}
        </div>
        {items.length ? (
          // The newest one large, the four before it beside it.
          <div className="grid grid-cols-4 gap-x-4 gap-y-4">
            {items.slice(0, 5).map((i, n) => <Card key={i.path} item={i} open={() => open(i)} className={n ? "" : "col-span-2 row-span-2"} />)}
          </div>
        ) : (
          <p className="max-w-md leading-6 text-dim">
            Nothing saved yet. {!s.replayOn && "Turn on Instant replay, then play. "}
            {s.hotkeyClip && <>Press <Keys of={s.hotkeyClip} className="mx-1 text-ink" /> right after something good happens and the last {lengths(s.replaySecs).find(([v]) => v === s.replaySecs)![1]} are kept.</>}
          </p>
        )}
      </section>
    </div>
  );
}
