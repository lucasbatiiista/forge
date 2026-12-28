/* A project's own files (reference images, documents, models…), as they are, in real folders:
     projects/<id>/files/<folder>/<name>     (files/ and areas/<id>/files/ for those without a project)
   Nothing else is stored but the order the user gave each folder (.order.json, as in the notes): any program can open the folder, and a file put there by hand shows too. Names are checked so
   that a synced folder works on every machine, and links are never followed.
   Who saved a file, when an agent did, is in a hidden one beside it (`.<name>.made-by`), which moves with its folder.
   Sync goes through git, which keeps every version forever: a file above SYNC_MAX stays on this machine (left
   out by src/sync/sync.ts). Deleting moves to local/trash/files/<project>/<stamp>/, so it can be undone. */
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { logActivity } from "./activity.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { agentNow, madeByIn } from "./made-by.ts";
import { BAD, extOf, freeName, safeName, WINDOWS } from "./names.ts";
import { repointAll } from "./note-links.ts";
import { keepShown, type NoteOrder, readOrder, writeOrder } from "./notes.ts";
import { ProjectError, pulseFile } from "./projects.ts";

export const SYNC_MAX = 10 * 1024 * 1024;
export const FILE_MAX = 500 * 1024 * 1024;
const PART_MAX = 120;
const DEPTH_MAX = 8;
const LIST_MAX = 5000;

export type FileEntry = {
  path: string;
  kind: "file" | "folder";
  size: number;
  mtime: number;
  madeBy?: string | null; // the agent that saved it; null: the user, where it is known
  local?: true; // too big to sync: only on this machine
};

export { safeName };

export function filesDir(home: string, id: string): string {
  if (isLoose(id)) return join(looseRoot(home, id), "files");
  if (!existsSync(pulseFile(home, id))) throw new ProjectError("not-found", `no project "${id}"`); // checks the id too
  return join(home, "projects", id, "files");
}

const parentOf = (p: string) => p.split("/").slice(0, -1).join("/");

/* "a/b/c.png" → checked; "" is the top, where the caller allows it */
function clean(path: unknown, top = false): string {
  if (typeof path !== "string") throw new ProjectError("invalid", "a path is needed");
  if (top && !path) return "";
  const parts = path.split("/").map((p) => p.trim());
  if (parts.length > DEPTH_MAX) throw new ProjectError("invalid", "too many folders inside each other");
  for (const p of parts)
    if (!p || p.startsWith(".") || p.endsWith(".") || BAD.test(p) || p.length > PART_MAX || WINDOWS.test(p))
      throw new ProjectError("invalid", 'a name cannot be empty, start or end with a dot or use < > : " | ? * \\');
  return parts.join("/");
}

const isTaken = (at: string) => freeName(dirname(at), basename(at)) !== basename(at);

/* where a checked path is; null when it is not there, or is or passes through a link */
function placeOf(root: string, path: string): { at: string; kind: "file" | "folder" } | null {
  let at = root;
  let kind: "file" | "folder" = "folder";
  for (const part of path ? path.split("/") : []) {
    at = join(at, part);
    const s = lstatSync(at, { throwIfNoEntry: false });
    if (!s || (!s.isFile() && !s.isDirectory())) return null;
    kind = s.isFile() ? "file" : "folder";
  }
  return { at, kind };
}

/* the hidden file that says which agent saved the one at `at` */
const markOf = (at: string) => join(dirname(at), `.${basename(at)}.made-by`);
function markFile(at: string, agent: string | null) {
  if (agent) writeFileSync(markOf(at), `${agent}\n`);
  else rmSync(markOf(at), { force: true });
}
/* to where the file went; one left there by a file that is gone does not stay */
function moveMark(from: string, to: string) {
  if (existsSync(markOf(from))) renameSync(markOf(from), markOf(to));
  else rmSync(markOf(to), { force: true });
}
const markAt = (at: string) => (existsSync(markOf(at)) ? madeByIn(readFileSync(markOf(at), "utf8").trim()) : null);

function needFolder(root: string, folder: string) {
  if (placeOf(root, folder)?.kind !== "folder") throw new ProjectError("not-found", `no folder "${folder}"`);
}

export function walk(root: string): FileEntry[] {
  const out: FileEntry[] = [];
  const go = (dir: string, prefix: string, depth: number) => {
    if (depth > DEPTH_MAX || !existsSync(dir)) return;
    const names = readdirSync(dir);
    const marks = new Set(names.filter((n) => n.endsWith(".made-by")));
    for (const name of names) {
      if (name.startsWith(".") || out.length >= LIST_MAX) continue;
      const s = lstatSync(join(dir, name), { throwIfNoEntry: false });
      if (!s) continue; // removed meanwhile
      const path = prefix + name;
      if (s.isDirectory()) {
        out.push({ path, kind: "folder", size: 0, mtime: s.mtimeMs });
        go(join(dir, name), `${path}/`, depth + 1);
      } else if (s.isFile()) {
        const madeBy = marks.has(`.${name}.made-by`) ? markAt(join(dir, name)) : null;
        out.push({
          path,
          kind: "file",
          size: s.size,
          mtime: s.mtimeMs,
          ...(madeBy ? { madeBy } : {}),
          ...(s.size > SYNC_MAX ? { local: true as const } : {}),
        });
      }
    }
  };
  go(root, "", 1);
  return out;
}

/* everything there, and the order given to each folder ("" is the top; what is not in it was added later);
   `synced`: whether files travel to other machines at all */
export function listFiles(
  home: string,
  id: string,
): { entries: FileEntry[]; order: NoteOrder; synced: boolean; syncMax: number } {
  const root = filesDir(home, id);
  return { entries: walk(root), order: readOrder(root), synced: existsSync(join(home, ".git")), syncMax: SYNC_MAX };
}

/* what the sync leaves out, relative to the project's implementation folder */
export const tooBigToSync = (projectDir: string): string[] =>
  walk(join(projectDir, "files"))
    .filter((e) => e.local)
    .map((e) => `files/${e.path}`)
    .sort();

/* changes when a file or folder is added, changed, renamed or removed (live updates) */
export function filesSignature(projectDir: string): string {
  const root = join(projectDir, "files");
  const top = lstatSync(root, { throwIfNoEntry: false });
  if (!top) return "";
  const all = walk(root).map((e) => `${e.path}|${e.mtime}|${e.size}|${e.madeBy ?? ""}`);
  all.push(JSON.stringify(readOrder(root)));
  return `${all.length}:${top.mtimeMs}:${Bun.hash(all.join("\n")).toString(36)}`;
}

export function fileAt(home: string, id: string, path: unknown): { file: string; path: string } {
  const p = clean(path);
  const place = placeOf(filesDir(home, id), p);
  if (place?.kind !== "file") throw new ProjectError("not-found", `no file "${p}"`);
  return { file: place.at, path: p };
}

/* a kept file or folder, or null when it is not there; "" is the top */
export const keptAt = (home: string, id: string, path: unknown) =>
  placeOf(filesDir(home, id), clean(path, true))?.at ?? null;

/* Saves a file under a free name. It arrives whole in local/ first, so a broken upload never shows. */
export async function addFile(
  home: string,
  id: string,
  input: { folder?: unknown; name?: unknown; size?: number }, // size: what was announced, when it was
  body: AsyncIterable<Uint8Array> | null,
): Promise<{ path: string; size: number }> {
  const root = filesDir(home, id);
  const folder = clean(input.folder ?? "", true);
  if (typeof input.name !== "string" || !input.name.trim()) throw new ProjectError("invalid", "the file needs a name");
  const name = safeName(input.name);
  if (folder) needFolder(root, folder);
  const waiting = join(home, "local", "uploads");
  mkdirSync(waiting, { recursive: true });
  const tmp = join(waiting, crypto.randomUUID());
  let size = 0;
  try {
    /* not Bun's writer: it closes the file a little after `end`, and Windows does not move a folder with an open file */
    const out = await open(tmp, "wx");
    try {
      for await (const chunk of body ?? []) {
        size += chunk.byteLength;
        if (size > FILE_MAX) throw new ProjectError("invalid", "the file is over 500 MB");
        await out.writeFile(chunk);
      }
    } finally {
      await out.close();
    }
    if (!size) throw new ProjectError("invalid", "the file is empty");
    if (input.size && size !== input.size) throw new ProjectError("invalid", "the file did not arrive whole");
    const dir = join(root, folder);
    mkdirSync(dir, { recursive: true });
    const free = freeName(dir, name);
    renameSync(tmp, join(dir, free));
    markFile(join(dir, free), agentNow());
    const path = folder ? `${folder}/${free}` : free;
    logActivity(home, id, { kind: "file.added", ref: { path } });
    return { path, size };
  } finally {
    rmSync(tmp, { force: true });
  }
}

/* a copy of a file of this machine; the original stays where it is */
export async function copyIn(
  home: string,
  id: string,
  input: { source: string; folder?: unknown; name?: unknown },
): Promise<{ path: string; size: number }> {
  if (!lstatSync(input.source, { throwIfNoEntry: false })?.isFile())
    throw new ProjectError("not-found", `no file at "${input.source}"`);
  const name = input.name || basename(input.source);
  return addFile(home, id, { folder: input.folder, name }, createReadStream(input.source));
}

export function addFolder(home: string, id: string, input: { path?: unknown }): { path: string } {
  const root = filesDir(home, id);
  const p = clean(input.path);
  if (parentOf(p)) needFolder(root, parentOf(p));
  if (isTaken(join(root, p))) throw new ProjectError("exists", "something with this name already exists here");
  mkdirSync(join(root, p), { recursive: true });
  logActivity(home, id, { kind: "folder.created", ref: { path: p } });
  return { path: p };
}

/* the order of a folder's items, by name; an empty list goes back to none */
export function orderFiles(home: string, id: string, input: { dir?: unknown; order?: unknown }): { order: NoteOrder } {
  const root = filesDir(home, id);
  const dir = clean(input.dir ?? "", true);
  if (!Array.isArray(input.order) || input.order.some((x) => typeof x !== "string"))
    throw new ProjectError("invalid", "order must be a list of names");
  needFolder(root, dir);
  const there = new Set(existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []);
  const map = readOrder(root);
  map[dir] = (input.order as string[]).filter((n) => !n.startsWith(".") && there.has(n));
  return { order: writeOrder(root, map) };
}

/* the saved order follows a rename or a move */
function keepOrder(root: string, from: string, to: string) {
  const old = readOrder(root);
  if (!Object.keys(old).length) return;
  const map: NoteOrder = {};
  for (const [dir, names] of Object.entries(old)) {
    const at = dir === from ? to : dir.startsWith(`${from}/`) ? to + dir.slice(from.length) : dir;
    map[at] =
      dir !== parentOf(from)
        ? names
        : parentOf(to) === dir
          ? names.map((n) => (n === basename(from) ? basename(to) : n))
          : names.filter((n) => n !== basename(from));
  }
  writeOrder(root, map);
}

/* `order`: the names of the folder it lands in, when it lands in a place of it.
   rename or move, never over something that exists, never a folder into itself */
export function moveFile(
  home: string,
  id: string,
  input: { from?: unknown; to?: unknown; order?: unknown },
): { path: string } {
  const root = filesDir(home, id);
  const from = clean(input.from);
  const to = clean(input.to);
  const src = placeOf(root, from);
  if (!src) throw new ProjectError("not-found", "nothing to move");
  const dir = parentOf(to);
  const place = () => input.order !== undefined && orderFiles(home, id, { dir, order: input.order });
  if (from === to) {
    place();
    return { path: to };
  }
  if (src.kind === "folder" && `${to}/`.startsWith(`${from}/`))
    throw new ProjectError("invalid", "a folder cannot go inside itself");
  needFolder(root, dir);
  const dst = join(root, to);
  if (from.toLowerCase() === to.toLowerCase()) {
    /* a change of case only is the same file on some systems: it goes through another name */
    const tmp = join(dirname(src.at), `.${crypto.randomUUID()}`);
    renameSync(src.at, tmp);
    renameSync(tmp, dst);
  } else {
    if (isTaken(dst)) throw new ProjectError("exists", "something with this name already exists there");
    renameSync(src.at, dst);
  }
  if (src.kind === "file") moveMark(src.at, dst);
  keepOrder(root, from, to);
  /* the notes that show it, or something in it, follow */
  repointAll(join(dirname(root), "notes"), (f) =>
    f === from || f.startsWith(`${from}/`) ? to + f.slice(from.length) : f,
  );
  place();
  logActivity(home, id, {
    kind: `${src.kind}.${parentOf(from) === dir ? "renamed" : "moved"}`,
    ref: { path: to },
    from,
    to,
  });
  return { path: to };
}

/* to another project, or to none; both sides keep a trace */
export function transferFile(
  home: string,
  input: { fromProject?: unknown; toProject?: unknown; from?: unknown; to?: unknown; order?: unknown },
): { path: string } {
  const { fromProject, toProject } = input;
  if (typeof fromProject !== "string" || typeof toProject !== "string")
    throw new ProjectError("invalid", "source and destination projects are required");
  if (fromProject === toProject) return moveFile(home, fromProject, input);
  const root = filesDir(home, fromProject);
  const toRoot = filesDir(home, toProject);
  const from = clean(input.from);
  const to = clean(input.to);
  const src = placeOf(root, from);
  if (!src) throw new ProjectError("not-found", "nothing to move");
  if (parentOf(to)) needFolder(toRoot, parentOf(to));
  const dst = join(toRoot, to);
  if (isTaken(dst)) throw new ProjectError("exists", "something with this name already exists there");
  keepShown(home, fromProject, (f) =>
    f === from || f.startsWith(`${from}/`) ? (placeOf(root, f)?.kind === "file" ? join(root, f) : null) : null,
  );
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src.at, dst);
  if (src.kind === "file") moveMark(src.at, dst);
  /* the order inside a folder goes with it; its own place in the old one is dropped */
  const [old, next] = [readOrder(root), readOrder(toRoot)];
  for (const [dir, names] of Object.entries(old)) {
    if (dir === parentOf(from)) old[dir] = names.filter((n) => n !== basename(from));
    if (dir !== from && !dir.startsWith(`${from}/`)) continue;
    next[to + dir.slice(from.length)] = names;
    delete old[dir];
  }
  if (existsSync(root)) writeOrder(root, old);
  writeOrder(toRoot, next);
  if (input.order !== undefined) orderFiles(home, toProject, { dir: parentOf(to), order: input.order });
  const kind = `${src.kind}.moved` as const;
  logActivity(home, fromProject, { kind, ref: { path: from, project: toProject, way: "to" }, from, to });
  logActivity(home, toProject, { kind, ref: { path: to, project: fromProject, way: "from" }, from, to });
  return { path: to };
}

const trashOf = (home: string, id: string) => join(home, "local", "trash", "files", id);

export function deleteFile(home: string, id: string, input: { path?: unknown }): { trash: string; path: string } {
  const p = clean(input.path);
  const src = placeOf(filesDir(home, id), p);
  if (!src) throw new ProjectError("not-found", "nothing to delete");
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const dst = join(trashOf(home, id), stamp, p);
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src.at, dst);
  if (src.kind === "file") moveMark(src.at, dst);
  logActivity(home, id, { kind: `${src.kind}.deleted`, ref: { path: p } });
  return { trash: stamp, path: p };
}

export function restoreFile(home: string, id: string, input: { trash?: unknown; path?: unknown }): { path: string } {
  const root = filesDir(home, id);
  if (typeof input.trash !== "string" || !/^[a-z0-9]{6,20}$/.test(input.trash))
    throw new ProjectError("invalid", "nothing to restore");
  const p = clean(input.path);
  const src = placeOf(join(trashOf(home, id), input.trash), p);
  if (!src) throw new ProjectError("not-found", "nothing to restore");
  const dst = join(root, p);
  if (isTaken(dst)) throw new ProjectError("exists", "something with this name is there again");
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src.at, dst);
  if (src.kind === "file") moveMark(src.at, dst);
  logActivity(home, id, { kind: `${src.kind}.restored`, ref: { path: p } });
  return { path: p };
}

/* ---------- to the page ---------- */

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  pdf: "application/pdf",
};

/* A file can come from anywhere, so none may run as part of Forge: only known kinds are shown, an SVG without scripts,
   and everything else is text or a download. */
export function serveFile(
  file: string,
  { range, download, lasting }: { range: string | null; download: boolean; lasting: boolean }, // lasting: its address says which version it is
): Response {
  const known = TYPES[extOf(file).slice(1).toLowerCase()];
  const body = Bun.file(file);
  const headers: Record<string, string> = {
    "Content-Type": known ?? "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": lasting ? "private, max-age=31536000, immutable" : "private, no-cache",
    "Accept-Ranges": "bytes",
    "Last-Modified": new Date(body.lastModified).toUTCString(),
  };
  /* the browser's PDF viewer does not open in a sandbox; it runs apart from the page by itself */
  if (known !== "application/pdf")
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  if (download)
    headers["Content-Disposition"] =
      `attachment; filename*=UTF-8''${encodeURIComponent(basename(file)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
  /* a video asks for the part it plays */
  const m = /^bytes=(\d+)-(\d*)$/.exec(range ?? "");
  if (m) {
    const from = Number(m[1]);
    const to = Math.min(m[2] ? Number(m[2]) : body.size - 1, body.size - 1);
    if (from > to) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${body.size}` } });
    headers["Content-Range"] = `bytes ${from}-${to}/${body.size}`;
    return new Response(body.slice(from, to + 1), { status: 206, headers });
  }
  return new Response(body, { headers });
}
