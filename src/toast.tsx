import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { on } from "./api";
import logo from "./logo.png";
import "./style.css";

const tones: Record<string, string> = { good: "bg-replay", record: "bg-rec", error: "bg-rec", info: "bg-dim" };

function Toast() {
  const [t, setT] = useState<{ tone: string; title: string; detail: string; n: number }>();
  useEffect(() => on<{ tone: string; title: string; detail: string }>("toast", (p) => setT((o) => ({ ...p, n: (o?.n ?? 0) + 1 }))), []);
  if (!t) return null;
  return (
    <div key={t.n} className="rise flex h-screen items-center gap-3.5 overflow-hidden rounded-2xl border border-line bg-panel px-5">
      <span className={`h-9 w-1.5 shrink-0 rounded-full ${tones[t.tone] ?? "bg-dim"}`} />
      <img src={logo} alt="" className="h-9 w-9 shrink-0" />
      <div className="min-w-0"><div className="text-[15px] font-semibold">{t.title}</div>{t.detail && <div className="line-clamp-2 text-[13px] text-dim">{t.detail}</div>}</div>
    </div>
  );
}
document.documentElement.style.background = document.body.style.background = "transparent";
createRoot(document.getElementById("root")!).render(<Toast />);
