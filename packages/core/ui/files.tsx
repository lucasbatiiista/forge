"use client";
/* A project's Files tab (src/projects/files.ts): what the user keeps with it, as a list whose folders open in place, or as
   thumbnails. Dropping, pasting or choosing saves; dragging orders and moves between folders; the right click (and "⋯")
   has the rest; deleting has Undo. A click shows the file over the page, with the arrows for the next one. The rest of the project's folder shows too (notes, tasks,
   intents, and the implementation folder when there is one), only to look at.
   The address says the folder or the file open: /projects/<id>/files/<path>. */
import { t } from "@forge/shared";
import {
  ArrowDownUp,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Cog,
  Download,
  ExternalLink,
  Eye,
  FileAudio,
  FileBox,
  File as FileIcon,
  FileImage,
  Files,
  FileText,
  FileVideo,
  Folder,
  FolderCode,
  FolderInput,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  FolderSymlink,
  HardDrive,
  History,
  LayoutGrid,
  List,
  ListChecks,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  Fragment,
  type HTMLAttributes,
  type DragEvent as ReactDrag,
  type MouseEvent as ReactMouse,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { isLoose } from "./areas";
import { navTo } from "./crumbs";
import { intentPath, NewIntent, useLive } from "./intents";
import { MadeBy, type Maker, MakerSelect, madeByIs } from "./made-by";
import { freeNote, openNote } from "./notes";
import { Switch } from "./profile";
import { type Project, ProjectImage } from "./projects";
import { CreateTask } from "./task-create";
import { type Board, MenuItem, openTask } from "./tasks";

type Entry = {
  path: string;
  kind: "file" | "folder";
  size: number;
  mtime: number;
  local?: true;
  title?: string;
  note?: string;
  task?: string;
  comment?: string;
  shownIn?: string; // the title of a note that shows it
  madeBy?: string | null; // the agent that created it; null: the user; without it, not known
};
export type Listing = {
  entries: Entry[];
  order: Record<string, string[]>;
  places: Entry[]; // the rest of the project's folder, and the implementation folder (src/projects/explorer.ts)
  roots: Record<string, string>; // where the two are on this machine ("" is the project's folder)
  manager: "explorer" | "finder" | "files" | null; // the system's, when it can be opened from here
  synced: boolean;
  syncMax: number;
};
/* what the grid and the viewer show */
type Item = {
  key: string;
  name: string;
  size: number;
  mtime: number;
  src: string;
  local?: boolean;
  path: string;
  madeBy?: string | null;
  about: string; // the title of what it is, or a place's own name on the disk
};

/* only what someone creates counts: not folders, nor what Forge keeps for itself */
export const isMadeBy = (maker: Maker | null, e: Entry) =>
  !maker || (e.kind === "file" && (!e.path.startsWith(":") || e.madeBy !== undefined) && madeByIs(maker, e.madeBy));

/* What is not kept in this tab but shown in it. Its paths start with ":", which a kept file cannot have. */
const isPlace = (path: string) => path.startsWith(":");
const isCode = (path: string) => /^:code(\/|$)/.test(path);
/* The page has two parts: the project's folder ("") and the implementation folder. In the first, what is kept here is the
   folder `files/`, which only the page calls ":files": its files have their own paths, without it. */
export const PROJECT = "";
export const CODE = ":code";
const KEPT = ":files";
const PLACES = [":notes", ":tasks", ":intents", ":activity", KEPT];
/* what they are called on the disk */
const REAL: Record<string, string> = {
  ":notes": "notes",
  ":tasks": "tasks",
  ":intents": "work",
  ":activity": "activity",
  [KEPT]: "files",
  ":notes/.attachments": ".attachments",
  ":tasks/comments": "comments",
};
/* Forge's own files: what is at the top of the project's folder (its settings, pulse, image) and the settings of its
   tasks. Shown only when asked for, the first ones among the project's files, where they are not kept. */
const isSystem = (path: string) => path.startsWith(":root/") || path === ":tasks/board.yaml";
/* how many files there are; the implementation folder is not counted */
export const countOf = (l: Listing, system: boolean) =>
  [...l.entries, ...l.places].filter((e) => e.kind === "file" && (system || !isSystem(e.path))).length;
export const shownIn = (l: Listing, system: boolean) =>
  system ? l : { ...l, places: l.places.filter((e) => !isSystem(e.path)) };
const PLACE_NAMES: Record<string, string> = {
  [KEPT]: "fl.place.files",
  ":notes": "nav.notes",
  ":tasks": "nav.tasks",
  ":intents": "nav.intents",
  ":activity": "fl.place.activity",
  ":code": "fl.place.code",
  ":notes/.attachments": "fl.place.images",
  ":tasks/comments": "fl.place.comments",
};
const PLACE_ICON: Record<string, typeof FileIcon> = {
  ":notes": NotebookPen,
  ":tasks": ListChecks,
  ":intents": Zap,
  ":activity": History,
  ":code": FolderCode,
  [PROJECT]: FolderKanban,
  [KEPT]: Files,
};
/* what is deleted from here: what is kept, a note, an image of theirs or a folder of them, a task, a comment. The rest goes with what it belongs to */
const isTask = (e: Entry) => !!e.task && /^:tasks\/[^/]+$/.test(e.path);
const canRemove = (e: Entry) =>
  !isPlace(e.path) || isTask(e) || !!e.comment || /^:notes\/([^.]|\.attachments\/.)/.test(e.path);
/* whether what is open in a folder, or inside the ones in it, may be this file */
const holds = (dir: string, p: string) =>
  dir ? (dir === KEPT ? !isPlace(p) || p.startsWith(":root/") : p.startsWith(`${dir}/`)) : !isCode(p);
export const labelOf = (e: Entry) => (PLACE_NAMES[e.path] ? t(PLACE_NAMES[e.path]!) : nameOf(e.path));
/* where a note, a task or an intent is worked on */
function ownerOf(projectId: string, e: Entry): { label: string; open: () => void } | undefined {
  const note = e.note ?? /^:notes\/([^.].*\.md)$/i.exec(e.path)?.[1];
  if (note) return { label: t("fl.openNote"), open: () => openNote(projectId, note) };
  if (e.task) return { label: t("fl.openTask"), open: () => openTask(projectId, e.task!) };
  const intent = /^:intents\/([^/]+)/.exec(e.path)?.[1];
  if (intent) return { label: t("fl.openIntent"), open: () => navTo(intentPath(projectId, intent)) };
}

const FILE_MAX = 500 * 1024 * 1024;
const TEXT_MAX = 500_000;
const DRAG = "application/x-forge-file";

/* how this person likes to see files, on this machine */
export type View = "list" | "grid";
export type Sort = "mine" | "recent" | "name";
type Zone = "before" | "after" | "into";
export const useView = () => useKept<View>("forge-files-view", ["list", "grid"]);
export const useSort = () => useKept<Sort>("forge-files-sort", ["mine", "recent", "name"]);
export const useSystem = () => {
  const [v, set] = useKept<"hidden" | "shown">("forge-files-system", ["hidden", "shown"]);
  return [v === "shown", (on: boolean) => set(on ? "shown" : "hidden")] as const;
};
function useKept<T extends string>(key: string, all: readonly T[]) {
  const [v, setV] = useState<T>(() => {
    const kept = localStorage.getItem(key) as T | null;
    return kept && all.includes(kept) ? kept : all[0]!;
  });
  const keep = (next: T) => {
    localStorage.setItem(key, next);
    setV(next);
  };
  return [v, keep] as const;
}

export const fileUrl = (projectId: string, path = "") =>
  isLoose(projectId)
    ? "/files"
    : `/projects/${projectId}/files${path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : ""}`;

const parentOf = (p: string) => p.split("/").slice(0, -1).join("/");
/* the same, as it is shown */
const homeOf = (p: string) => {
  if (p === CODE) return ":"; // in nothing
  const dir = parentOf(p) || (isPlace(p) ? PROJECT : KEPT);
  return dir === ":root" ? KEPT : dir;
};
const nameOf = (p: string) => p.split("/").at(-1)!;
const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
export const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

const KINDS = {
  image: /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i,
  video: /\.(mp4|webm|mov)$/i,
  audio: /\.(mp3|wav|ogg|m4a)$/i,
  pdf: /\.pdf$/i,
  text: /\.(txt|md|csv|json|ya?ml|toml|xml|html?|css|jsx?|tsx?|py|sh|log|ini|geojson|obj|mtl|gltf|jsonl|go|rs|java|kt|rb|php|c|cc|cpp|h|cs|swift|vue|svelte|astro|sql|prisma|graphql|env|lock|conf|bat|ps1|scss|less|mdx|[cm][jt]s)$|^\.?[^.]+$|^\.[^/]+$/i,
  model: /\.(glb|fbx|stl|blend|3ds|dae|ply|usdz?)$/i,
};
type Kind = keyof typeof KINDS | "other";
const kindOf = (path: string): Kind =>
  (Object.keys(KINDS) as (keyof typeof KINDS)[]).find((k) => KINDS[k].test(nameOf(path))) ?? "other";
export const isImage = (path: string) => kindOf(path) === "image";
/* v: the version shown, which the browser then keeps */
export const rawUrl = (projectId: string, path: string, v?: number) =>
  `/api/projects/${projectId}/files/raw?path=${encodeURIComponent(path)}${v ? `&v=${Math.round(v)}` : ""}`;
const KIND_ICON: Record<Kind, typeof FileIcon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  pdf: FileText,
  text: FileText,
  model: FileBox,
  other: FileIcon,
};

const sizeOf = (n: number, locale: string) => {
  const mb = n / 1024 / 1024;
  const f = (x: number, digits: number) => x.toLocaleString(locale, { maximumFractionDigits: digits });
  return mb >= 1 ? `${f(mb, 1)} MB` : `${f(Math.max(1, n / 1024), 0)} KB`;
};
const dateOf = (ms: number, locale: string) => {
  const d = new Date(ms);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", year });
};

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const env = await (await fetch(url, init)).json();
  if (env.ok) return env.data as T;
  const m: string = env.error?.message ?? "";
  throw new Error(
    env.error?.code === "exists"
      ? t("nt.err.exists")
      : m.includes("inside itself")
        ? t("nt.err.inside")
        : m.startsWith("a name")
          ? t("nt.err.name")
          : m || t("prj.failed"),
  );
}
const post = <T,>(url: string, body: unknown) =>
  call<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/* ---------- what is dropped: files, and folders with what they hold ---------- */

export type Incoming = { file: File; folder: string };
export async function dropped(data: DataTransfer): Promise<Incoming[]> {
  const loose = [...data.files].map((file) => ({ file, folder: "" }));
  /* read now: the list is emptied once the event ends */
  const entries = [...data.items].flatMap((i) => i.webkitGetAsEntry?.() ?? []);
  if (!entries.some((e) => e.isDirectory)) return loose;
  const out: Incoming[] = [];
  const read = async (e: FileSystemEntry, folder: string): Promise<void> => {
    if (e.name.startsWith(".")) return;
    if (e.isFile) {
      const file = await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no));
      out.push({ file, folder });
      return;
    }
    const reader = (e as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!some.length) break;
      for (const x of some) await read(x, inside(folder, e.name));
    }
  };
  for (const e of entries) await read(e, "");
  return out;
}

/* saves what was dropped, pasted or chosen, one at a time, saying how it goes */
export function useAddFiles(load: () => Promise<void>) {
  return useCallback(
    async (scope: string, incoming: Incoming[], into: string) => {
      const base = `/api/projects/${scope}/files`;
      const good = incoming.filter(({ file }) => {
        const why = file.size > FILE_MAX ? "fl.tooBig" : !file.size ? "fl.emptyFile" : null;
        if (why) toast.error(t(why, { name: file.name }));
        return !why;
      });
      if (!good.length) return [];
      const id = toast.loading(t("fl.saving", { i: 1, n: good.length, name: good[0]!.file.name }));
      const made = new Set<string>();
      const saved: string[] = [];
      for (const [i, { file, folder: sub }] of good.entries()) {
        toast.loading(t("fl.saving", { i: i + 1, n: good.length, name: file.name }), { id });
        const dir = sub ? inside(into, sub) : into;
        try {
          /* the folders of a dropped folder; one that already exists is where they go */
          const steps = sub ? sub.split("/").map((_, n, all) => inside(into, all.slice(0, n + 1).join("/"))) : [];
          for (const step of steps) {
            if (made.has(step)) continue;
            made.add(step);
            await post(`${base}/folder`, { path: step }).catch((e: Error) => {
              if (e.message !== t("nt.err.exists")) throw e;
            });
          }
          const where = `folder=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`;
          saved.push((await call<{ path: string }>(`${base}?${where}`, { method: "POST", body: file })).path);
        } catch (e) {
          toast.error(t("fl.failed", { name: file.name }), { description: (e as Error).message });
        }
      }
      await load();
      if (!saved.length) {
        toast.dismiss(id);
        return saved;
      }
      toast.success(
        saved.length > 1 ? t("fl.savedMany", { n: saved.length }) : t("fl.saved", { name: nameOf(saved[0]!) }),
        { id },
      );
      return saved;
    },
    [load],
  );
}

/* a copied picture always comes as "image.png": say what it is and when */
export function pasted(list: File[]): Incoming[] {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const now = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  return list.map((f) => ({
    folder: "",
    file: /^image\.\w+$/.test(f.name)
      ? new File([f], `${t("fl.pasted")}-${now}.${f.name.split(".").at(-1)}`, { type: f.type })
      : f,
  }));
}

/* ---------- the tab, and a project's part of the page with all of them (global-files.tsx) ---------- */

export type Drag = { scope: string; entry: Entry };
/* what the page with every project shares with each of its parts */
export type Shared = {
  scope: Project;
  part: string; // the project's folder, or the implementation folder
  system: boolean; // Forge's own files show too
  listing: Listing;
  reload: () => Promise<void>;
  q: string;
  setQ: (q: string) => void;
  maker: Maker | null;
  view: View;
  sort: Sort;
  setSort: (s: Sort) => void;
  drag: Drag | null;
  setDrag: (d: Drag | null) => void;
  others: Project[]; // where else an item can go
  closed: boolean;
  onToggle: () => void;
};

export function FilesView({
  projectId,
  path: address = "",
  tick,
  locale,
  shared,
}: {
  projectId: string;
  path?: string;
  tick: unknown;
  locale: string;
  shared?: Shared;
}) {
  const base = `/api/projects/${projectId}/files`;
  const own = useLive<Listing>(shared ? null : base, tick);
  const data = shared?.listing ?? own.data;
  const load = shared?.reload ?? own.load;
  const [ownQ, setOwnQ] = useState("");
  const [q, setQ] = shared ? [shared.q, shared.setQ] : [ownQ, setOwnQ];
  const [ownMaker, setMaker] = useState<Maker | null>(null);
  const maker = shared ? shared.maker : ownMaker;
  const [local, setLocal] = useState(""); // among other projects, what is open is not in the address
  const start = shared?.part ?? PROJECT;
  const path = shared ? local || start : address;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [naming, setNaming] = useState(false); // a new folder
  const [ownView, setView] = useView();
  const [ownSort, setOwnSort] = useSort();
  const view = shared?.view ?? ownView;
  const [ownSystem, setSystem] = useSystem();
  const system = shared?.system ?? ownSystem;
  const [sort, setSort] = shared ? [shared.sort, shared.setSort] : [ownSort, setOwnSort];
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set([KEPT])); // folders open inside the list
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [ownDrag, setOwnDrag] = useState<Drag | null>(null);
  const [drag, setDrag] = shared ? [shared.drag, shared.setDrag] : [ownDrag, setOwnDrag];
  const [landing, setLanding] = useState(false); // something would land in this project, at the top
  const [target, setTarget] = useState<{ path: string; zone: Zone } | null>(null); // where it would land
  const [over, setOver] = useState(false); // something of the system is being dragged over the page
  const [back, setBack] = useState<string | null>(null); // the folder a file was opened from, to go back to
  const picker = useRef<HTMLInputElement>(null);

  /* the implementation folder is read as its folders are opened */
  const [code, setCode] = useState<Record<string, Entry[]>>({});
  const read = useMemo(
    () => (data ? [...data.entries, ...data.places, ...Object.values(code).flat()] : []),
    [data, code],
  );
  const keptName = t(isLoose(projectId) ? "fl.tab" : "fl.place.files");
  const entries: Entry[] = [
    /* the one at the address opens anyway */
    ...read.filter((e) => system || !isSystem(e.path) || e.path === path),
    /* every project has the same places, also the ones with nothing in them yet */
    ...[...PLACES, CODE]
      .filter((p) => !(isLoose(projectId) && (p === ":intents" || p === CODE)) && !read.some((e) => e.path === p))
      .map((p): Entry => ({ path: p, kind: "folder", size: 0, mtime: 0, ...(p === KEPT ? { title: keptName } : {}) })),
  ];
  const at = entries.find((e) => e.path === path);
  const openPath = at?.kind === "file" ? path : null;
  /* a folder that is gone shows the nearest one that is there */
  let folder = openPath ? (back !== null && holds(back, path) ? back : homeOf(path)) : path;
  while (data && folder && !entries.some((e) => e.kind === "folder" && e.path === folder)) folder = homeOf(folder);
  const above = path.split("/").map((_, i, all) => all.slice(0, i + 1).join("/"));
  const toRead = [...(isCode(path) && at?.kind !== "file" ? above : above.slice(0, -1)), ...expanded].filter(
    (d) => isCode(d) && !code[d] && (d === ":code" || entries.some((e) => e.path === d && e.kind === "folder")),
  );
  const hasCode = !!data?.places.some((e) => e.path === ":code");
  const reading = hasCode && toRead.length > 0;
  const nextRead = reading ? toRead[0] : undefined;
  useEffect(() => {
    if (!nextRead) return;
    let here = true;
    call<{ entries: Entry[] }>(`${base}/code?dir=${encodeURIComponent(nextRead)}`)
      .catch((e) => {
        toast.error((e as Error).message);
        return { entries: [] };
      })
      .then((r) => here && setCode((was) => ({ ...was, [nextRead]: r.entries })));
    return () => {
      here = false;
    };
  }, [nextRead, base]);
  /* a folder already read may have changed since: it shows what it had while it is read again */
  useEffect(() => {
    if (!isCode(path) || !code[path]) return;
    let here = true;
    call<{ entries: Entry[] }>(`${base}/code?dir=${encodeURIComponent(path)}`)
      .then((r) => here && setCode((was) => ({ ...was, [path]: r.entries })))
      .catch(() => {});
    return () => {
      here = false;
    };
  }, [path, base]);
  const missing = !!data && !!path && !at && !reading;
  useEffect(() => {
    if (!missing) return;
    toast.info(t("fl.gone"));
    show(folder);
  }, [missing]);

  const go = (p: string) => {
    if (!openPath) setBack(folder);
    if (shared) setLocal(p);
    else navTo(fileUrl(projectId, p));
  };
  /* the same, without a step back to it */
  const show = (p: string) => {
    if (shared) return setLocal(p);
    history.replaceState(null, "", fileUrl(projectId, p));
    window.dispatchEvent(new PopStateEvent("popstate"));
  };

  const query = norm(q.trim());
  const finding = !!query || !!maker; // a list of what fits, from every folder
  const item = (e: Entry): Item => ({
    key: e.path,
    name: labelOf(e),
    about: e.title ?? REAL[e.path] ?? nameOf(e.path),
    size: e.size,
    mtime: e.mtime,
    src: `${base}/raw?path=${encodeURIComponent(e.path)}&v=${Math.round(e.mtime)}`,
    local: !!e.local && !!data?.synced,
    path: e.path,
    madeBy: e.madeBy,
  });
  /* the user's order; what was added after it was made comes first, the newest on top */
  const byName = (a: Entry, b: Entry) => labelOf(a).localeCompare(labelOf(b), locale, { numeric: true });
  const compare = (a: Entry, b: Entry) => {
    /* the project's own places first, always the same */
    const [p, k] = [PLACES.indexOf(a.path), PLACES.indexOf(b.path)];
    if (p !== k) return p < 0 ? 1 : k < 0 ? -1 : p - k;
    if (!finding && isPlace(a.path) !== isPlace(b.path)) return isPlace(a.path) ? 1 : -1; // Forge's own, last
    if (sort === "mine" && !finding) {
      const order = data?.order[parentOf(a.path)] ?? [];
      const [i, j] = [order.indexOf(nameOf(a.path)), order.indexOf(nameOf(b.path))];
      if (i !== j) return i - j;
    }
    return sort === "name" || a.kind === "folder" || (sort === "mine" && isPlace(a.path))
      ? byName(a, b)
      : b.mtime - a.mtime || byName(a, b);
  };
  const childrenOf = (dir: string, kind: Entry["kind"]) =>
    entries.filter((e) => e.kind === kind && homeOf(e.path) === dir).sort(compare);
  const found = (kind: Entry["kind"]) =>
    entries
      .filter(
        (e) =>
          e.kind === kind &&
          !isCode(e.path) &&
          !PLACES.includes(e.path) &&
          isMadeBy(maker, e) &&
          norm(`${labelOf(e)} ${e.title ?? ""}`).includes(query),
      )
      .sort(compare);
  const folders = finding ? found("folder") : childrenOf(folder, "folder");
  const files = (finding ? found("file") : childrenOf(folder, "file")).map(item);
  /* the list, with what is inside the folders opened in it */
  type Row = { entry: Entry; depth: number };
  const rowsIn = (dir: string, depth: number): Row[] => [
    ...childrenOf(dir, "folder").flatMap((entry) => [
      { entry, depth },
      ...(expanded.has(entry.path) ? rowsIn(entry.path, depth + 1) : []),
    ]),
    ...childrenOf(dir, "file").map((entry) => ({ entry, depth })),
  ];
  const rows: Row[] =
    view === "grid"
      ? []
      : finding
        ? [...folders, ...found("file")].map((entry) => ({ entry, depth: 0 }))
        : rowsIn(folder, 0);
  /* what is saved lands here: the places are not for that */
  const into = isPlace(folder) ? "" : folder;
  const canAdd = !isPlace(folder) || folder === KEPT;

  /* ---- writing ---- */

  const save = useAddFiles(load);
  const add = useCallback((incoming: Incoming[], into: string) => save(projectId, incoming, into), [save, projectId]);

  const move = async (from: string, to: string, order?: string[], fromProject = projectId, toProject = projectId) => {
    const same = fromProject === toProject;
    if (same && from === to && !order) return;
    try {
      if (same) await post(`${base}/move`, { from, to, order });
      else await post("/api/files/transfer", { fromProject, toProject, from, to, order });
      const top = shared?.others.concat(shared.scope).find((p) => p.id === toProject)?.name ?? keptName;
      if (!same || parentOf(from) !== parentOf(to))
        toast.success(t("fl.moved", { name: nameOf(from), folder: nameOf(parentOf(to)) || top }));
    } catch (e) {
      toast.error((e as Error).message);
    }
    await load();
  };
  const moveInto = ({ scope, entry }: Drag, dir: string) => {
    if (isPlace(dir) && dir !== KEPT) return;
    void move(entry.path, inside(dir === KEPT ? "" : dir, nameOf(entry.path)), undefined, scope);
  };
  const mine = (entry: Entry): Drag => ({ scope: projectId, entry });
  /* next to another item, in its folder: what is on screen becomes the user's order */
  const place = ({ scope, entry: e }: Drag, next: Entry, zone: "before" | "after") => {
    const dir = parentOf(next.path);
    const names = (["folder", "file"] as const).flatMap((kind) => {
      const list = childrenOf(homeOf(next.path), kind)
        .map((x) => x.path)
        .filter((p) => !isPlace(p) && (scope !== projectId || p !== e.path));
      const named = list.map(nameOf);
      if (kind === e.kind) named.splice(list.indexOf(next.path) + (zone === "after" ? 1 : 0), 0, nameOf(e.path));
      return named;
    });
    setSort("mine");
    void move(e.path, inside(dir, nameOf(e.path)), names, scope);
  };
  const step = (e: Entry, by: -1 | 1) => {
    if (finding) return;
    const list = childrenOf(homeOf(e.path), e.kind).filter((x) => !isPlace(x.path));
    const next = list[list.findIndex((x) => x.path === e.path) + by];
    if (next) place(mine(e), next, by < 0 ? "before" : "after");
  };

  /* where the dragged item would land over this one; null: nowhere */
  const zoneOf = (ev: ReactDrag, e: Entry): Zone | null => {
    if (!drag || (isPlace(e.path) && e.path !== KEPT)) return null;
    const { scope, entry: it } = drag;
    const here = scope === projectId;
    if (e.path === KEPT) return here && !parentOf(it.path) ? null : "into";
    if (here && (it.path === e.path || `${e.path}/`.startsWith(`${it.path}/`))) return null;
    const box = ev.currentTarget.getBoundingClientRect();
    const along =
      view === "list" || e.kind === "folder"
        ? (ev.clientY - box.top) / box.height
        : (ev.clientX - box.left) / box.width;
    if (e.kind === "folder") {
      if (it.kind === "folder" && !finding && along < 0.25) return "before";
      if (it.kind === "folder" && !finding && along > 0.75) return "after";
      return here && parentOf(it.path) === e.path ? null : "into";
    }
    return it.kind === "folder" || finding ? null : along < 0.5 ? "before" : "after";
  };
  const endDrag = () => {
    setDrag(null);
    setTarget(null);
  };
  /* what every item has, whatever the view: dragging, dropping, the menu and the keys */
  const handles = (e: Entry): Handles => ({
    zone: target?.path === e.path ? target.zone : undefined,
    dragged: drag?.scope === projectId && drag.entry.path === e.path,
    menuOpen: menu?.entry?.path === e.path,
    onMenu: (at) => setMenu(at && { ...at, entry: e }),
    props: {
      draggable: renaming !== e.path && !isPlace(e.path),
      onDragStart: (ev) => {
        ev.dataTransfer.setData(DRAG, e.path);
        ev.dataTransfer.effectAllowed = "move";
        setMenu(null);
        setDrag(mine(e));
      },
      onDragEnd: endDrag,
      onDragOver: (ev) => {
        if (!drag) return;
        const zone = zoneOf(ev, e);
        if (zone) ev.preventDefault();
        if (target?.path !== e.path || target.zone !== zone) setTarget(zone && { path: e.path, zone });
      },
      onDragLeave: (ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null))
          setTarget((was) => (was?.path === e.path ? null : was));
      },
      onDrop: (ev) => {
        const zone = zoneOf(ev, e);
        if (!drag || !zone) return;
        ev.preventDefault();
        ev.stopPropagation();
        setLanding(false);
        if (zone === "into") moveInto(drag, e.path);
        else place(drag, e, zone);
        endDrag();
      },
      onContextMenu: (ev) => {
        if ((ev.target as Element).closest("input")) return;
        ev.preventDefault();
        ev.stopPropagation();
        setMenu({ ...pointOf(ev), entry: e });
      },
      onKeyDown: (ev) => {
        if ((ev.target as Element).closest("input")) return;
        if (ev.key === "Delete" && canRemove(e)) void remove(e);
        else if (isPlace(e.path)) return;
        else if (ev.key === "F2") setRenaming(e.path);
        else if (ev.altKey && ev.key === "ArrowUp") step(e, -1);
        else if (ev.altKey && ev.key === "ArrowDown") step(e, 1);
        else return;
        ev.preventDefault();
      },
    },
  });
  const openFolder = (p: string) => {
    setQ("");
    setMaker(null);
    go(p);
  };
  const toggle = (p: string) => {
    /* read again each time it opens */
    if (isCode(p) && expanded.has(p))
      setCode((was) => Object.fromEntries(Object.entries(was).filter(([d]) => d !== p && !d.startsWith(`${p}/`))));
    setExpanded((was) => {
      const next = new Set(was);
      if (!next.delete(p)) next.add(p);
      return next;
    });
  };

  const remove = async (e: Entry) => {
    const p = e.path;
    const [api, note] = [`/api/projects/${projectId}`, p.startsWith(":notes/") ? p.slice(7) : null];
    try {
      let undo: () => Promise<unknown>;
      if (isTask(e)) {
        const task = (await call<Board>(`${api}/tasks`)).tasks.find((x) => x.id === e.task);
        if (!task) throw new Error(t("fl.gone"));
        await call(`${api}/tasks/${task.id}`, { method: "DELETE" });
        undo = () => post(`${api}/tasks`, { ...task });
      } else if (e.comment) {
        const all = `${api}/tasks/${e.task}/comments`;
        const gone = await call<object>(`${all}/${e.comment}`, { method: "DELETE" });
        undo = () => post(all, gone);
      } else {
        const at = note ? `${api}/notes` : base;
        const gone = await post<{ trash: string; path: string }>(`${at}/delete`, { path: note ?? p });
        undo = () => post(`${at}/restore`, gone);
      }
      if (openPath === p) show(folder);
      await load();
      toast(t("fl.deleted", { name: labelOf(e) }), {
        /* its place in the text stays, so that Undo brings it back */
        description: e.shownIn && t("fl.wasShownIn", { note: e.shownIn }),
        action: {
          label: t("toast.undo"),
          onClick: () => {
            undo().then(load, (e: Error) => toast.error(e.message));
          },
        },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const nameFolder = () => {
    setExpanded((was) => new Set(was).add(KEPT));
    setNaming(true);
  };
  const newFolder = async (name: string) => {
    setNaming(false);
    if (!name) return;
    try {
      await post(`${base}/folder`, { path: inside(into, name) });
    } catch (e) {
      toast.error((e as Error).message);
    }
    await load();
  };

  /* in the system's file manager: a folder open, a file selected in its own */
  const reveal = (p: string) =>
    data?.manager && (!isCode(p) || hasCode) && (p !== CODE || data.roots[CODE])
      ? () => void post(`${base}/reveal`, { path: p }).catch((e: Error) => toast.error(e.message))
      : undefined;
  const revealName = (kind: Entry["kind"]) =>
    t(kind === "folder" ? "fl.revealFolder" : "fl.revealFile", { app: t(`fl.app.${data?.manager ?? "files"}`) });

  /* what a place is filled with, from here */
  const [making, setMaking] = useState<{ intent: true } | { board: Board } | null>(null);
  const makerOf = (place: string): ItemMaker | undefined => {
    const m = makes(place);
    /* what is made shows, also in a folder that was closed */
    return m && { ...m, run: () => (setExpanded((was) => new Set(was).add(place)), m.run()) };
  };
  const makes = (place: string): ItemMaker | undefined => {
    if (place === KEPT) return { label: t("fl.add"), run: () => picker.current?.click() };
    if (place === ":intents") return { label: t("in.new"), run: () => setMaking({ intent: true }) };
    if (place === ":tasks")
      return {
        label: t("tc.title"),
        run: () =>
          void call<Board>(`/api/projects/${projectId}/tasks`).then(
            (board) => setMaking({ board }),
            (e: Error) => toast.error(e.message),
          ),
      };
    if (place === CODE && !hasCode)
      return { label: t("fl.chooseCode"), run: () => navTo(`/projects/${projectId}/settings`) };
    if (place === ":notes") return { label: t("nt.new"), run: newNote };
  };
  const newNote = () => {
    const notes = entries.flatMap((e) =>
      e.path.startsWith(":notes/")
        ? [{ path: e.path.slice(7), kind: "note" as const, mtime: e.mtime, title: e.title }]
        : [],
    );
    const note = freeNote(notes, "", t("nt.untitled"));
    openNote(projectId, note.path, note.title);
  };
  const isEmpty = (place: string) =>
    PLACES.includes(place) && !entries.some((e) => holds(place, e.path) && !isSystem(e.path));

  const closeMenu = useCallback(() => setMenu(null), []);

  /* dropping and pasting work on the whole page, not only on the grid */
  useEffect(() => {
    if (shared) return; // there, each part takes its own
    const ofSystem = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (ofSystem(e) && ++depth) setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (ofSystem(e) && --depth <= 0) {
        depth = 0;
        setOver(false);
      }
    };
    const keep = (e: DragEvent) => {
      if (ofSystem(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!ofSystem(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      void dropped(e.dataTransfer!).then((x) => add(x, into));
    };
    const paste = (e: ClipboardEvent) => {
      if ((e.target as Element | null)?.closest?.("input, textarea, [contenteditable=true]")) return;
      const list = [...(e.clipboardData?.files ?? [])];
      if (!list.length) return;
      e.preventDefault();
      void add(pasted(list), into);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", keep);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", keep);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [into, add, !shared]);

  if (!data) return null;
  const chainOf = (p: string) => [
    ...(isPlace(p) && !p.startsWith(":root/") ? [] : [KEPT]),
    ...p
      .split("/")
      .map((_, i, all) => all.slice(0, i + 1).join("/"))
      .filter((d) => d !== ":root"),
  ];
  const crumbs = folder ? chainOf(folder) : [];
  const labelAt = (p: string) =>
    labelOf(entries.find((e) => e.path === p) ?? { path: p, kind: "folder", size: 0, mtime: 0 });
  /* the folder of a search result, as it is called on screen */
  const whereIs = (p: string) => {
    const dir = homeOf(p);
    return dir && chainOf(dir).map(labelAt).join("/");
  };
  const allFolders = entries
    .filter((e) => e.kind === "folder" && !isPlace(e.path))
    .map((e) => e.path)
    .sort((a, b) => a.localeCompare(b));
  const rename = (p: string) => (name: string) => {
    setRenaming(null);
    if (name) void move(p, inside(parentOf(p), name));
  };
  /* the arrows follow what is on screen, or the open file's own folder */
  const listed = rows.filter((x) => x.entry.kind === "file").map((x) => item(x.entry));
  const near = [listed, files].find((l) => l.some((i) => i.key === openPath));
  const viewing = near ?? (openPath ? childrenOf(homeOf(openPath), "file").map(item) : []);
  const shown = openPath ? item(at!) : undefined; // hidden by the search, it still opens
  const owner = openPath ? ownerOf(projectId, at!) : undefined;
  const countIn = (dir: string) => entries.filter((e) => e.kind === "file" && holds(dir, e.path)).length;
  const chooser = (
    <input
      ref={picker}
      type="file"
      multiple
      hidden
      onChange={(e) => {
        const list = [...(e.target.files ?? [])].map((file) => ({ file, folder: "" }));
        e.target.value = "";
        void add(list, into);
      }}
    />
  );

  /* at the top, what is kept is a group among the places */
  const grouped = !folder && !finding;
  const showSystem = !isCode(folder) && <SystemSwitch value={system} onChange={setSystem} />;
  const namingRow = (
    <div className={cn(ROW, "h-12 not-last:border-b")}>
      <span className={cn("flex items-center gap-3", grouped ? "pl-12" : "pl-6")}>
        <Folder className="text-primary mx-1.5 size-5 shrink-0" />
        <NameInput value="" onDone={(name) => void newFolder(name)} label={t("nt.newFolder")} />
      </span>
    </div>
  );
  const tiles = (list: Entry[], named: boolean) =>
    (list.length > 0 || named) && (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
        {named && (
          <div className="bg-card flex items-center gap-2.5 rounded-xl border px-3 py-2.5">
            <Folder className="text-primary size-5 shrink-0" />
            <NameInput value="" onDone={(name) => void newFolder(name)} label={t("nt.newFolder")} />
          </div>
        )}
        {list.map((f) => (
          <FolderTile
            key={f.path}
            path={f.path}
            name={labelOf(f)}
            count={isCode(f.path) ? undefined : countIn(f.path)}
            onOpen={() => openFolder(f.path)}
            rename={renaming === f.path ? rename(f.path) : undefined}
            maker={finding ? undefined : makerOf(f.path)}
            handles={handles(f)}
          />
        ))}
      </div>
    );
  const thumbs = (list: Item[]) =>
    list.length > 0 && (
      <Grid>
        {list.map((i) => (
          <FileTile
            key={i.key}
            item={i}
            locale={locale}
            where={finding ? whereIs(i.path) : ""}
            onOpen={() => go(i.path)}
            rename={renaming === i.path ? rename(i.path) : undefined}
            handles={handles(entries.find((e) => e.path === i.path)!)}
          />
        ))}
      </Grid>
    );

  const trail = folder && folder !== CODE && (
    <>
      {!isCode(folder) && (
        <Crumb onClick={() => go(PROJECT)} onDrop={() => drag && moveInto(drag, KEPT)}>
          {t(isLoose(projectId) ? "fl.tab" : "fl.part.project")}
        </Crumb>
      )}
      {crumbs.map((c, i) => (
        <span key={c} className="flex min-w-0 items-center gap-1">
          {(i > 0 || !isCode(c)) && <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />}
          {i === crumbs.length - 1 ? (
            <span className="truncate px-1 font-medium">{labelAt(c)}</span>
          ) : (
            <Crumb onClick={() => go(c)} onDrop={() => drag && moveInto(drag, c)}>
              {labelAt(c)}
            </Crumb>
          )}
        </span>
      ))}
    </>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the right click on the empty part; its actions have buttons too
    <div
      data-scope={projectId}
      className={cn(
        shared ? "space-y-3 rounded-xl transition-shadow" : "min-h-[60vh] space-y-5",
        landing && "ring-primary/60 ring-2 ring-offset-8 ring-offset-background",
      )}
      {...(shared && {
        /* files of the system, or an item of another project, land at the top of this one */
        onDragOver: (e: ReactDrag) => {
          const taken = e.defaultPrevented; // by a row
          const fits = canAdd && (e.dataTransfer.types.includes("Files") || (drag && drag.scope !== projectId));
          if (fits) e.preventDefault();
          setLanding(!!fits && !taken);
        },
        onDragLeave: (e: ReactDrag) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLanding(false);
        },
        onDrop: (e: ReactDrag) => {
          setLanding(false);
          if (!canAdd) return; // the page asks where
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            e.stopPropagation();
            void dropped(e.dataTransfer).then((x) => add(x, into));
          } else if (drag && drag.scope !== projectId) {
            e.preventDefault();
            moveInto(drag, "");
            endDrag();
          }
        },
      })}
      onContextMenu={(e) => {
        if ((e.target as Element).closest("input, [role=dialog], [data-popover]")) return;
        e.preventDefault();
        if (canAdd || reveal(folder)) setMenu(pointOf(e));
      }}
    >
      {chooser}
      {shared && (
        <header className="flex items-center gap-2">
          <button
            type="button"
            onClick={shared.onToggle}
            aria-expanded={!shared.closed}
            className="group/head flex min-w-0 cursor-pointer items-center gap-2 text-sm"
          >
            <ChevronRight
              className={cn(
                "text-muted-foreground group-hover/head:text-foreground size-4 shrink-0 transition-transform",
                !shared.closed && "rotate-90",
              )}
            />
            <ProjectImage p={shared.scope} className="size-6 shrink-0 text-[0.6rem]" />
            <span className="truncate font-semibold">{shared.scope.name}</span>
            {start === PROJECT && (
              <span className="text-muted-foreground text-xs tabular-nums">{countOf(data, system)}</span>
            )}
          </button>
          {trail && !shared.closed && (
            <nav className="flex min-w-0 items-center gap-1 text-sm">
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
              {trail}
            </nav>
          )}
          {!isLoose(projectId) && (
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground ml-auto"
              onClick={() => navTo(fileUrl(projectId, start))}
            >
              {t("gn.openProject")}
              <ArrowRight />
            </Button>
          )}
        </header>
      )}
      {!shared && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Parts value={finding ? null : isCode(folder) ? CODE : PROJECT} onChange={openFolder} />
          {showSystem}
        </div>
      )}
      {!shared?.closed && (
        <>
          {!shared && (
            <div className="flex flex-wrap items-center gap-2">
              <nav className="flex min-w-0 flex-1 items-center gap-1 text-sm">
                {finding ? null : trail || <Where path={data.roots[folder]} />}
                {!finding && reveal(folder) && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    title={revealName("folder")}
                    aria-label={revealName("folder")}
                    onClick={reveal(folder)}
                  >
                    <FolderSymlink />
                  </Button>
                )}
              </nav>
              <SearchBox value={q} onChange={setQ} />
              <MakerSelect value={maker} onChange={setMaker} />
              <SortSelect value={sort} onChange={setSort} />
              <ViewToggle value={view} onChange={setView} />
              {canAdd && (
                <>
                  <Button size="sm" variant="outline" onClick={nameFolder}>
                    <FolderPlus />
                    {t("nt.newFolder")}
                  </Button>
                  <Button size="sm" onClick={() => picker.current?.click()}>
                    <Plus />
                    {t("fl.add")}
                  </Button>
                </>
              )}
              {!canAdd && !finding && !isCode(folder) && !isEmpty(folder) && makerOf(folder) && (
                <Button size="sm" onClick={makerOf(folder)!.run}>
                  <Plus />
                  {makerOf(folder)!.label}
                </Button>
              )}
            </div>
          )}

          {view === "list" ? (
            (rows.length > 0 || naming) && (
              <div className="bg-card overflow-hidden rounded-xl border">
                {!shared && (
                  <div className={cn(ROW, "text-muted-foreground h-9 border-b text-xs font-medium")}>
                    <span className="pl-1">{t("fl.col.name")}</span>
                    <span className="max-sm:hidden">{t("fl.col.date")}</span>
                    <span className="text-right">{t("fl.col.size")}</span>
                    <span />
                  </div>
                )}
                {naming && !grouped && namingRow}
                {rows.map(({ entry: e, depth }) => (
                  <Fragment key={e.path}>
                    <ListRow
                      entry={e}
                      item={item(e)}
                      depth={depth}
                      locale={locale}
                      where={finding ? whereIs(e.path) : ""}
                      count={e.kind === "folder" && !isCode(e.path) ? countIn(e.path) : undefined}
                      expanded={expanded.has(e.path)}
                      onToggle={e.kind === "folder" && !finding ? () => toggle(e.path) : undefined}
                      onOpen={() =>
                        e.kind === "file" ? go(e.path) : shared && !finding ? toggle(e.path) : openFolder(e.path)
                      }
                      rename={renaming === e.path ? rename(e.path) : undefined}
                      maker={finding ? undefined : makerOf(e.path)}
                      handles={handles(e)}
                    />
                    {naming && grouped && e.path === KEPT && namingRow}
                    {!finding && expanded.has(e.path) && isEmpty(e.path) && !(naming && e.path === KEPT) && (
                      <AddLine maker={makerOf(e.path)} place={e.path} className="pl-14 not-last:border-b" />
                    )}
                  </Fragment>
                ))}
              </div>
            )
          ) : (
            <>
              {tiles(grouped ? folders.filter((f) => f.path !== KEPT) : folders, naming && !grouped)}
              {grouped && (
                <h3 className="flex items-center gap-2 pt-1 text-sm font-medium">
                  <FolderIcon path={KEPT} className="size-4" />
                  {keptName}
                  <span className="text-muted-foreground text-xs font-normal tabular-nums">{countIn(KEPT)}</span>
                  {!isEmpty(KEPT) && <AddButton maker={makerOf(KEPT)} className="-my-1" />}
                </h3>
              )}
              {grouped && tiles(childrenOf(KEPT, "folder"), naming)}
              {thumbs(grouped ? childrenOf(KEPT, "file").map(item) : files)}
              {grouped && isEmpty(KEPT) && !naming && <AddTile maker={makerOf(KEPT)} place={KEPT} />}
            </>
          )}

          {!folders.length &&
            !files.length &&
            !naming &&
            (finding || folder) &&
            !reading &&
            (() => {
              const maker = finding ? undefined : makerOf(canAdd ? KEPT : folder);
              const place = canAdd ? KEPT : folder;
              if (finding)
                return <p className="text-muted-foreground py-12 text-center text-sm">{t("fl.noResults")}</p>;
              return view === "grid" ? (
                <AddTile maker={maker} place={place} />
              ) : (
                <div className="bg-card overflow-hidden rounded-xl border">
                  <AddLine maker={maker} place={place} className="pl-4" />
                </div>
              );
            })()}
        </>
      )}

      {typeof document !== "undefined" &&
        createPortal(
          <>
            <NewIntent
              open={!!making && "intent" in making}
              projectId={projectId}
              locale={locale}
              onClose={() => setMaking(null)}
            />
            {making && "board" in making && (
              <CreateTask
                projectId={projectId}
                board={making.board}
                column=""
                locale={locale}
                onClose={() => setMaking(null)}
                onCreated={load}
              />
            )}
            <FileMenu state={menu} onClose={closeMenu}>
              {menu?.entry && menu.entry.path !== KEPT ? (
                <EntryActions
                  entry={menu.entry}
                  folders={allFolders.filter(
                    (f) =>
                      f !== parentOf(menu.entry!.path) &&
                      (menu.entry!.kind === "file" || !`${f}/`.startsWith(`${menu.entry!.path}/`)),
                  )}
                  onOpen={() => (menu.entry!.kind === "folder" ? openFolder(menu.entry!.path) : go(menu.entry!.path))}
                  onDownload={() => saveAs(`${item(menu.entry!).src}&download`)}
                  onRename={() => setRenaming(menu.entry!.path)}
                  onMove={(dir) => moveInto(mine(menu.entry!), dir)}
                  owner={ownerOf(projectId, menu.entry)}
                  onReveal={reveal(menu.entry.path)}
                  revealName={revealName(menu.entry.kind)}
                  maker={makerOf(menu.entry.path)}
                  fixed={isPlace(menu.entry.path)}
                  top={keptName}
                  others={shared?.others ?? []}
                  onSend={(id) => void move(menu.entry!.path, nameOf(menu.entry!.path), undefined, projectId, id)}
                  onRemove={canRemove(menu.entry) ? () => void remove(menu.entry!) : undefined}
                />
              ) : (
                <>
                  {canAdd && (
                    <>
                      <MenuItem icon={<Plus />} onClick={() => picker.current?.click()}>
                        {t("fl.add")}
                      </MenuItem>
                      <MenuItem icon={<FolderPlus />} onClick={nameFolder}>
                        {t("nt.newFolder")}
                      </MenuItem>
                    </>
                  )}
                  {menu && reveal(menu.entry?.path ?? folder) && (
                    <MenuItem icon={<FolderSymlink />} onClick={reveal(menu.entry?.path ?? folder)!}>
                      {revealName("folder")}
                    </MenuItem>
                  )}
                </>
              )}
            </FileMenu>
            <AnimatePresence>
              {over && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.12 }}
                  className="bg-background/80 pointer-events-none fixed inset-0 z-[60] grid place-items-center p-6 backdrop-blur-sm"
                >
                  <div className="border-primary bg-primary/5 text-primary grid size-full place-items-center rounded-3xl border-2 border-dashed">
                    <span className="flex items-center gap-3 text-lg font-semibold">
                      <Upload className="size-6" />
                      {t("fl.drop", { folder: into ? nameOf(into) : keptName })}
                    </span>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            <AnimatePresence>
              {shown && (
                <Viewer
                  key="viewer"
                  item={shown}
                  items={viewing}
                  syncMax={data.syncMax}
                  locale={locale}
                  onShow={(i) => show(i.path)}
                  onClose={() => show(folder)}
                  onReveal={reveal(shown.path)}
                  revealName={revealName("file")}
                  onRemove={canRemove(at!) ? () => void remove(at!) : undefined}
                  owner={
                    owner && {
                      label: owner.label,
                      open: () => {
                        show(folder);
                        owner.open();
                      },
                    }
                  }
                />
              )}
            </AnimatePresence>
          </>,
          document.body,
        )}
    </div>
  );
}

/* ---------- pieces ---------- */

export function SearchBox({
  value,
  onChange,
  className,
  label = t("fl.search"),
}: {
  value: string;
  onChange: (q: string) => void;
  className?: string;
  label?: string;
}) {
  return (
    <label className="relative">
      <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onChange("")}
        placeholder={label}
        aria-label={label}
        className={cn(
          "placeholder:text-muted-foreground focus-visible:ring-ring/40 focus-visible:border-ring h-8 w-56 rounded-lg border bg-transparent pr-2 pl-8 text-sm outline-none focus-visible:ring-3",
          className,
        )}
      />
    </label>
  );
}

export function SortSelect({ value, onChange }: { value: Sort; onChange: (s: Sort) => void }) {
  return (
    <Select
      value={value}
      onChange={(v) => onChange(v as Sort)}
      ariaLabel={t("fl.sort")}
      options={(["mine", "recent", "name"] as const).map((v) => ({ value: v, label: t(`fl.sort.${v}`) }))}
      triggerClassName="text-muted-foreground hover:text-foreground hover:bg-muted flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm transition-colors"
      trigger={
        <>
          <ArrowDownUp className="size-3.5" />
          {t(`fl.sort.${value}`)}
        </>
      }
    />
  );
}

/* the project's folder, and the one the intents are implemented in: two different places on the disk */
export function Parts({
  value,
  onChange,
}: {
  value: string | null; // null: a search
  onChange: (part: string) => void;
}) {
  return (
    <div role="group" aria-label={t("fl.parts")} className="bg-muted inline-flex rounded-xl p-1">
      {[PROJECT, CODE].map((c) => {
        const Icon = PLACE_ICON[c]!;
        return (
          <button
            key={c}
            type="button"
            aria-pressed={value === c}
            onClick={() => onChange(c)}
            className={cn(
              "focus-visible:ring-ring/40 flex h-8 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-3",
              value === c ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className={cn("size-4", value === c && "text-primary")} />
            {t(c === CODE ? "fl.place.code" : "fl.part.project")}
          </button>
        );
      })}
    </div>
  );
}
/* Forge's own files show only when asked for */
export function SystemSwitch({ value, onChange }: { value: boolean; onChange: (on: boolean) => void }) {
  return (
    <span className="text-muted-foreground flex items-center gap-2 text-sm">
      <button type="button" tabIndex={-1} onClick={() => onChange(!value)} className="cursor-pointer">
        {t("fl.showSystem")}
      </button>
      <Switch checked={value} onChange={onChange} label={t("fl.showSystem")} />
    </span>
  );
}
/* the real folder, on this machine */
const Where = ({ path }: { path?: string }) =>
  path ? (
    <span title={path} className="text-muted-foreground truncate font-mono text-xs">
      {path}
    </span>
  ) : null;

export function ViewToggle({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  return (
    <div role="group" aria-label={t("fl.view")} className="bg-muted flex h-8 items-center rounded-lg p-0.5">
      {(["list", "grid"] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          aria-label={t(`fl.view.${v}`)}
          title={t(`fl.view.${v}`)}
          onClick={() => onChange(v)}
          className={cn(
            "grid h-7 w-8 cursor-pointer place-items-center rounded-md transition-colors [&>svg]:size-4",
            value === v ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {v === "list" ? <List /> : <LayoutGrid />}
        </button>
      ))}
    </div>
  );
}

const Grid = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-4">{children}</div>
);

/* a folder of the path: goes to it, and takes what is dragged to it */
function Crumb({ onClick, onDrop, children }: { onClick: () => void; onDrop: () => void; children: ReactNode }) {
  const [on, setOn] = useState(false);
  const mine = (e: ReactDrag) => e.dataTransfer.types.includes(DRAG);
  return (
    <button
      type="button"
      onClick={onClick}
      onDragOver={(e) => {
        if (!mine(e)) return;
        e.preventDefault();
        setOn(true);
      }}
      onDragLeave={() => setOn(false)}
      onDrop={(e) => {
        setOn(false);
        if (!mine(e)) return;
        e.preventDefault();
        e.stopPropagation();
        onDrop();
      }}
      className={cn(
        "text-muted-foreground hover:text-foreground cursor-pointer truncate rounded-md px-1 transition-colors",
        on && "bg-primary/15 text-primary",
      )}
    >
      {children}
    </button>
  );
}

function NameInput({ value, onDone, label }: { value: string; onDone: (name: string) => void; label: string }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const end = (name: string) => {
    if (done.current) return;
    done.current = true;
    onDone(name.trim() === value ? "" : name.trim());
  };
  return (
    <input
      autoFocus
      value={v}
      aria-label={label}
      placeholder={label}
      maxLength={120}
      onFocus={(e) => {
        /* the name without its extension */
        const dot = value.lastIndexOf(".");
        e.target.setSelectionRange(0, dot > 0 ? dot : value.length);
      }}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => end(v)}
      onKeyDown={(e) => {
        if (e.key === "Enter") end(v);
        if (e.key === "Escape") end("");
      }}
      className="bg-background focus-visible:border-ring focus-visible:ring-ring/40 w-full min-w-0 rounded-md border px-1.5 py-0.5 text-sm outline-none focus-visible:ring-2"
    />
  );
}

type At = { x: number; y: number; end?: boolean };
type MenuState = At & { entry?: Entry };
type Handles = {
  zone?: Zone;
  dragged: boolean;
  menuOpen: boolean;
  onMenu: (at: At | null) => void;
  props: Pick<
    HTMLAttributes<HTMLElement>,
    "draggable" | "onDragStart" | "onDragEnd" | "onDragOver" | "onDragLeave" | "onDrop" | "onContextMenu" | "onKeyDown"
  >;
};

/* the pointer, or the item itself when the menu key asked for it */
const pointOf = (e: ReactMouse): At => {
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  const r = (e.target as Element).getBoundingClientRect();
  return { x: r.left + 24, y: r.top + r.height / 2 };
};

/* "⋯": the same menu as the right click */
function MoreButton({ handles, className }: { handles: Handles; className?: string }) {
  const wasOpen = useRef(false); // the click outside closes the menu before this button hears it
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={t("tp.more")}
      aria-haspopup="menu"
      aria-expanded={handles.menuOpen}
      onPointerDown={() => {
        wasOpen.current = handles.menuOpen;
      }}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        handles.onMenu(wasOpen.current ? null : { x: r.right, y: r.bottom, end: true });
        wasOpen.current = false;
      }}
      className={cn(
        "shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
        handles.menuOpen && "opacity-100",
        className,
      )}
    >
      <MoreHorizontal />
    </Button>
  );
}

function FileMenu({ state, onClose, children }: { state: MenuState | null; onClose: () => void; children: ReactNode }) {
  const at = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span ref={at} className="fixed size-0" style={{ left: state?.x, top: state?.y }} />
      <Popover
        key={state ? `${state.x},${state.y}` : "closed"}
        open={!!state}
        onClose={onClose}
        anchor={at}
        width={256}
        align={state?.end ? "end" : "start"}
        className="rounded-xl p-1"
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: choosing anything closes the menu */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the items are buttons, whose keys click */}
        <div
          onClick={(e) => (e.target as Element).closest("button") && onClose()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {children}
        </div>
      </Popover>
    </>
  );
}

const Key = ({ children }: { children: ReactNode }) => (
  <span className="text-muted-foreground ml-auto text-xs">{children}</span>
);

function EntryActions({
  entry,
  owner,
  onReveal,
  revealName,
  maker,
  fixed,
  top,
  folders,
  others,
  onSend,
  onOpen,
  onDownload,
  onRename,
  onMove,
  onRemove,
}: {
  entry: Entry;
  owner?: { label: string; open: () => void };
  onReveal?: () => void;
  revealName: string;
  maker?: ItemMaker;
  fixed: boolean; // only to look at here
  top: string; // what is outside every folder is called this
  folders: string[];
  others: Project[];
  onSend: (id: string) => void;
  onOpen: () => void;
  onDownload: () => void;
  onRename: () => void;
  onMove: (dir: string) => void;
  onRemove?: () => void;
}) {
  const inFolder = parentOf(entry.path) !== "";
  return (
    <>
      <MenuItem icon={entry.kind === "folder" ? <FolderOpen /> : <Eye />} onClick={onOpen}>
        {t("fl.open")}
      </MenuItem>
      {owner && (
        <MenuItem icon={<ExternalLink />} onClick={owner.open}>
          {owner.label}
        </MenuItem>
      )}
      {maker && (
        <MenuItem icon={<Plus />} onClick={maker.run}>
          {maker.label}
        </MenuItem>
      )}
      {onReveal && (
        <MenuItem icon={<FolderSymlink />} onClick={onReveal}>
          {revealName}
        </MenuItem>
      )}
      {!fixed && (
        <MenuItem icon={<Pencil />} onClick={onRename}>
          {t("nt.rename")}
          <Key>F2</Key>
        </MenuItem>
      )}
      {entry.kind === "file" && (
        <MenuItem icon={<Download />} onClick={onDownload}>
          {t("fl.download")}
        </MenuItem>
      )}
      {!fixed && (inFolder || folders.length > 0) && (
        <>
          <div className="text-muted-foreground px-2.5 pt-2 pb-1 text-xs font-semibold">{t("fl.moveTo")}</div>
          <div className="max-h-48 overflow-y-auto">
            {inFolder && (
              <MenuItem icon={<FolderInput />} onClick={() => onMove("")}>
                <span className="truncate">{top}</span>
              </MenuItem>
            )}
            {folders.map((f) => (
              <MenuItem key={f} icon={<Folder />} onClick={() => onMove(f)}>
                <span className="truncate">{f}</span>
              </MenuItem>
            ))}
          </div>
        </>
      )}
      {!fixed && others.length > 0 && (
        <>
          <div className="text-muted-foreground px-2.5 pt-2 pb-1 text-xs font-semibold">{t("fl.otherProject")}</div>
          <div className="max-h-48 overflow-y-auto">
            {others.map((p) => (
              <MenuItem
                key={p.id}
                icon={<ProjectImage p={p} className="size-4 rounded text-[0.45rem]" />}
                onClick={() => onSend(p.id)}
              >
                <span className="truncate">{p.name}</span>
              </MenuItem>
            ))}
          </div>
        </>
      )}
      {onRemove && (
        <>
          <div className="bg-border my-1 h-px" />
          <MenuItem icon={<Trash2 />} danger onClick={onRemove}>
            {t("tk.delete")}
            <Key>Del</Key>
          </MenuItem>
        </>
      )}
    </>
  );
}

/* the line that shows where the dragged item lands */
const DropLine = ({ zone, side }: { zone?: Zone; side?: boolean }) =>
  zone === "before" || zone === "after" ? (
    <span
      className={cn(
        "bg-primary pointer-events-none absolute z-10 rounded-full",
        side
          ? cn("inset-y-0 w-0.5", zone === "before" ? "-left-2.5" : "-right-2.5")
          : cn("inset-x-0 h-0.5", zone === "before" ? "-top-px" : "-bottom-px"),
      )}
    />
  ) : null;

const LocalOnly = ({ className }: { className?: string }) => (
  <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-md text-[0.68rem] font-medium", className)}>
    <HardDrive className="size-3" />
    {t("fl.localOnly")}
  </span>
);

const OfSystem = ({ className }: { className?: string }) => (
  <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-md text-[0.68rem] font-medium", className)}>
    <Cog className="size-3" />
    {t("fl.system")}
  </span>
);

/* a place of the project has its own icon; what is inside it, and what the user makes, is a folder */
function FolderIcon({ path, className }: { path: string; className?: string }) {
  const Icon = PLACE_ICON[path] ?? Folder;
  return (
    <Icon className={cn("size-5 shrink-0", isPlace(path) ? "text-muted-foreground" : "text-primary", className)} />
  );
}

/* ---- as a list ---- */

const ROW =
  "grid grid-cols-[minmax(0,1fr)_4.5rem_4rem] items-center gap-3 px-3 sm:grid-cols-[minmax(0,1fr)_7rem_5rem_4rem]";

function Thumb({ item }: { item: Item }) {
  const kind = kindOf(item.path);
  const Icon = KIND_ICON[kind];
  return (
    <span className="bg-muted grid size-8 shrink-0 place-items-center overflow-hidden rounded-md">
      {kind === "image" ? (
        <img
          src={item.src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ) : (
        <Icon className="text-muted-foreground size-4" />
      )}
    </span>
  );
}

function ListRow({
  entry,
  item,
  depth,
  locale,
  where,
  count,
  expanded,
  onToggle,
  onOpen,
  rename,
  maker,
  handles,
}: {
  entry: Entry;
  item: Item;
  depth: number;
  locale: string;
  where?: string;
  count?: number; // of a folder, when it is known
  expanded: boolean;
  onToggle?: () => void;
  onOpen: () => void;
  rename?: (name: string) => void;
  maker?: ItemMaker; // what it can be filled with
  handles: Handles;
}) {
  const isFolder = entry.kind === "folder";
  return (
    <div
      {...handles.props}
      data-path={entry.path}
      className={cn(
        ROW,
        "group hover:bg-muted/50 relative h-12 text-sm transition-colors not-last:border-b",
        handles.menuOpen && "bg-muted/50",
        handles.dragged && "opacity-40",
        handles.zone === "into" && "bg-primary/10 hover:bg-primary/10",
      )}
    >
      <DropLine zone={handles.zone} />
      <span className="flex h-full min-w-0 items-center" style={{ paddingLeft: `${depth * 1.5}rem` }}>
        {onToggle ? (
          <button
            type="button"
            aria-label={t(expanded ? "fl.collapse" : "fl.expand", { name: item.name })}
            aria-expanded={expanded}
            onClick={onToggle}
            className="text-muted-foreground hover:text-foreground grid size-6 shrink-0 cursor-pointer place-items-center rounded-md"
          >
            <ChevronRight className={cn("size-4 transition-transform", expanded && "rotate-90")} />
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
        {rename ? (
          <span className="flex min-w-0 flex-1 items-center gap-3">
            {isFolder ? <FolderIcon path={entry.path} className="mx-1.5" /> : <Thumb item={item} />}
            <NameInput value={item.name} onDone={rename} label={t("nt.rename")} />
          </span>
        ) : (
          <button
            type="button"
            onClick={onOpen}
            aria-label={item.name}
            className="focus-visible:ring-ring/40 flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-inset"
          >
            {isFolder ? <FolderIcon path={entry.path} className="mx-1.5" /> : <Thumb item={item} />}
            <span className="truncate font-medium" title={item.about}>
              {item.name}
            </span>
            {where && <span className="text-muted-foreground min-w-12 truncate text-xs">{where}</span>}
            <MadeBy by={item.madeBy} />
            {item.local && <LocalOnly className="text-muted-foreground" />}
            {isSystem(item.path) && <OfSystem className="text-muted-foreground" />}
          </button>
        )}
      </span>
      <span className="text-muted-foreground text-xs max-sm:hidden">{!isFolder && dateOf(item.mtime, locale)}</span>
      <span className="text-muted-foreground text-right text-xs tabular-nums">
        {!isFolder
          ? sizeOf(item.size, locale)
          : count !== undefined && t(count === 0 ? "fl.empty" : count === 1 ? "fl.countOne" : "fl.count", { n: count })}
      </span>
      <span className="flex items-center justify-end">
        <AddButton maker={maker} />
        <MoreButton handles={handles} />
      </span>
    </div>
  );
}

/* what a place is filled with: a discreet "+" on it, always, and the only line in it while it is empty */
type ItemMaker = { label: string; run: () => void };
const AddButton = ({ maker, className }: { maker?: ItemMaker; className?: string }) =>
  maker && (
    <Button
      size="icon-sm"
      variant="ghost"
      title={maker.label}
      aria-label={maker.label}
      onClick={maker.run}
      className={cn("text-muted-foreground/70 hover:text-foreground shrink-0", className)}
    >
      <Plus />
    </Button>
  );
const addText = (place: string, maker?: ItemMaker) =>
  place === KEPT
    ? t("fl.addOrDrop")
    : (maker?.label ?? t(place === ":activity" ? "fl.none.activity" : "nt.emptyFolder"));
const AddLine = ({ maker, place, className }: { maker?: ItemMaker; place: string; className?: string }) =>
  maker ? (
    <button
      type="button"
      onClick={maker.run}
      className={cn(
        "text-muted-foreground hover:text-foreground hover:bg-muted/50 focus-visible:ring-ring/40 flex h-10 w-full cursor-pointer items-center gap-2.5 text-sm transition-colors outline-none focus-visible:ring-3 focus-visible:ring-inset",
        className,
      )}
    >
      <Plus className="size-4" />
      {addText(place, maker)}
    </button>
  ) : (
    <p className={cn("text-muted-foreground flex h-10 items-center gap-2.5 text-sm", className)}>
      {place !== ":activity" && <FolderOpen className="size-4" />}
      {addText(place)}
    </p>
  );
const AddTile = ({ maker, place }: { maker?: ItemMaker; place: string }) => (
  <div className="w-fit max-w-full min-w-60 overflow-hidden rounded-xl border border-dashed">
    <AddLine maker={maker} place={place} className="px-3 whitespace-nowrap" />
  </div>
);

/* ---- as thumbnails ---- */

function FolderTile({
  path,
  name,
  count,
  onOpen,
  rename,
  maker,
  handles,
}: {
  path: string;
  name: string;
  count?: number;
  onOpen: () => void;
  rename?: (name: string) => void;
  maker?: ItemMaker;
  handles: Handles;
}) {
  return (
    <div
      {...handles.props}
      data-path={path}
      className={cn(
        "bg-card group hover:border-foreground/20 relative flex items-center rounded-xl border pr-1.5 transition-colors",
        handles.dragged && "opacity-40",
        handles.zone === "into" && "border-primary bg-primary/10",
      )}
    >
      <DropLine zone={handles.zone} />
      {rename ? (
        <span className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5">
          <FolderIcon path={path} />
          <NameInput value={nameOf(path)} onDone={rename} label={t("nt.rename")} />
        </span>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          aria-label={name}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2.5 pl-3 text-left text-sm"
        >
          <FolderIcon path={path} />
          <span className="truncate font-medium">{name}</span>
          <span className="text-muted-foreground ml-auto shrink-0 pr-1 text-xs tabular-nums">{count}</span>
        </button>
      )}
      <AddButton maker={maker} />
      <MoreButton handles={handles} />
    </div>
  );
}

function FileTile({
  item,
  locale,
  where,
  onOpen,
  rename,
  handles,
}: {
  item: Item;
  locale: string;
  where?: string; // its folder, when the search brings files of several
  onOpen: () => void;
  rename?: (name: string) => void;
  handles: Handles;
}) {
  const kind = kindOf(item.path);
  const Icon = KIND_ICON[kind];
  return (
    <div
      {...handles.props}
      data-path={item.path}
      className={cn("group relative min-w-0", handles.dragged && "opacity-40")}
    >
      <DropLine zone={handles.zone} side />
      <button
        type="button"
        onClick={onOpen}
        aria-label={item.name}
        className="bg-muted/50 hover:border-foreground/25 focus-visible:ring-ring/40 relative grid aspect-[4/3] w-full cursor-pointer place-items-center overflow-hidden rounded-xl border transition-colors outline-none focus-visible:ring-3"
      >
        {kind === "image" ? (
          <img
            src={item.src}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <span className="text-muted-foreground flex flex-col items-center gap-2">
            <Icon className="size-8" strokeWidth={1.5} />
            <span className="text-xs font-medium uppercase">{item.name.split(".").slice(1).at(-1)}</span>
          </span>
        )}
        {item.local && <LocalOnly className="bg-background/90 absolute bottom-2 left-2 px-1.5 py-0.5" />}
        {isSystem(item.path) && <OfSystem className="bg-background/90 absolute bottom-2 left-2 px-1.5 py-0.5" />}
      </button>
      <MoreButton handles={handles} className="bg-background dark:bg-background absolute top-1.5 right-1.5 border" />
      <div className="px-0.5 pt-1.5">
        {rename ? (
          <NameInput value={item.name} onDone={rename} label={t("nt.rename")} />
        ) : (
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <span className="truncate" title={item.about}>
              {item.name}
            </span>
            <MadeBy by={item.madeBy} />
          </p>
        )}
        <p className="text-muted-foreground truncate text-xs">
          {where && `${where} · `}
          {dateOf(item.mtime, locale)} · {sizeOf(item.size, locale)}
        </p>
      </div>
    </div>
  );
}

function saveAs(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  a.click();
}

/* ---------- a file over the page ---------- */

function Viewer({
  item,
  items,
  syncMax,
  locale,
  onShow,
  onClose,
  onRemove,
  onReveal,
  revealName,
  owner,
}: {
  item: Item;
  items: Item[];
  syncMax: number;
  locale: string;
  onShow: (i: Item) => void;
  onClose: () => void;
  onRemove?: () => void;
  onReveal?: () => void;
  revealName: string;
  owner?: { label: string; open: () => void }; // where it is worked on
}) {
  const box = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false); // a window over the page first; it can take all of it
  const i = items.findIndex((x) => x.key === item.key);
  const prev = items[i - 1];
  const next = i >= 0 ? items[i + 1] : undefined;
  const kind = kindOf(item.path);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return full ? setFull(false) : onClose();
      /* the player uses the arrows itself */
      if ((e.target as Element).closest?.("video, audio")) return;
      if (e.key === "ArrowLeft" && prev) onShow(prev);
      if (e.key === "ArrowRight" && next) onShow(next);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const arrow = (to: Item | undefined, side: "left" | "right") =>
    to && (
      <Button
        size="icon"
        variant="outline"
        aria-label={t(side === "left" ? "fl.prev" : "fl.next")}
        onClick={() => onShow(to)}
        className={cn("absolute top-1/2 z-10 -translate-y-1/2 rounded-full", side === "left" ? "left-4" : "right-4")}
      >
        {side === "left" ? <ChevronLeft /> : <ChevronRight />}
      </Button>
    );
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
    >
      <motion.div
        ref={box}
        role="dialog"
        aria-modal
        aria-label={item.name}
        tabIndex={-1}
        initial={{ scale: 0.97 }}
        animate={{ scale: 1 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className={cn(
          "bg-background flex flex-col overflow-hidden outline-none transition-[width,height,border-radius] duration-200 ease-out motion-reduce:transition-none",
          full
            ? "h-dvh w-screen rounded-none"
            : "h-[min(85dvh,56rem)] w-[min(72rem,calc(100vw-2rem))] rounded-2xl border shadow-2xl",
        )}
      >
        <header className="flex h-14 shrink-0 items-center gap-1 border-b px-4">
          <div className="min-w-0 flex-1 pr-3">
            <p className="truncate text-sm font-semibold">{item.name}</p>
            <p className="text-muted-foreground flex items-center gap-1.5 truncate text-xs">
              {dateOf(item.mtime, locale)} · {sizeOf(item.size, locale)}
              {item.local && ` · ${t("fl.localOnlyHint", { max: Math.round(syncMax / 1024 / 1024) })}`}
              <MadeBy by={item.madeBy} named className="ml-1" />
            </p>
          </div>
          {owner && (
            <Button size="sm" variant="outline" onClick={owner.open}>
              <ExternalLink />
              {owner.label}
            </Button>
          )}
          {onReveal && (
            <Button size="icon-sm" variant="ghost" title={revealName} aria-label={revealName} onClick={onReveal}>
              <FolderSymlink />
            </Button>
          )}
          {item.path && (
            <Button
              size="icon-sm"
              variant="ghost"
              title={t("fl.download")}
              aria-label={t("fl.download")}
              onClick={() => saveAs(`${item.src}&download`)}
            >
              <Download />
            </Button>
          )}
          {onRemove && (
            <Button
              size="icon-sm"
              variant="ghost"
              title={t("tk.delete")}
              aria-label={t("tk.delete")}
              onClick={onRemove}
            >
              <Trash2 />
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            title={t(full ? "fl.shrink" : "fl.fullScreen")}
            aria-label={t(full ? "fl.shrink" : "fl.fullScreen")}
            onClick={() => setFull(!full)}
          >
            {full ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button size="icon-sm" variant="ghost" title={t("fl.close")} aria-label={t("fl.close")} onClick={onClose}>
            <X />
          </Button>
        </header>
        <div className="bg-muted/30 relative min-h-0 flex-1">
          {arrow(prev, "left")}
          {arrow(next, "right")}
          <div key={item.key} className={cn("size-full", kind !== "pdf" && kind !== "text" && "p-4 sm:px-20 sm:py-6")}>
            {kind === "image" ? (
              <img src={item.src} alt={item.name} className="size-full object-scale-down" />
            ) : kind === "video" ? (
              // biome-ignore lint/a11y/useMediaCaption: the user's own video, which has no captions to offer
              <video src={item.src} controls className="size-full" />
            ) : kind === "audio" ? (
              <div className="grid size-full place-items-center">
                {/* biome-ignore lint/a11y/useMediaCaption: the user's own recording, which has no captions to offer */}
                <audio src={item.src} controls className="w-full max-w-xl" />
              </div>
            ) : kind === "pdf" ? (
              <iframe src={item.src} title={item.name} className="size-full" />
            ) : kind === "text" && item.size <= TEXT_MAX ? (
              <TextFile src={item.src} />
            ) : (
              <NoPreview item={item} kind={kind} />
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function NoPreview({ item, kind }: { item: Item; kind: Kind }) {
  const Icon = KIND_ICON[kind];
  return (
    <div className="text-muted-foreground flex size-full flex-col items-center justify-center gap-4 text-sm">
      <Icon className="size-14" strokeWidth={1.25} />
      {t("fl.noPreview")}
      <Button size="sm" onClick={() => saveAs(`${item.src}&download`)}>
        <Download />
        {t("fl.download")}
      </Button>
    </div>
  );
}

function TextFile({ src }: { src: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    fetch(src)
      .then((r) => r.text())
      .then((x) => here && setText(x.includes("\0") ? "" : x))
      .catch((e) => toast.error((e as Error).message));
    return () => {
      here = false;
    };
  }, [src]);
  return <pre className="size-full overflow-auto px-6 py-6 font-mono text-sm whitespace-pre-wrap sm:px-20">{text}</pre>;
}
