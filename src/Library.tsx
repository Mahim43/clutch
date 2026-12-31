import { useMemo, useState } from "react";
import { ago, bytes, call, clock, fileSrc, title, type Item } from "./api";
import { Button, Dialog, Icon, PlayMark, Select } from "./ui";

export function Card({ item: i, open, picked, pick, current, className = "" }: { item: Item; open: () => void; picked?: boolean; pick?: () => void; current?: boolean; className?: string }) {
  return (
    <article className={`group relative flex min-w-0 flex-col ${className}`}>
      <button type="button" onClick={open} aria-label={`Play ${i.name}`} aria-current={current ? "true" : undefined} className="flex min-h-0 w-full flex-1 flex-col text-left">
        <div className={`relative aspect-video w-full flex-1 overflow-hidden rounded-pic bg-raised ${picked || current ? "brackets" : ""}`}>
          {i.meta?.thumb && <img src={fileSrc(i.meta.thumb)} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />}
          <span className="absolute inset-0 grid place-items-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100"><PlayMark size={36} /></span>
          {i.meta && <span className="num absolute bottom-3 right-3 rounded bg-black/75 px-1 text-[12px] leading-5 text-white">{clock(i.meta.secs)}</span>}
        </div>
        <div className="flex w-full items-center gap-2 pt-2">
          <span className="min-w-0 flex-1 truncate" title={i.name}>{title(i.name)}</span>
          {i.favorite && <span className="text-replay"><Icon name="star" size={14} fill /></span>}
        </div>
        <div className="num w-full truncate text-[13px] leading-5 text-mute">{ago(i.modified)}, {bytes(i.size)}</div>
      </button>
      {pick && (
        <button type="button" role="checkbox" aria-checked={!!picked} aria-label={`Select ${i.name}`} onClick={pick}
          className={`absolute right-3 top-3 grid h-5 w-5 place-items-center rounded border transition-opacity ${picked ? "border-replay bg-replay text-deep" : "border-white/60 bg-black/60 text-transparent opacity-0 focus-visible:opacity-100 group-hover:opacity-100"}`}><Icon name="check" size={14} /></button>
      )}
    </article>
  );
}

export function Library({ items, open, fail, reload }: { items: Item[]; open: (i: Item, list: Item[]) => void; fail: (e: unknown) => void; reload: () => void }) {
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
    <div className="mx-auto max-w-[1440px] p-6">
      <header className="mb-4 flex h-8 items-center justify-between">
        <div className="flex items-baseline gap-3"><h1 className="text-[20px] font-medium">Library</h1><p className="num text-mute">{items.length} {items.length === 1 ? "file" : "files"}, {bytes(total)}</p></div>
        <Button onClick={() => call("open_output").catch(fail)}><Icon name="folder" /> Open folder</Button>
      </header>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <div className="flex gap-1">
          {[["all", "All"], ["clip", "Clips"], ["recording", "Recordings"], ["fav", "Favorites"]].map(([k, t]) => (
            <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)} className={`h-8 rounded-md px-3 transition-colors ${show === k ? "bg-raised text-ink" : "text-dim hover:text-ink"}`}>{t}</button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder="Search" aria-label="Search by name" className="ml-auto h-8 min-w-40 max-w-72 flex-1 rounded-md border border-line bg-deep px-3 placeholder:text-mute" />
        <Select label="Sort" value={sort} set={setSort} options={[["new", "Newest first"], ["old", "Oldest first"], ["big", "Largest first"], ["name", "Name"]]} />
      </div>
      {chosen.length > 0 && (
        <div className="sticky top-3 z-1 mb-6 flex items-center gap-2 rounded-lg border border-line bg-raised py-2 pl-4 pr-2">
          <span className="num flex-1">{chosen.length} selected, {bytes(chosen.reduce((n, i) => n + i.size, 0))}</span>
          <Button tone="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
          <Button tone="rec" onClick={() => setAsking(true)}><Icon name="trash" /> Delete</Button>
        </div>
      )}
      {list.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(224px,1fr))] gap-x-4 gap-y-6">
          {list.map((i) => (
            <Card key={i.path} item={i} open={() => open(i, list)} picked={picked.has(i.path)}
              pick={() => setPicked((p) => { const n = new Set(p); n.has(i.path) ? n.delete(i.path) : n.add(i.path); return n; })} />
          ))}
        </div>
      ) : (
        <p className="text-dim">{items.length ? "Nothing matches" : "No clips or recordings yet"}</p>
      )}
      {asking && <Delete items={chosen} close={() => setAsking(false)} done={() => { setAsking(false); setPicked(new Set()); reload(); }} fail={fail} />}
    </div>
  );
}

export function Delete({ items, close, done, fail }: { items: Item[]; close: () => void; done: () => void; fail: (e: unknown) => void }) {
  return (
    <Dialog title="Delete files" close={close}>
      <div className="w-96 p-5">
        <h2 className="text-[16px] font-medium">Delete {items.length === 1 ? "this file" : `${items.length} files`}?</h2>
        <p className="mt-2 break-words text-dim">{items.length === 1 ? `${items[0].name} moves` : "They move"} to the Recycle Bin.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button autoFocus onClick={close}>Keep</Button>
          <Button tone="rec" onClick={() => call("library_delete", { paths: items.map((i) => i.path) }).then(done, (e) => { close(); fail(e); })}>Delete</Button>
        </div>
      </div>
    </Dialog>
  );
}
