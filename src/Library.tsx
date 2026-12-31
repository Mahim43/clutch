import { useMemo, useState } from "react";
import { ago, bytes, call, clock, fileSrc, type Item } from "./api";
import { VideoPlayer } from "./VideoPlayer";
import { Button, Dialog, Icon, Select } from "./ui";

export function Card({ item: i, open, picked, pick }: { item: Item; open: () => void; picked?: boolean; pick?: () => void }) {
  return (
    <article className={`rise group relative overflow-hidden rounded-xl bg-panel transition ${picked ? "ring-2 ring-replay" : "hover:bg-raised"}`}>
      <button type="button" onClick={open} aria-label={`Play ${i.name}`} className="block w-full text-left">
        <div className="relative aspect-video overflow-hidden bg-deep">
          {i.meta?.thumb && <img src={fileSrc(i.meta.thumb)} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]" />}
          <span className="absolute inset-0 grid place-items-center text-white opacity-0 transition group-hover:opacity-100"><span className="grid h-11 w-11 place-items-center rounded-full bg-black/60"><Icon name="play" fill /></span></span>
          {i.meta && <span className="num absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-[12px] text-white">{clock(i.meta.secs)}</span>}
          {i.favorite && <span className="absolute left-2 top-2 text-replay drop-shadow"><Icon name="star" fill /></span>}
        </div>
        <div className="px-3.5 py-3">
          <div className="truncate font-medium" title={i.name}>{i.name}</div>
          <div className="num mt-0.5 flex justify-between text-[13px] text-dim"><span>{ago(i.modified)}</span><span>{bytes(i.size)}</span></div>
        </div>
      </button>
      {pick && (
        <input type="checkbox" aria-label={`Select ${i.name}`} checked={!!picked} onChange={pick}
          className={`absolute right-2.5 top-2.5 h-5 w-5 accent-[#ffc24b] transition ${picked ? "" : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100"}`} />
      )}
    </article>
  );
}

export function Library({ items, open, fail, reload }: { items: Item[]; open: (i: Item) => void; fail: (e: unknown) => void; reload: () => void }) {
  const [show, setShow] = useState("all"), [sort, setSort] = useState("new"), [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set()), [asking, setAsking] = useState(false);
  const list = useMemo(() => {
    const l = items.filter((i) => (show === "all" || (show === "fav" ? i.favorite : i.kind === show)) && i.name.toLowerCase().includes(q.trim().toLowerCase()));
    const by: Record<string, (a: Item, b: Item) => number> = {
      new: (a, b) => b.modified - a.modified, old: (a, b) => a.modified - b.modified, big: (a, b) => b.size - a.size, name: (a, b) => a.name.localeCompare(b.name),
    };
    return l.sort(by[sort]);
  }, [items, show, sort, q]);
  const chosen = list.filter((i) => picked.has(i.path));
  const total = items.reduce((n, i) => n + i.size, 0);

  return (
    <div className="mx-auto max-w-6xl p-7">
      <header className="mb-5 flex items-end justify-between">
        <div><h1 className="text-xl font-semibold">Library</h1><p className="num mt-0.5 text-dim">{items.length} {items.length === 1 ? "file" : "files"}, {bytes(total)}</p></div>
        <Button onClick={() => call("open_output").catch(fail)}><Icon name="folder" /> Open folder</Button>
      </header>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-panel p-1">
          {[["all", "All"], ["clip", "Clips"], ["recording", "Recordings"], ["fav", "Favorites"]].map(([k, t]) => (
            <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)} className={`h-7 rounded-md px-3 transition ${show === k ? "bg-raised text-ink" : "text-dim hover:text-ink"}`}>{t}</button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder="Search by name" aria-label="Search by name" className="h-9 flex-1 rounded-lg bg-panel px-3 placeholder:text-dim" />
        <Select label="Sort" value={sort} set={setSort} options={[["new", "Newest first"], ["old", "Oldest first"], ["big", "Largest first"], ["name", "Name"]]} />
      </div>
      {chosen.length > 0 && (
        <div className="rise mb-4 flex items-center gap-3 rounded-xl bg-raised px-4 py-2.5">
          <span className="num flex-1">{chosen.length} selected, {bytes(chosen.reduce((n, i) => n + i.size, 0))}</span>
          <Button tone="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
          <Button tone="rec" onClick={() => setAsking(true)}><Icon name="trash" /> Delete</Button>
        </div>
      )}
      {list.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
          {list.map((i) => (
            <Card key={i.path} item={i} open={() => open(i)} picked={picked.has(i.path)}
              pick={() => setPicked((p) => { const n = new Set(p); n.has(i.path) ? n.delete(i.path) : n.add(i.path); return n; })} />
          ))}
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-line px-6 py-14 text-center text-dim">{items.length ? "Nothing matches that filter." : "No clips or recordings yet."}</p>
      )}
      {asking && <Delete items={chosen} close={() => setAsking(false)} done={() => { setAsking(false); setPicked(new Set()); reload(); }} fail={fail} />}
    </div>
  );
}

function Delete({ items, close, done, fail }: { items: Item[]; close: () => void; done: () => void; fail: (e: unknown) => void }) {
  return (
    <Dialog title="Delete files" close={close}>
      <div className="w-96 p-6">
        <h2 className="text-base font-semibold">Delete {items.length === 1 ? "this file" : `${items.length} files`}?</h2>
        <p className="mt-2 break-words text-dim">{items.length === 1 ? `${items[0].name} moves` : "They move"} to the Recycle Bin.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button autoFocus onClick={close}>Keep</Button>
          <Button tone="rec" onClick={() => call("library_delete", { paths: items.map((i) => i.path) }).then(done, (e) => { close(); fail(e); })}>Delete</Button>
        </div>
      </div>
    </Dialog>
  );
}

export function Player({ item, close, fail, reload }: { item: Item; close: () => void; fail: (e: unknown) => void; reload: () => void }) {
  const [name, setName] = useState<string | null>(null), [deleting, setDeleting] = useState(false), [broken, setBroken] = useState(false);
  const rename = () => {
    const n = name?.trim();
    setName(null);
    if (n && n !== item.name) call("library_rename", { path: item.path, name: n }).then(() => { close(); reload(); }, fail);
  };
  const ratio = item.meta?.width && item.meta.height ? item.meta.width / item.meta.height : 16 / 9;
  if (deleting) return <Delete items={[item]} close={() => setDeleting(false)} done={() => { close(); reload(); }} fail={fail} />;
  return (
    <Dialog title={item.name} close={close}>
      {/* As wide as the video can be while it still fits the window whole. */}
      <div style={{ width: `max(620px, min(94vw, (100vh - 110px) * ${ratio}))` }}>
        {broken ? (
          <div className="grid aspect-video place-items-center bg-black p-8 text-center text-dim">
            <div><p>This window cannot show the video. HEVC files need a Windows add-on here, but they play in VLC and most players.</p><Button className="mt-4" onClick={() => call("library_open", { path: item.path, reveal: false }).catch(fail)}>Open in default player</Button></div>
          </div>
        ) : (
          <VideoPlayer src={fileSrc(item.path)} width={item.meta?.width} height={item.meta?.height} onError={() => setBroken(true)} />
        )}
        <div className="flex items-center gap-1 px-4 py-3">
          <div className="min-w-0 flex-1 pr-3">
            {name === null ? <div className="truncate font-medium">{item.name}</div> : (
              <input autoFocus aria-label="New name" value={name} onChange={(e) => setName(e.target.value)} onBlur={rename}
                onKeyDown={(e) => { if (e.key === "Enter") rename(); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setName(null); } }} className="h-8 w-full rounded-md bg-raised px-2" />
            )}
            <div className="num text-[13px] text-dim">{ago(item.modified)}, {bytes(item.size)}{item.meta?.width ? `, ${item.meta.width} × ${item.meta.height}` : ""}</div>
          </div>
          <Button tone="ghost" aria-label={item.favorite ? "Remove from favorites" : "Add to favorites"} aria-pressed={item.favorite} className={item.favorite ? "text-replay" : ""} onClick={() => call("library_favorite", { path: item.path, on: !item.favorite }).then(reload, fail)}><Icon name="star" fill={item.favorite} /></Button>
          <Button tone="ghost" onClick={() => setName(item.name)}><Icon name="edit" /> Rename</Button>
          <Button tone="ghost" onClick={() => call("library_open", { path: item.path, reveal: true }).catch(fail)}><Icon name="folder" /> Show in folder</Button>
          <Button tone="ghost" onClick={() => setDeleting(true)}><Icon name="trash" /> Delete</Button>
          <Button tone="ghost" aria-label="Close" onClick={close}><Icon name="close" /></Button>
        </div>
      </div>
    </Dialog>
  );
}
