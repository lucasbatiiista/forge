"use client";
/* A project's notes (/projects/<id>/notes/<folder>/<name>): a tree of folders and notes on the left, the open note on
   the right in the same formatted editor as the tasks, saved by itself about a second after typing stops. The files
   are plain markdown in projects/<id>/notes/ (src/projects/notes.ts): the file name is the title, folders are real. */
import { t } from "@forge/shared";
import {
  ChevronRight,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Link2,
  Loader2,
  Maximize2,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { decodePath, encodePath, slugOf } from "../src/projects/slug.ts";
import { navTo, RootCrumbs } from "./crumbs";
import { fileOf, ImagePicker, type Picked } from "./image-choice";
import { MadeBy } from "./made-by";
import { altOf, RichEditor } from "./rich-editor";

export type NoteEntry = { path: string; kind: "note" | "folder"; mtime: number; title?: string; madeBy?: string };
export type NoteOrder = Record<string, string[]>;
export type NoteHit = { path: string; title: string; line: number; snippet: string; inTitle: boolean };
export type NoteNode = {
  name: string;
  path: string;
  kind: "note" | "folder";
  mtime: number;
  madeBy?: string;
  children: NoteNode[];
};
export type NoteDrag = { projectId: string; path: string; kind: "note" | "folder" };
type Entry = NoteEntry;
type Hit = NoteHit;
type Node = NoteNode;

class NoteError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
const ERR: Record<string, string> = {
  "a note with this name already exists here": "nt.err.exists",
  "a folder with this name already exists here": "nt.err.exists",
  "something with this name already exists there": "nt.err.exists",
  "a folder cannot go inside itself": "nt.err.inside",
};
export async function noteApi<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const env = await r.json();
  if (!env.ok) {
    const m: string = env.error?.message ?? "";
    throw new NoteError(
      env.error?.code ?? "",
      ERR[m] ? t(ERR[m]!) : env.error?.code === "invalid" ? t("nt.err.name") : m || t("prj.failed"),
    );
  }
  return env.data as T;
}
const call = noteApi;

/* what is called by its path: a folder, or a note whose title is not at hand */
export const noteTitle = (path: string) => path.split("/").at(-1)!.replace(/\.md$/i, "");
const title = noteTitle;
export const titleOf = (entries: Entry[], path: string) =>
  entries.find((e) => e.path === path)?.title ?? noteTitle(path);
export const makerOf = (entries: Entry[], path: string) => entries.find((e) => e.path === path)?.madeBy;
export const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
export const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const noteUrl = (projectId: string, path?: string) =>
  `/projects/${projectId}/notes${path ? `/${path.replace(/\.md$/i, "").split("/").map(encodeURIComponent).join("/")}` : ""}`;

/* Where the last click landed, so the note quick-view modal opens from that point (same pattern as openTask) */
let lastNoteOrigin: DOMRect | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (e) => {
      const el = (e.target as Element | null)?.closest("a, button, [role=button]") ?? (e.target as Element | null);
      lastNoteOrigin = el?.getBoundingClientRect() ?? null;
    },
    { capture: true, passive: true },
  );
}
/* fresh: the title of a new note, whose file is made only when something is written in it */
export const openNote = (projectId: string, path: string, fresh?: string) =>
  window.dispatchEvent(
    new CustomEvent("forge:open-note", {
      detail: { projectId, path: path.endsWith(".md") ? path : `${path}.md`, from: lastNoteOrigin, fresh },
    }),
  );
const navigate = (path: string, replace = false) => {
  if (replace) {
    history.replaceState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  } else window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));
};
const collator = (locale: string) => new Intl.Collator(locale, { numeric: true, sensitivity: "base" });

export function buildTree(entries: Entry[], locale: string, order: NoteOrder = {}): Node[] {
  const root: Node[] = [];
  const byPath = new Map<string, Node>();
  for (const e of [...entries].sort((a, z) => a.path.split("/").length - z.path.split("/").length)) {
    const node: Node = {
      name: e.title ?? title(e.path),
      path: e.path,
      kind: e.kind,
      mtime: e.mtime,
      madeBy: e.madeBy,
      children: [],
    };
    byPath.set(e.path, node);
    (byPath.get(parentOf(e.path))?.children ?? root).push(node);
  }
  const c = collator(locale);
  const sort = (list: Node[], dir: string) => {
    const saved = order[dir];
    const rank = saved?.length ? new Map(saved.map((name, i) => [name, i])) : null;
    list.sort((a, z) => {
      if (rank) {
        const ra = rank.get(a.path.split("/").at(-1)!);
        const rz = rank.get(z.path.split("/").at(-1)!);
        if (ra !== undefined && rz !== undefined) return ra - rz;
        if (ra !== undefined) return -1;
        if (rz !== undefined) return 1;
      }
      return a.kind === z.kind ? c.compare(a.name, z.name) : a.kind === "folder" ? -1 : 1;
    });
    for (const n of list) sort(n.children, n.path);
  };
  sort(root, "");
  return root;
}

export function computeOrder(
  siblings: string[],
  movingName: string,
  pos: { before?: string; after?: string },
): string[] {
  const list = siblings.filter((n) => n !== movingName);
  if (pos.before) {
    const i = list.indexOf(pos.before);
    if (i >= 0) {
      list.splice(i, 0, movingName);
      return list;
    }
  }
  if (pos.after) {
    const i = list.indexOf(pos.after);
    if (i >= 0) {
      list.splice(i + 1, 0, movingName);
      return list;
    }
  }
  list.push(movingName);
  return list;
}

/* a new note in a folder: "Untitled", "Untitled 2"…, and its file, as src/projects/notes.ts calls it */
export function freeNote(entries: Entry[], dir: string, base: string): { path: string; title: string } {
  const there = entries.filter((e) => parentOf(e.path) === dir);
  const called = new Set(there.map((e) => (e.title ?? title(e.path)).toLowerCase()));
  const files = new Set(there.map((e) => e.path));
  const free = (taken: (s: string) => boolean, stem: string, by: string) => {
    let name = stem;
    for (let n = 2; taken(name); n++) name = `${stem}${by}${n}`;
    return name;
  };
  const name = free((n) => called.has(n.toLowerCase()), base, " ");
  return {
    title: name,
    path: join(dir, `${free((s) => files.has(join(dir, `${s}.md`)), slugOf(name) || "note", "-")}.md`),
  };
}
/* a free name for a folder: "New folder", "New folder 2"… */
export function freeName(entries: Entry[], dir: string, base: string, ext: string): string {
  const taken = new Set(entries.filter((e) => parentOf(e.path) === dir).map((e) => title(e.path).toLowerCase()));
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base} ${i}`;
    if (!taken.has(n.toLowerCase())) return join(dir, n + ext);
  }
}

export function NotesView({
  projectId,
  notePath,
  tick,
  locale,
}: {
  projectId: string;
  notePath?: string;
  tick: unknown;
  locale: string;
}) {
  const base = `/api/projects/${projectId}/notes`;
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [order, setOrder] = useState<NoteOrder>({});
  const load = useCallback(
    () =>
      call<{ entries: Entry[]; order?: NoteOrder }>(base)
        .then((d) => {
          setEntries(d.entries);
          setOrder(d.order ?? {});
        })
        .catch((e) => toast.error((e as Error).message)),
    [base],
  );
  useEffect(() => {
    load();
  }, [load, tick]);

  const current = notePath ? `${notePath}.md` : undefined;
  const exists = !!current && !!entries?.some((e) => e.kind === "note" && e.path === current);
  const lastKey = `forge-notes-last:${projectId}`;
  /* no note in the address: open the last one read here, else the most recently changed */
  useEffect(() => {
    if (!entries || (current && exists)) return;
    const notes = entries.filter((e) => e.kind === "note");
    /* a link from when the file was called by the title */
    const old = current && join(parentOf(current), `${slugOf(title(current))}.md`);
    if (old && notes.some((n) => n.path === old)) return navigate(noteUrl(projectId, old), true);
    if (!notes.length) {
      if (current) navigate(noteUrl(projectId), true);
      return;
    }
    const last = localStorage.getItem(lastKey);
    const pick = notes.find((n) => n.path === last) ?? [...notes].sort((a, z) => z.mtime - a.mtime)[0]!;
    navigate(noteUrl(projectId, pick.path), true);
  }, [entries, current, exists]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (current && exists) localStorage.setItem(lastKey, current);
  }, [current, exists, lastKey]);

  const [titleFocus, setTitleFocus] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /* Enter in the title goes to the text; a rename remounts the editor, so the next one takes the focus */
  const bodyFocus = useRef(false);

  const newNote = async (dir: string) => {
    if (!entries) return;
    try {
      const { path } = await call<{ path: string }>(`${base}/file`, "POST", {
        ...freeNote(entries, dir, t("nt.untitled")),
        body: "",
      });
      await load();
      setTitleFocus(path);
      navigate(noteUrl(projectId, path));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const newFolder = async (dir: string) => {
    if (!entries) return;
    const path = freeName(entries, dir, t("nt.newFolder"), "");
    try {
      await call(`${base}/folder`, "POST", { path });
      await load();
      setRenaming(path);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  /* rename or move; the open note follows */
  const move = async (from: string, to: string, nextOrder?: string[], name?: string) => {
    if (from === to && !nextOrder && !name) return true;
    try {
      if (from === to && nextOrder && !name) {
        const res = await call<{ order: NoteOrder }>(`${base}/order`, "PUT", { dir: parentOf(to), order: nextOrder });
        setOrder(res.order);
        return true;
      }
      const now = await call<{ path: string }>(`${base}/move`, "POST", { from, to, title: name, order: nextOrder });
      await load();
      if (current && now.path !== from && (current === from || current.startsWith(`${from}/`)))
        navigate(noteUrl(projectId, now.path + current.slice(from.length)), true);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };
  const remove = async (path: string, kind: "note" | "folder") => {
    const name = titleOf(entries ?? [], path);
    try {
      const r = await call<{ trash: string; path: string }>(`${base}/delete`, "POST", { path });
      await load();
      if (current && (current === path || current.startsWith(`${path}/`))) navigate(noteUrl(projectId), true);
      toast(t(kind === "note" ? "nt.deleted" : "nt.folderDeleted", { name }), {
        action: {
          label: t("toast.undo"),
          onClick: () => {
            call(`${base}/restore`, "POST", r)
              .then(load)
              .catch((e) => toast.error((e as Error).message));
          },
        },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const frame = useFillHeight(!!entries);
  if (!entries) return null;
  const tree = buildTree(entries, locale, order);
  const empty = !entries.some((e) => e.kind === "note");
  const here = current ? parentOf(current) : "";

  return (
    <div
      ref={frame.ref}
      style={{ height: frame.height }}
      className="bg-card flex min-h-[28rem] flex-col overflow-hidden rounded-2xl border shadow-xs md:flex-row"
    >
      <Sidebar
        projectId={projectId}
        base={base}
        tree={tree}
        entries={entries}
        current={current}
        locale={locale}
        renaming={renaming}
        setRenaming={setRenaming}
        onNewNote={newNote}
        onNewFolder={newFolder}
        onMove={move}
        onRemove={remove}
        here={here}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {empty ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
            <FileText className="text-muted-foreground size-8" />
            <div className="text-sm font-medium">{t("nt.emptyTitle")}</div>
            <p className="text-muted-foreground max-w-sm text-sm">{t("nt.emptyBody")}</p>
            <Button size="sm" onClick={() => newNote("")}>
              <FilePlus />
              {t("nt.new")}
            </Button>
          </div>
        ) : current && exists ? (
          <NoteEditor
            key={current}
            base={base}
            path={current}
            tick={tick}
            entries={entries}
            bodyFocus={bodyFocus}
            focusTitle={titleFocus === current}
            onTitleFocused={() => setTitleFocus(null)}
            onRename={(name) => move(current, current, undefined, name)}
            onDelete={() => remove(current, "note")}
          />
        ) : null}
      </div>
    </div>
  );
}

/* the notes fill the window below the tabs: the tree and the open note each scroll on their own */
export function useFillHeight(ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useEffect(() => {
    const fit = () => {
      const el = ref.current;
      const main = document.querySelector("main");
      if (!el || !main) return;
      /* layout offsets, not getBoundingClientRect: the page may still be sliding in (a transform) when this runs */
      const offset = (n: HTMLElement | null) => {
        let y = 0;
        for (; n; n = n.offsetParent as HTMLElement | null)
          y += n.offsetTop + ((n.offsetParent as HTMLElement | null)?.clientTop ?? 0);
        return y;
      };
      const top = offset(el) - offset(main as HTMLElement) - main.clientTop;
      /* end where the page's own bottom padding starts, so the page itself never scrolls: the bottom padding, border and
         margin of every box between the frame and <main> (wrappers such as the area fade come and go, so none is assumed) */
      let pad = 0;
      for (let n = el.parentElement; n && n !== main; n = n.parentElement) {
        const cs = getComputedStyle(n);
        pad +=
          (parseFloat(cs.paddingBottom) || 0) +
          (parseFloat(cs.borderBottomWidth) || 0) +
          (parseFloat(cs.marginBottom) || 0);
      }
      setHeight(Math.max(448, Math.floor(main.clientHeight - top - pad)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    const main = document.querySelector("main");
    if (main) ro.observe(main);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [ready]);
  return { ref, height };
}

/* ---------- the tree ---------- */

function Sidebar({
  projectId,
  base,
  tree,
  entries,
  current,
  locale,
  renaming,
  setRenaming,
  onNewNote,
  onNewFolder,
  onMove,
  onRemove,
  here,
}: {
  projectId: string;
  base: string;
  tree: Node[];
  entries: Entry[];
  current?: string;
  locale: string;
  renaming: string | null;
  setRenaming: (p: string | null) => void;
  onNewNote: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onMove: (from: string, to: string, order?: string[], title?: string) => Promise<boolean>;
  onRemove: (path: string, kind: "note" | "folder") => void;
  here: string;
}) {
  const openKey = `forge-notes-open:${projectId}`;
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(openKey) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    localStorage.setItem(openKey, JSON.stringify([...open]));
  }, [open, openKey]);
  /* the open note's folders are always unfolded */
  useEffect(() => {
    if (!current) return;
    const parts = current.split("/").slice(0, -1);
    const need = parts.map((_, i) => parts.slice(0, i + 1).join("/")).filter((p) => !open.has(p));
    if (need.length) setOpen((o) => new Set([...o, ...need]));
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (p: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  useEffect(() => {
    if (!q.trim()) {
      setHits(null);
      return;
    }
    const h = setTimeout(() => {
      call<{ hits: Hit[] }>(`${base}/search?q=${encodeURIComponent(q)}`)
        .then((d) => setHits(d.hits))
        .catch(() => setHits([]));
    }, 180);
    return () => clearTimeout(h);
  }, [q, base]);

  return (
    <aside className="bg-muted/30 flex shrink-0 flex-col max-md:max-h-56 max-md:border-b md:w-[16.5rem] md:border-r">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <div className="relative min-w-0 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQ("");
            }}
            placeholder={t("nt.search")}
            className="placeholder:text-muted-foreground focus-visible:ring-ring/40 h-8 w-full rounded-lg bg-transparent pr-7 pl-8 text-sm outline-none focus-visible:ring-2"
          />
          {q && (
            <button
              type="button"
              aria-label={t("tf.clear")}
              onClick={() => setQ("")}
              className="text-muted-foreground hover:text-foreground absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 cursor-pointer place-items-center rounded"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          title={t("nt.new")}
          aria-label={t("nt.new")}
          onClick={() => onNewNote(here)}
        >
          <FilePlus />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title={t("nt.newFolder")}
          aria-label={t("nt.newFolder")}
          onClick={() => onNewFolder(here)}
        >
          <FolderPlus />
        </Button>
      </div>
      <RootDrop onMove={onMove} scope={projectId}>
        {hits ? (
          hits.length === 0 ? (
            <p className="text-muted-foreground px-2.5 py-2 text-sm">{t("nt.noResults")}</p>
          ) : (
            <ul className="space-y-0.5">
              {hits.map((h) => (
                <li key={h.path}>
                  <button
                    type="button"
                    onClick={() => navigate(noteUrl(projectId, h.path))}
                    className={cn(
                      "hover:bg-muted w-full cursor-pointer rounded-lg px-2.5 py-1.5 text-left",
                      h.path === current && "bg-muted",
                    )}
                  >
                    <span className="flex items-center gap-2 text-sm">
                      <FileText className="text-muted-foreground size-3.5 shrink-0" />
                      <span className="truncate">
                        <Mark text={h.title} q={q} />
                      </span>
                      <MadeBy by={makerOf(entries, h.path)} />
                    </span>
                    {parentOf(h.path) && (
                      <span className="text-muted-foreground block truncate pl-5.5 text-[0.7rem]">
                        {parentOf(h.path).split("/").join(" / ")}
                      </span>
                    )}
                    {h.snippet && (
                      <span className="text-muted-foreground line-clamp-2 pl-5.5 text-xs">
                        <Mark text={h.snippet} q={q} />
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : tree.length === 0 ? null : (
          <Tree
            nodes={tree}
            depth={0}
            open={open}
            toggle={toggle}
            current={current}
            projectId={projectId}
            entries={entries}
            locale={locale}
            renaming={renaming}
            setRenaming={setRenaming}
            onNewNote={(d) => {
              setOpen((o) => new Set([...o, d]));
              onNewNote(d);
            }}
            onNewFolder={(d) => {
              setOpen((o) => new Set([...o, d]));
              onNewFolder(d);
            }}
            onMove={onMove}
            onRemove={onRemove}
          />
        )}
      </RootDrop>
    </aside>
  );
}

function RootDrop({
  children,
  onMove,
  scope,
}: {
  children: ReactNode;
  onMove: (from: string, to: string, order?: string[], title?: string) => Promise<boolean>;
  scope: string;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cn("min-h-24 flex-1 overflow-y-auto p-1.5 transition-colors", over && "bg-primary/5")}
      onDragOver={(e) => {
        if (e.target !== e.currentTarget || !canDropIntoDir(dragState, "", scope, false)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (e.target !== e.currentTarget || !dragState || !canDropIntoDir(dragState, "", scope, false)) return;
        e.preventDefault();
        onMove(dragState.path, moveInto(dragState.path, ""));
      }}
    >
      {children}
    </div>
  );
}

/* the query highlighted in a title or a line, accents and case ignored */
export function Mark({ text, q }: { text: string; q: string }) {
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const needle = norm(q.trim());
  const plain = norm(text);
  const i = needle ? plain.indexOf(needle) : -1;
  if (i < 0 || plain.length !== text.length) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="bg-warning/25 text-foreground rounded-sm">{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}

/* drag a note or folder: reorder within a folder, drop into a folder, or transfer across projects */
const DRAG_TYPE = "application/x-forge-note";
let dragState: NoteDrag | null = null;
export const getNoteDrag = () => dragState;
export const clearNoteDrag = () => {
  dragState = null;
};
export const moveInto = (from: string, dir: string) => join(dir, from.split("/").at(-1)!);
export function canDropIntoDir(drag: NoteDrag | null, dir: string, toProject: string, allowCross: boolean): boolean {
  if (!drag) return false;
  if (!allowCross && drag.projectId !== toProject) return false;
  if (drag.projectId === toProject) {
    if (parentOf(drag.path) === dir) return false;
    if (drag.kind === "folder" && (dir === drag.path || `${dir}/`.startsWith(`${drag.path}/`))) return false;
  }
  return true;
}
function canDropNear(drag: NoteDrag | null, target: Node, toProject: string, allowCross: boolean): boolean {
  if (!drag) return false;
  if (!allowCross && drag.projectId !== toProject) return false;
  if (drag.projectId === toProject) {
    if (drag.path === target.path) return false;
    const dir = parentOf(target.path);
    if (drag.kind === "folder" && (dir === drag.path || `${dir}/`.startsWith(`${drag.path}/`))) return false;
  }
  return true;
}

export type NoteTransfer = (
  fromProject: string,
  from: string,
  toProject: string,
  to: string,
  order?: string[],
) => Promise<boolean>;

export function Tree(props: {
  nodes: Node[];
  depth: number;
  open: Set<string>;
  toggle: (p: string) => void;
  current?: string;
  projectId: string;
  entries: Entry[];
  locale: string;
  renaming: string | null;
  setRenaming: (p: string | null) => void;
  onNewNote: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onMove: (from: string, to: string, order?: string[], title?: string) => Promise<boolean>;
  onTransfer?: NoteTransfer;
  onRemove: (path: string, kind: "note" | "folder") => void;
  onSelect?: (path: string) => void;
}) {
  const { nodes, depth, open } = props;
  const siblings = nodes.map((x) => x.path.split("/").at(-1)!);
  return (
    <ul className="space-y-px">
      {nodes.map((n) => (
        <li key={n.path}>
          <Row {...props} n={n} siblings={siblings} />
          <AnimatePresence initial={false}>
            {n.kind === "folder" && open.has(n.path) && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                className="overflow-hidden"
              >
                {n.children.length ? (
                  <Tree {...props} nodes={n.children} depth={depth + 1} />
                ) : (
                  <p
                    className="text-muted-foreground py-1 text-xs"
                    style={{ paddingLeft: `${(depth + 1) * 20 + 8}px` }}
                  >
                    {t("nt.emptyFolder")}
                  </p>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </li>
      ))}
    </ul>
  );
}

function Row({
  n,
  siblings,
  depth,
  open,
  toggle,
  current,
  projectId,
  renaming,
  setRenaming,
  onNewNote,
  onNewFolder,
  onMove,
  onTransfer,
  onRemove,
  onSelect,
}: Parameters<typeof Tree>[0] & { n: Node; siblings: string[] }) {
  const [menu, setMenu] = useState(false);
  const [dropPos, setDropPos] = useState<"before" | "inside" | "after" | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const opener = useRef<ReturnType<typeof setTimeout> | null>(null);
  const allowCross = !!onTransfer;
  const active = n.path === current;
  const isOpen = open.has(n.path);
  const pad = { paddingLeft: `${depth * 20 + 8}px` }; // a child's icon sits under its folder's icon (chevron 14 + gap 6)
  const Icon = n.kind === "folder" ? (isOpen ? FolderOpen : Folder) : FileText;

  const clearOpener = () => {
    if (opener.current) {
      clearTimeout(opener.current);
      opener.current = null;
    }
  };
  const resolveDrop = (e: React.DragEvent): "before" | "inside" | "after" | null => {
    const drag = dragState;
    if (!drag) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientY - r.top) / Math.max(r.height, 1);
    if (n.kind === "folder") {
      if (rel < 0.25) return canDropNear(drag, n, projectId, allowCross) ? "before" : null;
      if (rel > 0.75) return canDropNear(drag, n, projectId, allowCross) ? "after" : null;
      return canDropIntoDir(drag, n.path, projectId, allowCross) ? "inside" : null;
    }
    return canDropNear(drag, n, projectId, allowCross) ? (rel < 0.5 ? "before" : "after") : null;
  };

  const handleDragOver = (e: React.DragEvent) => {
    const pos = resolveDrop(e);
    if (!pos) {
      setDropPos(null);
      clearOpener();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setDropPos(pos);
    if (pos === "inside" && n.kind === "folder" && !isOpen) {
      if (!opener.current)
        opener.current = setTimeout(() => {
          toggle(n.path);
          opener.current = null;
        }, 600);
    } else {
      clearOpener();
    }
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) return;
    setDropPos(null);
    clearOpener();
  };
  const handleDrop = (e: React.DragEvent) => {
    const pos = resolveDrop(e);
    setDropPos(null);
    clearOpener();
    const drag = dragState;
    if (!drag || !pos) return;
    e.preventDefault();
    e.stopPropagation();
    dragState = null;
    const movingName = drag.path.split("/").at(-1)!;
    const targetBase = n.path.split("/").at(-1)!;
    if (pos === "inside") {
      const to = moveInto(drag.path, n.path);
      const promise =
        drag.projectId !== projectId && onTransfer
          ? onTransfer(drag.projectId, drag.path, projectId, to)
          : onMove(drag.path, to);
      promise.then((ok) => {
        if (ok && !isOpen) toggle(n.path);
      });
      return;
    }
    const targetDir = parentOf(n.path);
    const to = join(targetDir, movingName);
    const nextOrder = computeOrder(
      siblings,
      movingName,
      pos === "before" ? { before: targetBase } : { after: targetBase },
    );
    if (drag.projectId !== projectId && onTransfer) {
      onTransfer(drag.projectId, drag.path, projectId, to, nextOrder);
    } else {
      onMove(drag.path, to, nextOrder);
    }
  };

  if (renaming === n.path) {
    return (
      <div className="flex items-center gap-1.5 py-0.5 pr-1" style={pad}>
        {n.kind === "folder" ? <span className="w-3.5" /> : null}
        <Icon className="text-muted-foreground size-4 shrink-0" />
        <NameInput
          value={n.name}
          onDone={async (name) => {
            if (name && name !== n.name) {
              const ok =
                n.kind === "note"
                  ? await onMove(n.path, n.path, undefined, name)
                  : await onMove(n.path, join(parentOf(n.path), name));
              if (!ok) return;
            }
            setRenaming(null);
          }}
          onCancel={() => setRenaming(null)}
        />
      </div>
    );
  }
  return (
    <div
      className={cn(
        "group/row relative flex items-center rounded-lg transition-colors",
        dropPos === "inside"
          ? "bg-primary/15 ring-primary/50 ring-1"
          : active
            ? "bg-primary/10 text-foreground"
            : "hover:bg-muted",
      )}
      draggable
      onDragStart={(e) => {
        dragState = { projectId, path: n.path, kind: n.kind };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(dragState));
      }}
      onDragEnd={() => {
        dragState = null;
        setDropPos(null);
        clearOpener();
      }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu(true);
      }}
    >
      {(dropPos === "before" || dropPos === "after") && (
        <span
          aria-hidden="true"
          style={{ left: `${depth * 20 + 8}px` }}
          className={cn(
            "bg-primary pointer-events-none absolute right-2 z-10 h-0.5 rounded-full",
            dropPos === "before" ? "-top-px" : "-bottom-px",
          )}
        >
          <span className="bg-primary absolute -top-[2px] -left-1 size-1.5 rounded-full" />
        </span>
      )}
      <button
        type="button"
        style={pad}
        onClick={() =>
          n.kind === "folder" ? toggle(n.path) : onSelect ? onSelect(n.path) : navigate(noteUrl(projectId, n.path))
        }
        onDoubleClick={() => setRenaming(n.path)}
        className={cn(
          "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 pr-8 text-left text-sm",
          active && "font-medium",
        )}
      >
        {n.kind === "folder" ? (
          <ChevronRight
            className={cn("text-muted-foreground size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")}
          />
        ) : null}
        <Icon className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
        <span className="truncate">{n.name}</span>
        <MadeBy by={n.madeBy} />
      </button>
      <button
        ref={anchor}
        type="button"
        aria-label={t("tp.more")}
        onClick={() => setMenu((m) => !m)}
        className={cn(
          "text-muted-foreground hover:text-foreground hover:bg-background absolute right-1 grid size-6 cursor-pointer place-items-center rounded-md opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100",
          menu && "opacity-100",
        )}
      >
        <MoreHorizontal className="size-4" />
      </button>
      <Popover open={menu} onClose={() => setMenu(false)} anchor={anchor} width={208} align="end" className="p-1">
        {n.kind === "folder" && (
          <>
            <MenuItem
              icon={<FilePlus />}
              onClick={() => {
                setMenu(false);
                onNewNote(n.path);
              }}
            >
              {t("nt.newHere")}
            </MenuItem>
            <MenuItem
              icon={<FolderPlus />}
              onClick={() => {
                setMenu(false);
                onNewFolder(n.path);
              }}
            >
              {t("nt.newFolderHere")}
            </MenuItem>
            <div className="bg-border my-1 h-px" />
          </>
        )}
        <MenuItem
          icon={<Pencil />}
          onClick={() => {
            setMenu(false);
            setRenaming(n.path);
          }}
        >
          {t("nt.rename")}
        </MenuItem>
        <MenuItem
          icon={<Trash2 />}
          danger
          onClick={() => {
            setMenu(false);
            onRemove(n.path, n.kind);
          }}
        >
          {t("tk.delete")}
        </MenuItem>
      </Popover>
    </div>
  );
}

function MenuItem({
  icon,
  children,
  onClick,
  danger,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm [&>svg]:size-4",
        danger ? "text-destructive hover:bg-destructive/10" : "hover:bg-muted",
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function NameInput({ value, onDone, onCancel }: { value: string; onDone: (v: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone(v.trim().replace(/\s+/g, " "));
  };
  return (
    <input
      autoFocus
      value={v}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish();
        }
        if (e.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      className="bg-background focus-visible:ring-ring/40 min-w-0 flex-1 rounded-md border px-1.5 py-1 text-sm outline-none focus-visible:ring-2"
    />
  );
}

/* ---------- the open note ---------- */

/* images: the file links them relative to the note (`../.attachments/x.png`, what any editor reads); the editor shows
   them through the API. Both ways, so opening and saving keep the file as it was. */
const IMG_MD = /(!\[[^\]]*\]\()((?:\.\.\/)*\.attachments\/([a-z0-9][a-z0-9-]*\.(?:png|jpg|webp|gif)))(\s+"[^"]*")?\)/g;
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/* the project's own files, shown from where they are (src/projects/note-links.ts) */
const FILE_MD = /(!\[[^\]]*\]\()((?:\.\.\/)+)files\/([^)\s]+)/g;
const shownAt = (base: string, path: string) =>
  `${base.replace(/\/notes$/, "/files")}/raw?path=${encodePath(path).replaceAll("/", "%2F")}`;
const imagesToEditor = (md: string, base: string, note: string) =>
  md
    .replace(
      IMG_MD,
      (_m, open: string, _rel: string, name: string, title = "") => `${open}${base}/image?name=${name}${title})`,
    )
    .replace(FILE_MD, (all, open: string, up: string, path: string) =>
      up.length / 3 === note.split("/").length ? `${open}${shownAt(base, decodePath(path))}` : all,
    );
const imagesToFile = (md: string, base: string, path: string) => {
  const up = "../".repeat(path.split("/").length - 1);
  return md
    .replace(
      new RegExp(`${escapeRe(base)}/image\\?name=([a-z0-9][a-z0-9-]*\\.(?:png|jpg|webp|gif))`, "g"),
      (_m, name: string) => `${up}.attachments/${name}`,
    )
    .replace(
      new RegExp(`${escapeRe(shownAt(base, ""))}([^)\\s"]+)`, "g"),
      (_m, at: string) => `${up}../files/${encodePath(decodePath(at))}`,
    );
};

export type SaveState = "saved" | "dirty" | "saving" | "error";

export function NoteEditor({
  base,
  path,
  tick,
  entries,
  bodyFocus,
  focusTitle,
  onTitleFocused,
  onRename,
  onDelete,
  prefix,
  extraActions,
  hideBar,
  onStateChange,
  fresh,
  onMade,
}: {
  base: string;
  path: string;
  tick: unknown;
  entries: Entry[];
  bodyFocus: { current: boolean };
  focusTitle: boolean;
  onTitleFocused: () => void;
  onRename: (name: string) => Promise<boolean>;
  onDelete: () => void;
  prefix?: ReactNode;
  extraActions?: ReactNode;
  hideBar?: boolean;
  onStateChange?: (s: SaveState) => void;
  fresh?: { current: string | null }; // its title, while it has no file: the first text saved makes it
  onMade?: (path: string) => void;
}) {
  const [body, setBody] = useState<string | null>(null);
  const [name, setName] = useState(() => titleOf(entries, path));
  const [picking, setPicking] = useState<((images: { src: string; alt: string }[]) => void) | null>(null);
  const [version, setVersion] = useState(0); // bumps when the file is read again (the editor takes the new text)
  const [state, setStateRaw] = useState<SaveState>("saved");
  const setState = useCallback(
    (s: SaveState) => {
      setStateRaw(s);
      onStateChange?.(s);
    },
    [onStateChange],
  );
  const mtime = useRef(0);
  const stored = useRef(""); // the text as it is on disk
  const draft = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef(false);

  const read = useCallback(async () => {
    if (fresh?.current) {
      setName(fresh.current);
      return setBody("");
    }
    const f = await call<{ title: string; body: string; mtime: number }>(
      `${base}/file?path=${encodeURIComponent(path)}`,
    );
    mtime.current = f.mtime;
    draft.current = null;
    stored.current = f.body;
    setName(f.title);
    setBody(f.body);
    setVersion((v) => v + 1);
    setState("saved");
  }, [base, path, setState]);
  useEffect(() => {
    read().catch((e) => toast.error((e as Error).message));
  }, [read]);
  const focusBody = () => {
    (document.querySelector("[data-note-body] .ProseMirror") as HTMLElement | null)?.focus();
  };
  useEffect(() => {
    if (body !== null && bodyFocus.current) {
      bodyFocus.current = false;
      requestAnimationFrame(focusBody);
    }
  }, [body]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(
    async (force = false) => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      if (draft.current === null || saving.current) return;
      const text = draft.current;
      draft.current = null;
      saving.current = true;
      setState("saving");
      try {
        const first = !!fresh?.current;
        const r = await call<{ path: string; mtime: number }>(`${base}/file`, first ? "POST" : "PUT", {
          path,
          title: fresh?.current ?? undefined,
          body: text,
          base: force ? undefined : mtime.current,
        });
        if (first) {
          fresh!.current = null;
          onMade?.(r.path);
        }
        mtime.current = r.mtime;
        stored.current = text;
        setState(draft.current === null ? "saved" : "dirty");
      } catch (e) {
        draft.current = draft.current ?? text;
        setState("error");
        if (e instanceof NoteError && e.code === "stale") {
          toast.warning(t("nt.stale"), {
            duration: 15000,
            action: {
              label: t("nt.keepMine"),
              onClick: () => {
                save(true);
              },
            },
            cancel: {
              label: t("nt.loadTheirs"),
              onClick: () => {
                read().catch(() => {});
              },
            },
          });
        } else toast.error((e as Error).message);
      } finally {
        saving.current = false;
        if (draft.current !== null && timer.current === null) timer.current = setTimeout(() => save(), 900);
      }
    },
    [base, path, read, setState],
  );

  /* leaving the note (or the page) saves what is pending */
  useEffect(
    () => () => {
      if (draft.current !== null) {
        const text = draft.current;
        draft.current = null;
        fetch(`${base}/file`, {
          method: fresh?.current ? "POST" : "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, title: fresh?.current ?? undefined, body: text, base: mtime.current }),
          keepalive: true,
        });
      }
    },
    [base, path],
  );
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (draft.current !== null) {
        save();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [save]);
  /* changed elsewhere (another machine through the sync, another editor) and nothing pending here: read it again */
  useEffect(() => {
    const e = entries.find((x) => x.path === path);
    if (e && mtime.current && Math.abs(e.mtime - mtime.current) > 1 && draft.current === null && !saving.current)
      read().catch(() => {});
  }, [tick, entries]); // eslint-disable-line react-hooks/exhaustive-deps

  const onChange = (edited: string) => {
    const md = imagesToFile(edited, base, path);
    /* the editor adds an empty paragraph after a list or quote at the end when focused: not an edit */
    if (md.trimEnd() === stored.current.trimEnd()) {
      if (draft.current !== null) {
        draft.current = null;
        if (timer.current) {
          clearTimeout(timer.current);
          timer.current = null;
        }
        setState("saved");
      }
      return;
    }
    draft.current = md;
    setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(), 900);
  };

  const uploadImage = async (file: File) => {
    const r = await fetch(`${base}/image?note=${encodeURIComponent(path)}`, {
      method: "POST",
      headers: { "Content-Type": file.type },
      body: file,
    });
    const env = await r.json();
    if (!env.ok) throw new Error(env.error?.message ?? r.statusText);
    return `${base}/image?name=${env.data.name}`;
  };
  /* an image from another project comes along, to this one's files: a link out of the project would break */
  const pick = async (images: Picked[]) => {
    const projectId = base.split("/").at(-2)!;
    const out: { src: string; alt: string }[] = [];
    for (const i of images)
      try {
        let at = i.path;
        if (i.projectId !== projectId) {
          const to = `${base.replace(/\/notes$/, "/files")}?folder=&name=${encodeURIComponent(i.name)}`;
          const env = await (await fetch(to, { method: "POST", body: await fileOf(i) })).json();
          if (!env.ok) throw new Error(env.error?.message);
          at = env.data.path;
        }
        const kept = /^:notes\/\.attachments\/(.+)$/.exec(at)?.[1];
        out.push({ src: kept ? `${base}/image?name=${kept}` : shownAt(base, at), alt: altOf(i.name) });
      } catch (e) {
        toast.error(t("ed.imageFailed", { why: (e as Error).message }));
      }
    picking?.(out);
    setPicking(null);
  };
  const stopPicking = useCallback(() => setPicking(null), []);
  const parts = [...path.split("/").slice(0, -1), name];
  const titleInput = (
    <TitleInput
      key={path}
      value={name}
      autoFocus={focusTitle}
      onFocused={onTitleFocused}
      onRename={async (to) => {
        await save(); // the text goes first: the file may get another name
        const ok = await onRename(to);
        if (ok) setName(to);
        return ok;
      }}
      onEnter={() => {
        bodyFocus.current = true;
        focusBody();
      }}
    />
  );
  return (
    <>
      {!hideBar && (
        /* where the note is, whether it is saved, and its actions */
        <div className="flex h-12 shrink-0 items-center gap-3 border-b pr-2 pl-5">
          <nav className="text-muted-foreground flex min-w-0 flex-1 items-center gap-1 text-sm">
            {prefix}
            {parts.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: parts of a path, identified by their place
              <span key={i} className="flex min-w-0 items-center gap-1">
                {(i > 0 || prefix) && <ChevronRight className="size-3.5 shrink-0 opacity-60" />}
                <span className={cn("truncate", i === parts.length - 1 && "text-foreground font-medium")}>{p}</span>
              </span>
            ))}
          </nav>
          <MadeBy by={makerOf(entries, path)} named className="text-xs" />
          <SaveBadge state={state} />
          {extraActions}
          <Button size="icon-sm" variant="ghost" title={t("tk.delete")} aria-label={t("tk.delete")} onClick={onDelete}>
            <Trash2 />
          </Button>
        </div>
      )}
      {body !== null ? (
        <div data-note-body className="flex min-h-0 flex-1 flex-col">
          <RichEditor
            key={version}
            page
            className="flex-1"
            header={titleInput}
            value={imagesToEditor(body, base, path)}
            onChange={onChange}
            placeholder={t("nt.placeholder")}
            onImage={uploadImage}
            onPick={() => new Promise((ok) => setPicking(() => ok))}
          />
        </div>
      ) : (
        <div className="flex-1" />
      )}
      {picking && (
        <ImagePicker
          projectId={base.split("/").at(-2)!}
          many
          onPick={(images) => void pick(images)}
          onClose={stopPicking}
        />
      )}
    </>
  );
}

export function SaveBadge({ state }: { state: SaveState }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs",
        state === "error" ? "text-destructive" : "text-muted-foreground",
      )}
      aria-live="polite"
    >
      {state === "saving" ? (
        <>
          <Loader2 className="size-3 animate-spin" />
          {t("nt.saving")}
        </>
      ) : state === "dirty" ? (
        <>
          <span className="bg-warning size-1.5 rounded-full" />
          {t("nt.unsaved")}
        </>
      ) : state === "error" ? (
        t("nt.notSaved")
      ) : (
        <>
          <span className="bg-success size-1.5 rounded-full" />
          {t("nt.saved")}
        </>
      )}
    </span>
  );
}

/* Quick-view modal for a note (same motion and top-bar pattern as TaskModal): opens from where the user clicked,
   lets them read and edit with autosave and images without leaving the current page, and offers "Open full page". */
export function NoteModal({
  projectId,
  projectName,
  path: initialPath,
  fresh: newTitle,
  from,
  tick,
  onClose,
}: {
  projectId: string;
  projectName: string;
  path: string;
  fresh?: string; // see openNote
  from?: DOMRect | null;
  tick: unknown;
  onClose: () => void;
}) {
  const base = `/api/projects/${projectId}/notes`;
  const [path, setPath] = useState(initialPath);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const bodyFocus = useRef(false);
  const [card, animate] = useAnimate<HTMLDivElement>();
  const reduced = useReducedMotion();
  const fresh = useRef(newTitle ?? null);
  const [made, setMade] = useState(!newTitle);
  const [titleFocus, setTitleFocus] = useState(!!newTitle);
  const name = fresh.current ?? titleOf(entries, path);

  const loadEntries = useCallback(
    () =>
      call<{ entries: Entry[] }>(base)
        .then((d) => setEntries(d.entries))
        .catch(() => {}),
    [base],
  );
  useEffect(() => {
    loadEntries();
  }, [loadEntries, tick]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[data-popover]")) return;
      const el = e.target;
      if (el instanceof Element && el.closest("input, textarea, select, [contenteditable=true]")) {
        (el as HTMLElement).blur();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const to = el.getBoundingClientRect();
    if (reduced || !from || !to.width || !to.height) {
      animate(el, { opacity: [0, 1], y: [10, 0], scale: [0.985, 1] }, { type: "spring", stiffness: 420, damping: 34 });
      return;
    }
    const ox = Math.min(Math.max(from.left + from.width / 2 - to.left, 0), to.width);
    const oy = Math.min(Math.max(from.top + from.height / 2 - to.top, 0), to.height);
    el.style.transformOrigin = `${ox}px ${oy}px`;
    animate(el, { scale: [0.92, 1], opacity: [0, 1] }, { duration: 0.32, ease: [0.16, 1, 0.3, 1] });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rename = async (to: string) => {
    try {
      const now = fresh.current
        ? await call<{ path: string }>(`${base}/file`, "POST", { path, title: to, body: "" })
        : await call<{ path: string }>(`${base}/move`, "POST", { from: path, to: path, title: to });
      fresh.current = null;
      setMade(true);
      setPath(now.path);
      await loadEntries();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  const remove = async () => {
    if (fresh.current) return onClose(); // there is nothing to delete
    try {
      const r = await call<{ trash: string; path: string }>(`${base}/delete`, "POST", { path });
      onClose();
      toast(t("nt.deleted", { name }), {
        action: {
          label: t("toast.undo"),
          onClick: () => {
            call(`${base}/restore`, "POST", r).catch((e) => toast.error((e as Error).message));
          },
        },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const copyLink = () => {
    navigator.clipboard
      ?.writeText(`${location.origin}${noteUrl(projectId, path)}`)
      .then(() => toast(t("tp.linkCopied")))
      .catch(() => {});
  };

  const folders = parentOf(path) ? parentOf(path).split("/") : [];

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-label={name}
        initial={{ opacity: 0 }}
        exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.15 } }}
        className="bg-card flex h-[min(86vh,780px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
      >
        <div data-modal-bar className="bg-card/60 flex shrink-0 items-center gap-2 border-b px-4 py-2">
          <nav className="text-muted-foreground flex min-w-0 flex-1 items-center gap-1.5 text-sm">
            {projectId.startsWith("_") ? (
              <>
                <RootCrumbs before={onClose} section={{ label: t("nav.notes"), path: "/notes" }} />
                <span className="truncate">{t("scope.none")}</span>
              </>
            ) : (
              <>
                <RootCrumbs before={onClose} />
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navTo(`/projects/${projectId}`);
                  }}
                  className="hover:text-foreground truncate transition-colors"
                >
                  {projectName}
                </button>
                <ChevronRight className="size-3.5 shrink-0" />
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navTo(`/projects/${projectId}/notes`);
                  }}
                  className="hover:text-foreground shrink-0 transition-colors"
                >
                  {t("nt.tab")}
                </button>
              </>
            )}
            {folders.map((f, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: parts of a path, identified by their place
              <span key={i} className="flex min-w-0 items-center gap-1.5">
                <ChevronRight className="size-3.5 shrink-0 opacity-60" />
                <span className="truncate">{f}</span>
              </span>
            ))}
          </nav>
          <MadeBy by={makerOf(entries, path)} named className="text-xs" />
          {made && <SaveBadge state={saveState} />}
          <span className="flex items-center gap-0.5">
            {made && !projectId.startsWith("_") && (
              <>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title={t("tp.expand")}
                  aria-label={t("tp.expand")}
                  onClick={() => {
                    onClose();
                    navTo(noteUrl(projectId, path));
                  }}
                >
                  <Maximize2 />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title={t("tp.copyLink")}
                  aria-label={t("tp.copyLink")}
                  onClick={copyLink}
                >
                  <Link2 />
                </Button>
              </>
            )}
            {made && (
              <Button
                size="icon-sm"
                variant="ghost"
                title={t("tk.delete")}
                aria-label={t("tk.delete")}
                onClick={remove}
              >
                <Trash2 />
              </Button>
            )}
            <Button size="icon-sm" variant="ghost" title={t("tk.close")} aria-label={t("tk.close")} onClick={onClose}>
              <X />
            </Button>
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          <NoteEditor
            key={path}
            base={base}
            path={path}
            tick={tick}
            entries={entries}
            bodyFocus={bodyFocus}
            focusTitle={titleFocus}
            onTitleFocused={() => setTitleFocus(false)}
            fresh={fresh}
            onMade={(at) => {
              setMade(true);
              setPath(at);
              void loadEntries();
            }}
            onRename={rename}
            onDelete={remove}
            hideBar
            onStateChange={setSaveState}
          />
        </div>
      </motion.div>
    </motion.div>
  );
}

/* the title is the file name: edit it in place; Enter or leaving the field renames */
function TitleInput({
  value,
  autoFocus,
  onFocused,
  onRename,
  onEnter,
}: {
  value: string;
  autoFocus: boolean;
  onFocused: () => void;
  onRename: (name: string) => Promise<boolean>;
  onEnter: () => void;
}) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setV(value);
  }, [value]);
  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus();
      ref.current?.select();
      onFocused();
    }
  }, [autoFocus]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = async () => {
    const name = v.trim().replace(/\s+/g, " ");
    if (!name) {
      setV(value);
      return;
    }
    if (name !== value && !(await onRename(name))) setV(value);
  };
  return (
    <input
      ref={ref}
      value={v}
      maxLength={120}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
          e.preventDefault();
          onEnter();
        }
        if (e.key === "Escape") {
          setV(value);
          ref.current?.blur();
        }
      }}
      aria-label={t("nt.title")}
      placeholder={t("nt.untitled")}
      className="placeholder:text-muted-foreground/50 mb-4 w-full bg-transparent text-3xl leading-tight font-bold tracking-tight outline-none"
    />
  );
}
