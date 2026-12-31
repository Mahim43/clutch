import type { Item, Settings, Status } from "./api";

const subs: Record<string, Set<(p: unknown) => void>> = {};
export const mockEmit = (e: string, p?: unknown) => emit(e, p);
const emit = (e: string, p?: unknown) => subs[e]?.forEach((f) => f(p));
export const mockListen = (e: string, f: (p: unknown) => void) => {
  (subs[e] ??= new Set()).add(f);
  return () => void subs[e].delete(f);
};
const hues: Record<string, number> = {};
export const mockSrc = (p: string) => {
  if (p.endsWith(".mp4")) return "/dev-clip.webm"; // any video you put next to index.html
  const h = (hues[p] ??= (Object.keys(hues).length * 67 + 20) % 360);
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='480' height='270'><defs><linearGradient id='g' x2='1' y2='1'><stop stop-color='hsl(${h} 45% 42%)'/><stop offset='1' stop-color='hsl(${h + 50} 50% 14%)'/></linearGradient></defs><rect width='480' height='270' fill='url(#g)'/><path d='M0 270 150 150 240 210 360 90 480 200V270Z' fill='#0005'/></svg>`)}`;
};

let settings: Settings = {
  version: 2, replayOn: !location.search.includes("fresh"), replaySecs: 120, monitor: "", height: 0, fps: 60, bitrateMbps: 40, codec: "h264", encoder: "auto", cursor: true,
  systemOn: true, systemVolume: 100, micOn: true, micVolume: 100, micDevice: "", separateTracks: false, audioKbps: 192,
  outputDir: "C:\\Users\\you\\Videos\\Clutch", bufferDir: "C:\\Users\\you\\AppData\\Local\\fun.clutch.app\\buffer", clipsLimitGb: 0,
  hotkeyClip: "Alt+F8", hotkeyRecord: "Alt+F7", hotkeyReplay: "", hotkeyOverlay: "Alt+Backquote", notify: true, startWithWindows: false, closeToTray: true,
};
let testing = false, stopEdit = false;
let since: number | null = null;
const born = Date.now() - 95_000;
const item = (name: string, kind: Item["kind"], hoursAgo: number, secs: number, favorite = false): Item => ({
  path: `C:\\v\\${name}.mp4`, name, kind, size: secs * 5e6, modified: Date.now() - hoursAgo * 36e5, favorite,
  meta: { secs, width: 2560, height: 1440, thumb: name },
});
let items: Item[] = [
  item("VALORANT 2026-12-31 08-52-10", "clip", 0.4, 121),
  item("Ace on Ascent", "clip", 2, 121, true),
  item("Minecraft 2026-12-30 23-10-44", "recording", 9, 3725),
  item("RocketLeague 2026-12-30 21-02-19", "clip", 11, 61),
  item("Desktop 2026-12-29 17-40-03", "recording", 38, 412),
];

export async function mockInvoke(cmd: string, a: any = {}): Promise<unknown> {
  const t = Date.now();
  switch (cmd) {
    case "status": {
      const lv = Math.abs(Math.sin(t / 900) * Math.sin(t / 370)) * (Math.sin(t / 5000) > -0.6 ? 0.8 : 0.05);
      return {
        replayOn: settings.replayOn, capturing: settings.replayOn || !!since, bufferedSecs: Math.min(settings.replaySecs, (t - born) / 1000), bufferBytes: 5.4e8,
        recordingSince: since, encoder: "nvenc", method: "wgc", width: 2560, height: 1440, fps: settings.fps, slowFps: location.search.includes("slow") ? 22 : null, micTest: testing, saving: 0, saveProgress: 0,
        systemLevel: settings.systemOn ? lv : 0, micLevel: settings.micOn || testing ? lv * 0.4 : 0, audioProblem: null, problem: new URLSearchParams(location.search).get("problem"),
        pendingSettings: false, encoders: ["nvenc", "x264"], probed: true, hotkeyErrors: [],
      } satisfies Status;
    }
    case "settings": return settings;
    case "save_settings": return (settings = a.settings);
    case "version": return "0.2.2";
    case "report": return "report";
    case "update_found": case "update_check":
      return location.search.includes("update") ? { version: "0.1.3", size: 31e6, notes: "**New**\n- Trim clips inside the app\n\n**Fixed**\n- The library loads faster" } : null;
    case "update_install":
      for (let p = 0; p <= 100; p += 4) { await new Promise((r) => setTimeout(r, 60)); emit("update-progress", p); }
      return new Promise(() => {});
    case "monitors": return [{ id: "\\\\.\\DISPLAY1", width: 2560, height: 1440, hz: 165, primary: true }, { id: "\\\\.\\DISPLAY2", width: 1920, height: 1080, hz: 60, primary: false }];
    case "mics": return [{ id: "a", name: "Headset Microphone (USB Audio)" }, { id: "b", name: "Webcam (HD Camera)" }];
    case "library_strip": return Array.from({ length: 12 }, (_, i) => `${a.path}#${i}`);
    case "library_edit": {
      stopEdit = false;
      for (let p = 0; p <= 100; p += 5) { await new Promise((r) => setTimeout(r, 40)); if (stopEdit) throw "Cancelled"; emit("edit-progress", p); }
      const old = items.find((i) => i.path === a.path)!, secs = a.parts.reduce((n: number, p: number[]) => n + p[1] - p[0], 0);
      (window as any).lastEdit = a;
      if (a.replace) { items = items.map((i) => (i === old ? { ...i, modified: t, meta: { ...i.meta!, secs } } : i)); return a.path; }
      items = [item(`${old.name} (edited)`, old.kind, 0, secs), ...items];
      emit("library");
      return items[0].path;
    }
    case "library_edit_stop": stopEdit = true; return;
    case "overlay_hide": case "overlay_focus": case "open_main": (window as any).lastCall = [cmd, a]; return;
    case "mic_test": testing = a.on; return;
    case "save_clip": {
      emit("engine", { kind: "saving", what: "clip" });
      setTimeout(() => {
        items = [item(`VALORANT take ${items.length}`, "clip", 0, settings.replaySecs), ...items];
        emit("engine", { kind: "saved", what: "clip", path: items[0].path, secs: settings.replaySecs });
        emit("library");
      }, 900);
      return;
    }
    case "toggle_recording": since = since ? null : t; return;
    case "library_list": return items;
    case "library_favorite": items = items.map((i) => (i.path === a.path ? { ...i, favorite: a.on } : i)); return;
    case "library_delete": items = items.filter((i) => !a.paths.includes(i.path)); emit("library"); return;
    case "library_rename": items = items.map((i) => (i.path === a.path ? { ...i, name: a.name } : i)); return a.path;
    case "pick_folder": return "D:\\Clips";
  }
}
