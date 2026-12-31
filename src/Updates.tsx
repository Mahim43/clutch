import { useEffect, useState } from "react";
import { bytes, call, on, type Update } from "./api";
import { Button, Dialog } from "./ui";
import { Row } from "./SettingsPage";

/** The bit of Markdown that release notes use: bold headings and lists. */
const Notes = ({ text }: { text: string }) => (
  <div className="max-h-64 overflow-y-auto pr-2">
    {text.split("\n").map((l) => l.trim()).filter(Boolean).map((l, i) => {
      const t = l.replace(/^[-*] /, "").replace(/\*\*|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
      return /^[-*] /.test(l) ? <p key={i} className="mt-1 pl-4 text-dim -indent-3">• {t}</p> : <p key={i} className="mt-3 font-medium first:mt-0">{t}</p>;
    })}
  </div>
);

/** Opens by itself when an update is found, and from Settings. */
export function UpdateDialog({ recording }: { recording: boolean }) {
  const [u, setU] = useState<Update | null>(null), [open, setOpen] = useState(false);
  const [pct, setPct] = useState<number | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const show = (v: Update | null) => { if (v) { setU(v); setOpen(true); } };
    call<Update | null>("update_found").then(show, () => {});
    const offs = [on<Update>("update", show), on<number>("update-progress", setPct)];
    const ask = (e: Event) => show((e as CustomEvent<Update>).detail);
    window.addEventListener("show-update", ask);
    return () => { offs.forEach((f) => f()); window.removeEventListener("show-update", ask); };
  }, []);
  if (!u || !open) return null;
  const busy = pct !== null;
  const start = () => { setError(""); setPct(0); call("update_install").catch((e) => { setPct(null); setError(String(e)); }); };
  return (
    <Dialog title={`Update to Clutch ${u.version}`} locked={busy} close={() => !busy && setOpen(false)}>
      <div className="w-[26rem] p-6">
        <h2 className="text-lg font-semibold">Clutch {u.version} is ready</h2>
        <div className="mt-4"><Notes text={u.notes} /></div>
        {busy ? (
          <div className="mt-6" role="status">
            <div className="h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full origin-left bg-replay transition-transform duration-200" style={{ transform: `scaleX(${pct / 100})` }} /></div>
            <p className="num mt-2 text-dim">{pct < 100 ? `Downloading ${pct}% of ${bytes(u.size)}` : "Installing. Clutch will open again by itself."}</p>
          </div>
        ) : (
          <>
            {error && <p role="alert" className="mt-4 text-rec">{error}</p>}
            {recording && <p className="mt-4 text-replay">Updating stops your recording and saves it first.</p>}
            <div className="mt-6 flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>Later</Button>
              <Button tone="replay" data-first onClick={start}>Update now</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

export function UpdateRow({ fail }: { fail: (e: unknown) => void }) {
  const [v, setV] = useState(""), [state, setState] = useState<"" | "busy" | "none">("");
  useEffect(() => void call<string>("version").then(setV, fail), []);
  const check = () => {
    setState("busy");
    call<Update | null>("update_check").then((u) => {
      setState(u ? "" : "none");
      if (u) window.dispatchEvent(new CustomEvent("show-update", { detail: u }));
    }, (e) => { setState(""); fail(e); });
  };
  return (
    <Row name="Updates" hint={`You have version ${v}. Clutch looks for updates when it starts.`}>
      <Button onClick={check} disabled={state === "busy"}>{state === "busy" ? "Checking" : state === "none" ? "Up to date" : "Check now"}</Button>
    </Row>
  );
}
