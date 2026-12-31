import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { mockInvoke, mockListen, mockSrc } from "./mock";

export interface Settings {
  version: number; replayOn: boolean; replaySecs: number; monitor: string; height: number; fps: number; bitrateMbps: number;
  codec: string; encoder: string; cursor: boolean;
  systemOn: boolean; systemVolume: number; micOn: boolean; micVolume: number; micDevice: string;
  separateTracks: boolean; audioKbps: number; outputDir: string; bufferDir: string; clipsLimitGb: number;
  hotkeyClip: string; hotkeyRecord: string; hotkeyReplay: string; hotkeyOverlay: string;
  notify: boolean; startWithWindows: boolean; closeToTray: boolean;
}
export interface Status {
  replayOn: boolean; capturing: boolean; bufferedSecs: number; bufferBytes: number; recordingSince: number | null;
  encoder: string; method: string; width: number; height: number; fps: number; slowFps: number | null; micTest: boolean; saving: number; saveProgress: number;
  systemLevel: number; micLevel: number; audioProblem: string | null; problem: string | null;
  pendingSettings: boolean; encoders: string[]; probed: boolean; hotkeyErrors: string[];
}
export interface Item {
  path: string; name: string; kind: "clip" | "recording"; size: number; modified: number; favorite: boolean;
  meta: { secs: number; width: number; height: number; thumb: string | null } | null;
}
export interface Monitor { id: string; width: number; height: number; hz: number; primary: boolean }
export interface Device { id: string; name: string }
export interface Update { version: string; notes: string; size: number }
export type EngineEvent =
  | { kind: "saving"; what: "clip" | "recording" }
  | { kind: "saved"; what: "clip" | "recording"; path: string; secs: number }
  | { kind: "failed"; what: "clip" | "recording"; message: string }
  | { kind: "recordingStarted" }
  | { kind: "problem"; message: string };

// In a plain browser (vite dev) the window runs against made-up data.
export const real = "__TAURI_INTERNALS__" in window;
export const call = <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  real ? invoke<T>(cmd, args) : (mockInvoke(cmd, args) as Promise<T>);
export const fileSrc = (p: string) => (real ? convertFileSrc(p) : mockSrc(p));
/** Subscribe, and get back a synchronous unsubscribe. */
export function on<T>(event: string, fn: (p: T) => void): () => void {
  if (!real) return mockListen(event, fn as (p: unknown) => void);
  const off = listen<T>(event, (e) => fn(e.payload));
  return () => void off.then((f) => f());
}

/** Which of the two windows this page is in. */
export const here = location.pathname.includes("overlay") ? "overlay" : "main";
export const keys = (k: string) => k.replace("Backquote", "~");

/** Files are named after the game and the time. The time is shown on its own line already. */
export const title = (name: string) => name.replace(/ ?\d{4}-\d\d-\d\d \d\d-\d\d-\d\d/, "").trim() || name;

/** Microphones, for a drop-down. */
export function useMics(label = "Windows default"): (chosen: string) => [string, string][] {
  const [list, setList] = useState<Device[]>([]);
  useEffect(() => {
    const load = () => void call<Device[]>("mics").then(setList, () => {});
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
  return (chosen) => [["", label], ...list.map((d): [string, string] => [d.id, d.name]),
    ...(chosen && list.length && !list.some((d) => d.id === chosen) ? [[chosen, "Not connected, using default"] as [string, string]] : [])];
}

export const clock = (s: number) => {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};
export const spoken = (s: number) => {
  const m = Math.floor(s / 60), r = s % 60;
  const a = m ? `${m} minute${m > 1 ? "s" : ""}` : "", b = r ? `${r} second${r > 1 ? "s" : ""}` : "";
  return [a, b].filter(Boolean).join(" ");
};
export const bytes = (b: number) =>
  b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.max(b / 2 ** 20, 0.1).toFixed(b < 2 ** 24 ? 1 : 0)} MB`;
export const ago = (ms: number) => {
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" })} ${time}`;
};
