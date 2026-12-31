import { useEffect, useRef, useState } from "react";
import { ago, bytes, call, clock, fileSrc, here, title, type Item } from "./api";
import { Editor } from "./Editor";
import { Delete } from "./Library";
import { type Open } from "./state";
import { Button, CloseButton, Dialog, Icon } from "./ui";
import { VideoPlayer } from "./VideoPlayer";

/** Watch, step through, manage and edit files without going back to the list. */
interface Props { open: Open; setOpen: (o: Open | undefined) => void; items: Item[]; fail: (e: unknown) => void; reload: () => Promise<void> }

/** In the main window: over the page, small enough to keep the app in sight. */
export const Preview = (p: Props) => {
  const name = p.items.find((i) => i.path === p.open.path)?.name;
  return name === undefined ? null : <Dialog title={name} close={() => p.setOpen(undefined)}><Viewer {...p} strip width="min(66vw, 1040px)" least={600} other={300} /></Dialog>;
};

/** `width` is the most it may take, `least` the fewest pixels, and `other` the
 *  height that everything around the picture needs. */
export function Viewer({ open, setOpen, items, fail, reload, strip: withStrip, width, least, other }: Props & { strip?: boolean; width: string; least: number; other: number }) {
  const [name, setName] = useState<string | null>(null), [mode, setMode] = useState<"" | "edit" | "delete">(""), [broken, setBroken] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const list = open.list.map((p) => items.find((i) => i.path === p)).filter((i) => !!i);
  const at = list.findIndex((i) => i.path === open.path), item = list[at];
  const close = () => setOpen(undefined);
  const go = (path: string) => { if (path !== open.path) setOpen({ ...open, path }); };
  // Also when a clip is picked in the side menu.
  useEffect(() => { setMode(""); setBroken(false); setName(null); }, [open.path]);
  useEffect(() => { strip.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" }); }, [open.path, mode]);
  if (!item) return null;

  const rename = () => {
    const n = name?.trim();
    setName(null);
    if (n && n !== item.name) call<string>("library_rename", { path: item.path, name: n }).then(async (p) => {
      setOpen({ path: p, list: open.list.map((x) => (x === item.path ? p : x)) });
      await reload();
    }, fail);
  };
  const deleted = () => {
    const beside = list[at + 1] ?? list[at - 1];
    setMode("");
    setOpen(beside && { path: beside.path, list: open.list.filter((p) => p !== item.path) });
    void reload();
  };
  const saved = async (path: string) => {
    await reload();
    setMode("");
    setOpen({ path, list: open.list.includes(path) ? open.list : open.list.flatMap((p) => (p === item.path ? [path, p] : [p])) });
  };
  // The file can change under the same name when an edit replaces it.
  const src = `${fileSrc(item.path)}${fileSrc(item.path).startsWith("http") ? `?v=${item.modified}` : ""}`;
  const ratio = item.meta?.width && item.meta.height ? item.meta.width / item.meta.height : 16 / 9;
  const edit = mode === "edit";
  return (
    <>
        {/* As wide as the video can be while everything still fits the window. */}
        <div style={{ width: `max(${least}px, min(${width}, (100vh - ${other}px) * ${ratio}))` }}>
          <header className="flex h-14 items-center gap-3 pl-4 pr-3">
            <div className="min-w-0 flex-1">
              {name === null ? <div className="truncate font-medium" title={item.name}>{edit ? `Edit ${title(item.name)}` : title(item.name)}</div> : (
                <input autoFocus aria-label="New name" value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} onFocus={(e) => { e.target.select(); if (here === "overlay") void call("overlay_focus"); }}
                  onKeyDown={(e) => { if (e.key === "Enter") rename(); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setName(null); } }} className="h-8 w-full rounded-md bg-raised px-2" />
              )}
              {name === null && <div className="num truncate text-[13px] text-mute">{ago(item.modified)}, {bytes(item.size)}{item.meta?.width ? `, ${item.meta.width} × ${item.meta.height}` : ""}</div>}
            </div>
            <span className="num shrink-0 text-[13px] text-mute">{at + 1} of {list.length}</span>
            <CloseButton onClick={() => close()} />
          </header>
          {edit ? <Editor key={src} item={item} src={src} ratio={ratio} other={other} back={() => setMode("")} saved={saved} fail={fail} /> : (
            <>
              {broken ? (
                <div className="grid place-items-center bg-black p-8 text-center text-dim" style={{ aspectRatio: ratio }}>
                  <div><p>Clutch cannot show this video. HEVC files need a Windows add-on here, but they play in VLC and most players.</p><Button className="mt-4" onClick={() => call("library_open", { path: item.path, reveal: false }).catch(fail)}>Open in default player</Button></div>
                </div>
              ) : (
                <VideoPlayer src={src} width={item.meta?.width} height={item.meta?.height} onError={() => setBroken(true)}
                  prev={at > 0 ? () => go(list[at - 1].path) : undefined} next={at < list.length - 1 ? () => go(list[at + 1].path) : undefined} />
              )}
              <div className="flex items-center gap-1 px-3 pt-3">
                <Button tone="main" disabled={broken} onClick={() => setMode("edit")}><Icon name="scissors" /> Edit</Button>
                <span className="flex-1" />
                <Button tone="ghost" aria-label={item.favorite ? "Remove from favorites" : "Add to favorites"} aria-pressed={item.favorite} className={item.favorite ? "text-replay" : ""} onClick={() => call("library_favorite", { path: item.path, on: !item.favorite }).then(reload, fail)}><Icon name="star" fill={item.favorite} /></Button>
                <Button tone="ghost" onClick={() => setName(item.name)}><Icon name="edit" /> Rename</Button>
                <Button tone="ghost" onClick={() => call("library_open", { path: item.path, reveal: true }).catch(fail)}><Icon name="folder" /> Show in folder</Button>
                <Button tone="ghost" onClick={() => setMode("delete")}><Icon name="trash" /> Delete</Button>
              </div>
              {withStrip ? <div ref={strip} role="group" aria-label="More files" onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY; }} className="film flex gap-2 overflow-x-auto px-3 py-3">
                {list.map((i) => (
                  <button key={i.path} type="button" title={i.name} aria-label={`Show ${i.name}`} aria-current={i === item ? "true" : undefined} onClick={() => go(i.path)}
                    className={`relative h-14 w-[100px] shrink-0 overflow-hidden rounded bg-raised transition-opacity ${i === item ? "brackets [--l:8px] after:!inset-1" : "opacity-60 hover:opacity-100"}`}>
                    {i.meta?.thumb && <img src={fileSrc(i.meta.thumb)} alt="" loading="lazy" className="h-full w-full object-cover" />}
                    {i.meta && <span className="num absolute bottom-2 right-2 rounded bg-black/75 px-1 text-[11px] leading-4 text-white">{clock(i.meta.secs)}</span>}
                  </button>
                ))}
              </div> : <div className="h-3" />}
            </>
          )}
        </div>
      {mode === "delete" && <Delete items={[item]} close={() => setMode("")} done={deleted} fail={fail} />}
    </>
  );
}
