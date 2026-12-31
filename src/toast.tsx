import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { on } from "./api";
import logo from "./logo.png";
import "./style.css";

function Toast() {
  const [t, setT] = useState<{ tone: string; title: string; detail: string; n: number }>();
  useEffect(() => on<{ tone: string; title: string; detail: string }>("toast", (p) => setT((o) => ({ ...p, n: (o?.n ?? 0) + 1 }))), []);
  if (!t) return null;
  return (
    <div key={t.n} className="rise flex h-screen items-center gap-3 overflow-hidden rounded-xl border border-line bg-panel px-4">
      <img src={logo} alt="" className="h-9 w-9 shrink-0" />
      <div className="min-w-0 flex-1"><div className={`text-[15px] font-medium ${t.tone === "error" ? "text-alarm" : ""}`}>{t.title}</div>{t.detail && <div className="line-clamp-2 text-[13px] text-dim">{t.detail}</div>}</div>
      {t.tone === "record" && <span className="m-1 h-3 w-3 shrink-0 rounded-full bg-rec" />}
    </div>
  );
}
document.documentElement.style.background = document.body.style.background = "transparent";
createRoot(document.getElementById("root")!).render(<Toast />);
