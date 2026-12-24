/* A project's notes, in Forge's own open format: plain markdown files in real folders,
     projects/<id>/notes/<folder>/<name>.md
   The file is called like the note, in kebab-case ("ideias-do-mapa.md"), and the title as the user wrote it is the
   `title` of its frontmatter; a file without one is called by its name. Folders are real directories, as named. Any
   editor can open the folder. Paths are relative to notes/, with "/" between parts, and checked part by part (no "..", no hidden
   files, no characters other systems refuse), so a synced folder works on every machine.
   Deleting moves the note or folder to local/trash/notes/<project>/<stamp>/ (never synced), and restore brings it
   back, so a delete can be undone. */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { logActivity } from "./activity.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { agentNow, madeByIn } from "./made-by.ts";
import { extOf, freeName as freeFile, freeSlug, isCalled, slugOf } from "./names.ts";
import { depthOf, filesIn, notesUnder, repoint, repointAll, rewrite } from "./note-links.ts";
import { isoNow, ProjectError, pulseFile } from "./projects.ts";

export type NoteEntry = { path: string; kind: "note" | "folder"; mtime: number; title?: string; madeBy?: string }; // title, madeBy: a note's
export type NoteFile = { path: string; title: string; body: string; mtime: number; madeBy: string | null };
export type NoteHit = { path: string; title: string; line: number; snippet: string; inTitle: boolean };

const PART_MAX = 120;
const DEPTH_MAX = 8;
const BODY_MAX = 500_000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused in file names on purpose
const BAD = /[<>:"|?*\\\u0000-\u001f]/;

function notesDir(home: string, id: string): string {
  if (isLoose(id)) return join(looseRoot(home, id), "notes");
  const file = pulseFile(home, id); // validates the project id
  if (!existsSync(file)) throw new ProjectError("not-found", `no project "${id}"`);
  return join(home, "projects", id, "notes");
}

/* "a/b/c.md" → checked parts; a note ends in .md, a folder does not */
function clean(path: unknown, kind: "note" | "folder"): string {
  if (typeof path !== "string") throw new ProjectError("invalid", "a path is needed");
  const parts = path.split("/").map((p) => p.trim());
  if (!parts.length || parts.length > DEPTH_MAX) throw new ProjectError("invalid", "invalid path");
  for (const p of parts) {
    /* Windows refuses names ending in a dot */
    if (!p || p.startsWith(".") || BAD.test(p) || p.length > PART_MAX || p.replace(/\.md$/i, "").endsWith(".")) {
      throw new ProjectError("invalid", 'a name cannot be empty, start with a dot or use < > : " | ? * \\');
    }
  }
  const last = parts.at(-1)!;
  if (kind === "note" && (!/\.md$/i.test(last) || last.length <= 3))
    throw new ProjectError("invalid", "a note is a .md file");
  if (kind === "folder" && /\.md$/i.test(last)) throw new ProjectError("invalid", "a folder name cannot end in .md");
  return parts.join("/");
}

/* ---------- the title, in the file ---------- */

const HEAD = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const stemOf = (p: string) => p.split("/").at(-1)!.replace(/\.md$/i, "");
/* the frontmatter is Forge's to keep only when it has a title: other text between "---" is the user's */
function partsOf(text: string): { head: string; title: string | null; madeBy: string | null; body: string } {
  const none = { head: "", title: null, madeBy: null, body: text };
  const m = HEAD.exec(text);
  if (!m || !/^title:/m.test(m[1]!)) return none;
  try {
    const { title, made_by } = (Bun.YAML.parse(m[1]!) ?? {}) as { title?: unknown; made_by?: unknown };
    if (title === undefined || title === null || typeof title === "object") return none;
    return {
      head: m[0],
      title: String(title).trim() || null,
      madeBy: madeByIn(made_by),
      body: text.slice(m[0].length),
    };
  } catch {
    return none;
  }
}
function withTitle(text: string, title: string): string {
  const line = `title: ${JSON.stringify(title)}`;
  const { head, body } = partsOf(text);
  if (head) return head.replace(/^title:.*$/m, () => line) + body;
  /* frontmatter of another program stays, with the title in it */
  const m = HEAD.exec(text);
  if (m)
    try {
      const keys = Bun.YAML.parse(m[1]!) as unknown;
      if (keys && typeof keys === "object" && !Array.isArray(keys))
        return text.replace(/^---\r?\n/, (x) => `${x}${line}\n`);
    } catch {
      /* only text between lines */
    }
  return `---\n${line}\n---\n${text}`;
}
function titleIn(raw: unknown): string {
  const title = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused on purpose
  if (!title || title.length > PART_MAX || /[\u0000-\u001f]/.test(title))
    throw new ProjectError("invalid", "a title cannot be empty");
  return title;
}
/* read again only when the file changed */
type Known = { at: string; title: string; madeBy: string | null };
const titles = new Map<string, Known>();
const titleAt = (file: string): string => knownOf(file).title;
function knownOf(file: string): Known {
  const { ctimeMs, mtimeMs, size } = statSync(file);
  const at = `${ctimeMs}:${mtimeMs}:${size}`;
  const kept = titles.get(file);
  if (kept?.at === at) return kept;
  const { title, madeBy } = partsOf(readFileSync(file, "utf8"));
  const now = { at, title: title ?? stemOf(file), madeBy };
  titles.set(file, now);
  return now;
}
const sameTitle = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/* the file for a note called `title` in a folder: a free name, unless another note there is already called that */
function fileFor(root: string, dir: string, title: string, own = ""): string {
  const folder = join(root, dir);
  for (const name of existsSync(folder) ? readdirSync(folder) : [])
    if (/\.md$/i.test(name) && name !== own && !name.startsWith(".") && sameTitle(titleAt(join(folder, name)), title))
      throw new ProjectError("exists", "a note with this name already exists here");
  const slug = slugOf(title) || "note";
  if (own && isCalled(own, slug)) return own;
  return freeSlug(folder, slug, ".md");
}
/* a link from before the names were in kebab-case still finds its note */
function found(root: string, p: string): string {
  if (existsSync(join(root, p))) return p;
  const now = [...p.split("/").slice(0, -1), `${slugOf(stemOf(p)) || "note"}.md`].join("/");
  return existsSync(join(root, now)) ? now : p;
}

/* Notes from when the file name was the title: once, when Forge starts. Nothing in them changes but the title written
   inside, nor their dates; in order, so two machines that do it on their own come to the same names. */
export function nameOldNotes(home: string, ids: string[]): void {
  for (const id of ids)
    try {
      const root = notesDir(home, id);
      const order = readOrder(root);
      let ordered = false;
      for (const p of notesUnder(root).sort()) {
        const file = join(root, p);
        const [dir, name, stem] = [dirOf(p), baseOf(p), stemOf(p)];
        if (stem === slugOf(stem, PART_MAX) && name.endsWith(".md")) continue;
        const text = readFileSync(file, "utf8");
        if (partsOf(text).title === null) rewrite(file, withTitle(text, stem));
        const now = freeSlug(join(root, dir), slugOf(titleAt(file)) || "note", ".md");
        renameSync(file, join(root, dir, now));
        if (!order[dir]?.includes(name)) continue;
        order[dir] = order[dir]!.map((n) => (n === name ? now : n));
        ordered = true;
      }
      if (ordered) writeOrder(root, order);
    } catch (e) {
      console.error(`notes of ${id}: ${(e as Error).message}`);
    }
}

export type NoteOrder = Record<string, string[]>;
const ORDER_FILE = ".order.json";
const dirOf = (p: string) => p.split("/").slice(0, -1).join("/");
const baseOf = (p: string) => p.split("/").at(-1)!;

export function readOrder(root: string): NoteOrder {
  const file = join(root, ORDER_FILE);
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: NoteOrder = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        const names = [...new Set(v.filter((x): x is string => typeof x === "string" && !!x && !x.includes("/")))];
        if (names.length) out[k] = names;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeOrder(root: string, map: NoteOrder): NoteOrder {
  const cleanMap: NoteOrder = {};
  for (const [k, v] of Object.entries(map)) {
    const names = [...new Set(v.filter((x) => typeof x === "string" && !!x && !x.includes("/")))];
    if (names.length) cleanMap[k] = names;
  }
  const file = join(root, ORDER_FILE);
  if (!Object.keys(cleanMap).length) {
    if (existsSync(file)) rmSync(file, { force: true });
    return {};
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(file, `${JSON.stringify(cleanMap, null, 2)}\n`);
  return cleanMap;
}

export function listNotes(home: string, id: string): { entries: NoteEntry[]; order: NoteOrder } {
  const root = notesDir(home, id);
  const entries: NoteEntry[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > DEPTH_MAX || !existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const full = join(dir, name);
      const path = rel ? `${rel}/${name}` : name;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        entries.push({ path, kind: "folder", mtime: st.mtimeMs });
        walk(full, path, depth + 1);
      } else if (/\.md$/i.test(name)) {
        const { title, madeBy } = knownOf(full);
        entries.push({ path, kind: "note", mtime: st.mtimeMs, title, ...(madeBy ? { madeBy } : {}) });
      }
    }
  };
  walk(root, "", 1);
  return { entries, order: readOrder(root) };
}

export function reorderNotes(
  home: string,
  id: string,
  input: { dir?: unknown; order?: unknown },
): { order: NoteOrder } {
  const root = notesDir(home, id);
  const rawDir = typeof input.dir === "string" ? input.dir.trim() : "";
  const dir = rawDir ? clean(rawDir, "folder") : "";
  if (!Array.isArray(input.order) || input.order.some((x) => typeof x !== "string"))
    throw new ProjectError("invalid", "order must be a list of names");
  const folder = dir ? join(root, dir) : root;
  const existing = new Set(existsSync(folder) ? readdirSync(folder).filter((n) => !n.startsWith(".")) : []);
  const names = [...new Set((input.order as string[]).filter((n) => !n.includes("/") && existing.has(n)))];
  const map = readOrder(root);
  if (names.length) map[dir] = names;
  else delete map[dir];
  return { order: writeOrder(root, map) };
}

export function readNote(home: string, id: string, path: unknown): NoteFile {
  const root = notesDir(home, id);
  const p = found(root, clean(path, "note"));
  const file = join(root, p);
  if (!existsSync(file)) throw new ProjectError("not-found", "no such note");
  const { title, madeBy, body } = partsOf(readFileSync(file, "utf8"));
  return { path: p, title: title ?? stemOf(p), body, madeBy, mtime: statSync(file).mtimeMs };
}

/* create, in the folder of `path`, called `title` or else like the path's last part (fails when a note there already is);
   the path it gets is in the answer */
export function createNote(
  home: string,
  id: string,
  input: { path?: unknown; title?: unknown; body?: unknown },
): NoteFile {
  const root = notesDir(home, id);
  const asked = clean(input.path, "note");
  const title = titleIn(input.title ?? stemOf(asked));
  const p = [dirOf(asked), fileFor(root, dirOf(asked), title)].filter(Boolean).join("/");
  const file = join(root, p);
  const body = typeof input.body === "string" ? input.body : "";
  if (body.length > BODY_MAX) throw new ProjectError("invalid", "the note is too long");
  mkdirSync(dirname(file), { recursive: true });
  const madeBy = agentNow();
  const text = withTitle(body, title);
  /* in the lines on top, which a save, a rename and a move keep */
  writeFileSync(file, madeBy ? text.replace(/^title:.*$/m, (x) => `${x}\nmade_by: ${JSON.stringify(madeBy)}`) : text);
  logActivity(home, id, { kind: "note.created", ref: { path: p, title } });
  return { path: p, title, body, madeBy, mtime: statSync(file).mtimeMs };
}

/* save; `base` is the mtime the page read, so a change made elsewhere is never overwritten silently (409 stale) */
export function saveNote(
  home: string,
  id: string,
  input: { path?: unknown; body?: unknown; base?: unknown },
): { path: string; mtime: number } {
  const root = notesDir(home, id);
  const p = found(root, clean(input.path, "note"));
  const file = join(root, p);
  if (typeof input.body !== "string") throw new ProjectError("invalid", "a body is needed");
  if (input.body.length > BODY_MAX) throw new ProjectError("invalid", "the note is too long");
  if (!existsSync(file)) throw new ProjectError("not-found", "no such note");
  if (typeof input.base === "number" && Math.abs(statSync(file).mtimeMs - input.base) > 1)
    throw new ProjectError("stale", "the note changed elsewhere");
  const { head, body: old } = partsOf(readFileSync(file, "utf8"));
  writeFileSync(file, head + input.body);
  if (old !== input.body) logActivity(home, id, { kind: "note.edited", ref: { path: p, title: titleAt(file) } });
  return { path: p, mtime: statSync(file).mtimeMs };
}

export function createFolder(home: string, id: string, input: { path?: unknown }): { path: string } {
  const p = clean(input.path, "folder");
  const dir = join(notesDir(home, id), p);
  if (existsSync(dir)) throw new ProjectError("exists", "a folder with this name already exists here");
  mkdirSync(dir, { recursive: true });
  logActivity(home, id, { kind: "folder.created", ref: { path: p } });
  return { path: p };
}

/* rename or move a note or a folder (never over something that exists, never a folder into itself). A note is renamed by
   its `title`, or by a `to` with another name; its file follows. The path it has now is in the answer */
export function moveNote(
  home: string,
  id: string,
  input: { from?: unknown; to?: unknown; title?: unknown; order?: unknown },
): { path: string } {
  const root = notesDir(home, id);
  const fromRaw = typeof input.from === "string" ? input.from : "";
  const kind = /\.md$/i.test(fromRaw) ? "note" : "folder";
  let renamedFrom = "";
  const asked = clean(input.from, kind);
  const from = kind === "note" ? found(root, asked) : asked;
  let to = clean(input.to, kind);
  if (kind === "note" && (input.title !== undefined || baseOf(to) !== baseOf(asked))) {
    if (!existsSync(join(root, from))) throw new ProjectError("not-found", "nothing to move");
    const [old, title] = [titleAt(join(root, from)), titleIn(input.title ?? stemOf(to))];
    const name = fileFor(root, dirOf(to), title, dirOf(to) === dirOf(from) ? baseOf(from) : "");
    to = [dirOf(to), name].filter(Boolean).join("/");
    if (title !== old) {
      const file = join(root, from);
      rewrite(file, withTitle(readFileSync(file, "utf8"), title));
      if (from === to) {
        /* the open pages see it: what they watch is the newest change */
        const now = new Date();
        utimesSync(dirname(file), now, now);
        logActivity(home, id, { kind: "note.renamed", ref: { path: to, title }, from: old, to: title });
      }
    }
    renamedFrom = old;
  } else if (from !== asked) to = [dirOf(to), baseOf(from)].filter(Boolean).join("/");
  if (from === to) {
    if (Array.isArray(input.order)) reorderNotes(home, id, { dir: dirOf(to), order: input.order });
    return { path: to };
  }
  if (kind === "folder" && `${to}/`.startsWith(`${from}/`))
    throw new ProjectError("invalid", "a folder cannot go inside itself");
  const src = join(root, from),
    dst = join(root, to);
  if (!existsSync(src)) throw new ProjectError("not-found", "nothing to move");
  /* a change of case only (same file on some systems) goes through a temporary name */
  if (existsSync(dst) && from.toLowerCase() !== to.toLowerCase())
    throw new ProjectError("exists", "something with this name already exists there");
  mkdirSync(dirname(dst), { recursive: true });
  if (from.toLowerCase() === to.toLowerCase()) {
    const tmp = `${src}.~move`;
    renameSync(src, tmp);
    renameSync(tmp, dst);
  } else renameSync(src, dst);
  /* images are linked relative to the note: a note at another depth needs its links pointed again */
  const fix = (rel: string) => {
    const file = join(root, rel);
    const text = readFileSync(file, "utf8");
    const depth = depthOf(rel);
    const next = repoint(text, depth - depthOf(to) + depthOf(from), depth).replace(
      /\]\((?:\.\.\/)*\.attachments\//g,
      `](${"../".repeat(depth)}${ATTACH_DIR}/`,
    );
    if (next !== text) rewrite(file, next);
  };
  if (kind === "note") fix(to);
  else for (const e of listNotes(home, id).entries) if (e.kind === "note" && e.path.startsWith(`${to}/`)) fix(e.path);
  /* keep saved folder ordering aligned with the rename/move */
  const map = readOrder(root);
  const oldDir = dirOf(from),
    newDir = dirOf(to);
  const oldName = baseOf(from),
    newName = baseOf(to);
  let orderDirty = false;
  if (oldDir === newDir && map[oldDir]) {
    map[oldDir] = map[oldDir]!.map((n) => (n === oldName ? newName : n));
    orderDirty = true;
  } else {
    if (map[oldDir]) {
      map[oldDir] = map[oldDir]!.filter((n) => n !== oldName);
      orderDirty = true;
    }
    if (map[newDir] && !Array.isArray(input.order)) {
      map[newDir] = [...map[newDir]!.filter((n) => n !== newName), newName];
      orderDirty = true;
    }
  }
  if (kind === "folder") {
    const nextMap: NoteOrder = {};
    for (const [k, v] of Object.entries(map)) {
      if (k === from) {
        nextMap[to] = v;
        orderDirty = true;
      } else if (k.startsWith(`${from}/`)) {
        nextMap[to + k.slice(from.length)] = v;
        orderDirty = true;
      } else nextMap[k] = v;
    }
    if (orderDirty) writeOrder(root, nextMap);
  } else if (orderDirty) {
    writeOrder(root, map);
  }
  if (Array.isArray(input.order)) reorderNotes(home, id, { dir: newDir, order: input.order });
  logActivity(home, id, {
    kind: `${kind}.${dirOf(from) === dirOf(to) ? "renamed" : "moved"}`,
    ref: { path: to, ...(kind === "note" ? { title: titleAt(dst) } : {}) },
    from: renamedFrom && dirOf(from) === dirOf(to) ? renamedFrom : from,
    to,
  });
  return { path: to };
}

/* move a note or folder across projects (including standalone _general), carrying any referenced .attachments/ images; the
   files of the project it shows are copied to the other one, since both may use them */
export function transferNote(
  home: string,
  input: { fromProject?: unknown; toProject?: unknown; from?: unknown; to?: unknown; order?: unknown },
): { path: string } {
  if (typeof input.fromProject !== "string" || typeof input.toProject !== "string")
    throw new ProjectError("invalid", "source and destination projects are required");
  if (input.fromProject === input.toProject)
    return moveNote(home, input.fromProject, { from: input.from, to: input.to, order: input.order });
  const fromRoot = notesDir(home, input.fromProject);
  const toRoot = notesDir(home, input.toProject);
  const fromRaw = typeof input.from === "string" ? input.from : "";
  const kind = /\.md$/i.test(fromRaw) ? "note" : "folder";
  const from = clean(input.from, kind),
    to = clean(input.to, kind);
  const src = join(fromRoot, from),
    dst = join(toRoot, to);
  if (!existsSync(src)) throw new ProjectError("not-found", "nothing to move");
  if (existsSync(dst)) throw new ProjectError("exists", "something with this name already exists there");

  /* collect markdown files inside the moved item so their .attachments/ images come along */
  const copyAttachmentsAndFix = (relInDst: string) => {
    const file = join(toRoot, relInDst);
    const text = readFileSync(file, "utf8");
    const imgRe = /\]\((?:\.\.\/)*\.attachments\/([a-z0-9][a-z0-9-]*\.(?:png|jpg|webp|gif))/g;
    for (const m of text.matchAll(imgRe)) {
      const name = m[1]!;
      const imgSrc = join(fromRoot, ATTACH_DIR, name);
      const imgDst = join(toRoot, ATTACH_DIR, name);
      if (existsSync(imgSrc) && !existsSync(imgDst)) {
        mkdirSync(join(toRoot, ATTACH_DIR), { recursive: true });
        copyFileSync(imgSrc, imgDst);
      }
    }
    const depth = depthOf(relInDst);
    const before = depth - depthOf(to) + depthOf(from);
    for (const f of filesIn(text, before)) if (!brought.has(f)) brought.set(f, bring(f));
    const next = repoint(text, before, depth, (f) => brought.get(f) ?? f).replace(
      /\]\((?:\.\.\/)*\.attachments\//g,
      `](${"../".repeat(depth)}${ATTACH_DIR}/`,
    );
    if (next !== text) rewrite(file, next);
  };
  const brought = new Map<string, string>();
  const [fromFiles, toFiles] = [join(dirname(fromRoot), "files"), join(dirname(toRoot), "files")];
  const bring = (f: string): string => {
    const at = join(fromFiles, f);
    if (f.split("/").some((x) => !x || x.startsWith(".")) || !lstatSync(at, { throwIfNoEntry: false })?.isFile())
      return f;
    const there = join(toFiles, f);
    if (lstatSync(there, { throwIfNoEntry: false })?.isFile() && readFileSync(there).equals(readFileSync(at))) return f;
    const name = freeFile(toFiles, basename(f));
    mkdirSync(toFiles, { recursive: true });
    copyFileSync(at, join(toFiles, name));
    logActivity(home, input.toProject as string, { kind: "file.added", ref: { path: name } });
    return name;
  };

  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src, dst);

  if (kind === "note") copyAttachmentsAndFix(to);
  else
    for (const e of listNotes(home, input.toProject).entries)
      if (e.kind === "note" && e.path.startsWith(`${to}/`)) copyAttachmentsAndFix(e.path);

  /* migrate saved order entries from source to destination */
  const fromMap = readOrder(fromRoot);
  const toMap = readOrder(toRoot);
  const oldDir = dirOf(from),
    newDir = dirOf(to);
  const oldName = baseOf(from),
    newName = baseOf(to);
  let fromDirty = false,
    toDirty = false;
  if (fromMap[oldDir]) {
    fromMap[oldDir] = fromMap[oldDir]!.filter((n) => n !== oldName);
    fromDirty = true;
  }
  if (kind === "folder") {
    for (const [k, v] of Object.entries({ ...fromMap })) {
      if (k === from) {
        toMap[to] = v;
        delete fromMap[k];
        fromDirty = true;
        toDirty = true;
      } else if (k.startsWith(`${from}/`)) {
        toMap[to + k.slice(from.length)] = v;
        delete fromMap[k];
        fromDirty = true;
        toDirty = true;
      }
    }
  }
  if (toMap[newDir] && !Array.isArray(input.order)) {
    toMap[newDir] = [...toMap[newDir]!.filter((n) => n !== newName), newName];
    toDirty = true;
  }
  if (fromDirty) writeOrder(fromRoot, fromMap);
  if (toDirty) writeOrder(toRoot, toMap);
  if (Array.isArray(input.order)) reorderNotes(home, input.toProject, { dir: newDir, order: input.order });
  /* both sides keep a trace: where it went, and where it came from */
  logActivity(home, input.fromProject, {
    kind: `${kind}.moved`,
    ref: { path: from, project: input.toProject, way: "to" },
    from,
    to,
  });
  logActivity(home, input.toProject, {
    kind: `${kind}.moved`,
    ref: { path: to, project: input.fromProject, way: "from" },
    from,
    to,
  });
  return { path: to };
}

const trashRoot = (home: string, id: string) => join(home, "local", "trash", "notes", id);

/* what can be deleted: a note, a folder of them, or an image of the notes ("where the note shows it" stays in its text, so
   that Undo brings it back) */
const IMAGE_PATH = /^\.attachments\/([^/]+)$/;
function gone(root: string, raw: unknown): string {
  const p = typeof raw === "string" ? raw : "";
  const image = IMAGE_PATH.exec(p)?.[1];
  if (image) {
    if (!ASSET_RE.test(image)) throw new ProjectError("invalid", "no such image");
    return p;
  }
  if (!/\.md$/i.test(p)) return clean(p, "folder");
  return root ? found(root, clean(p, "note")) : clean(p, "note");
}
/* the image is, in the activity, the file it is in the Files tab */
const eventOf = (p: string, at: string) =>
  IMAGE_PATH.test(p)
    ? { what: "file" as const, ref: { path: `:notes/${p}` } }
    : /\.md$/i.test(p)
      ? { what: "note" as const, ref: { path: p, title: titleAt(at) } }
      : { what: "folder" as const, ref: { path: p } };

export function deleteNote(home: string, id: string, input: { path?: unknown }): { trash: string; path: string } {
  const root = notesDir(home, id);
  const p = gone(root, input.path);
  const src = join(root, p);
  if (!existsSync(src)) throw new ProjectError("not-found", "nothing to delete");
  const event = eventOf(p, src);
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const dst = join(trashRoot(home, id), stamp, p);
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src, dst);
  logActivity(home, id, { kind: `${event.what}.deleted`, ref: event.ref });
  return { trash: stamp, path: p };
}

export function restoreNote(home: string, id: string, input: { trash?: unknown; path?: unknown }): { path: string } {
  const root = notesDir(home, id);
  if (typeof input.trash !== "string" || !/^[a-z0-9]{6,20}$/.test(input.trash))
    throw new ProjectError("invalid", "nothing to restore");
  const p = gone("", input.path);
  const src = join(trashRoot(home, id), input.trash, p);
  const dst = join(root, p);
  if (!existsSync(src)) throw new ProjectError("not-found", "nothing to restore");
  if (existsSync(dst)) throw new ProjectError("exists", "something with this name is there again");
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src, dst);
  rmSync(join(trashRoot(home, id), input.trash), { recursive: true, force: true });
  const { what, ref } = eventOf(p, dst);
  logActivity(home, id, { kind: `${what}.restored`, ref });
  return { path: p };
}

/* title and content, case and accents ignored; one hit per note (the title, else the first matching line) */
export function searchNotes(home: string, id: string, q: unknown): { hits: NoteHit[] } {
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const query = typeof q === "string" ? norm(q.trim()) : "";
  if (!query) return { hits: [] };
  const root = notesDir(home, id);
  const hits: NoteHit[] = [];
  for (const e of listNotes(home, id).entries) {
    if (e.kind !== "note") continue;
    const title = e.title!;
    const inTitle = norm(title).includes(query);
    let line = 0,
      snippet = "";
    try {
      const lines = partsOf(readFileSync(join(root, e.path), "utf8")).body.split("\n");
      const i = lines.findIndex((l) => norm(l).includes(query));
      if (i >= 0) {
        line = i + 1;
        snippet = lines[i]!.trim().slice(0, 160);
      }
    } catch {
      /* removed meanwhile */
    }
    if (inTitle || line) hits.push({ path: e.path, title, line, snippet, inTitle });
    if (hits.length >= 50) break;
  }
  hits.sort((a, z) => Number(z.inTitle) - Number(a.inTitle));
  return { hits };
}

/* for the live updates: changes anywhere under notes/ (including saved ordering) */
export function notesSignature(projectDir: string): string {
  const dir = join(projectDir, "notes");
  if (!existsSync(dir)) return "";
  let n = 0,
    newest = 0;
  const orderFile = join(dir, ORDER_FILE);
  if (existsSync(orderFile)) {
    try {
      newest = Math.max(newest, statSync(orderFile).mtimeMs);
    } catch {}
  }
  const walk = (d: string, depth: number) => {
    if (depth > DEPTH_MAX) return;
    newest = Math.max(newest, statSync(d).mtimeMs);
    for (const name of readdirSync(d)) {
      if (name.startsWith(".")) continue;
      const full = join(d, name);
      try {
        const st = statSync(full);
        n++;
        newest = Math.max(newest, st.mtimeMs);
        if (st.isDirectory()) walk(full, depth + 1);
      } catch {
        /* removed meanwhile */
      }
    }
  };
  walk(dir, 1);
  return `${n}:${newest}`;
}

/* the Home: the notes changed last across projects, with a first line of text, and how many each project has */
export type RecentNote = { project: string; path: string; title: string; mtime: number; snippet: string };
export function recentNotes(
  home: string,
  ids: string[],
  limit = 40,
): { notes: RecentNote[]; counts: Record<string, number> } {
  const all: RecentNote[] = [];
  const counts: Record<string, number> = {};
  for (const id of ids) {
    let entries: NoteEntry[];
    try {
      entries = listNotes(home, id).entries;
    } catch {
      continue;
    }
    const notes = entries.filter((e) => e.kind === "note");
    counts[id] = notes.length;
    for (const n of notes) all.push({ project: id, path: n.path, title: n.title!, mtime: n.mtime, snippet: "" });
  }
  all.sort((a, z) => z.mtime - a.mtime);
  const top = all.slice(0, limit);
  for (const n of top) {
    try {
      const line =
        partsOf(readFileSync(join(notesDir(home, n.project), n.path), "utf8"))
          .body.split("\n")
          .map((l) => l.trim())
          .find((l) => l && !/^(#{1,6}\s|---|\|?\s*-{3}|!\[)/.test(l)) ?? "";
      n.snippet = line
        .replace(/^([-*+]|\d+\.|>)\s+/, "")
        .replace(/^\[[ x]\]\s+/i, "")
        .replace(/[*_`~]|\\/g, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .slice(0, 140);
    } catch {
      /* removed meanwhile */
    }
  }
  return { notes: top, counts };
}

/* Images in notes: files in projects/<id>/notes/.attachments/ (hidden from the tree), linked from the markdown with a
   path relative to the note, as any editor expects (`![](../.attachments/x.png)`). Kept as uploaded (a screenshot stays
   sharp); PNG, JPEG, WebP or GIF up to 10 MB. Deleting a note keeps its images. */
export const ATTACH_DIR = ".attachments";
const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const IMAGE_MAX = 10 * 1024 * 1024;
const ASSET_RE = /^[a-z0-9][a-z0-9-]{0,80}\.(png|jpg|webp|gif)$/;

export function saveNoteImage(
  home: string,
  id: string,
  type: string,
  bytes: Uint8Array,
  note = "", // the note it is for, which names it
): { name: string; path: string } {
  const ext = IMAGE_TYPES[type.split(";")[0]!.trim().toLowerCase()];
  if (!ext) throw new ProjectError("invalid", "only PNG, JPEG, WebP or GIF images");
  if (!bytes.length || bytes.length > IMAGE_MAX) throw new ProjectError("invalid", "the image must be under 10 MB");
  const dir = join(notesDir(home, id), ATTACH_DIR);
  mkdirSync(dir, { recursive: true });
  const [day, time] = isoNow().split("T");
  const slug = slugOf(basename(note).replace(/\.md$/i, ""), 40) || "image";
  const stem = `${slug}-${day}-${time!.slice(0, 5).replace(":", "")}`;
  let name = `${stem}.${ext}`;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem}-${n}.${ext}`;
  writeFileSync(join(dir, name), bytes);
  return { name, path: `${ATTACH_DIR}/${name}` };
}

export function noteImageFile(home: string, id: string, name: unknown): { file: string; type: string } {
  if (typeof name !== "string" || !ASSET_RE.test(name)) throw new ProjectError("invalid", "no such image");
  const file = join(notesDir(home, id), ATTACH_DIR, name);
  if (!existsSync(file)) throw new ProjectError("not-found", "no such image");
  const ext = name.split(".").at(-1)!;
  return { file, type: Object.entries(IMAGE_TYPES).find(([, e]) => e === ext)![0] };
}

/* the notes that show each of the project's files, by the file's path: one of them, by its title */
export function filesShown(home: string, id: string): Map<string, string> {
  const root = notesDir(home, id);
  const out = new Map<string, string>();
  for (const note of notesUnder(root).sort()) {
    const text = readFileSync(join(root, note), "utf8");
    for (const f of filesIn(text, depthOf(note))) if (!out.has(f)) out.set(f, titleAt(join(root, note)));
  }
  return out;
}
/* files that go to another project leave a copy in the notes that show them */
export function keepShown(home: string, id: string, going: (path: string) => string | null): void {
  const root = notesDir(home, id);
  const kept = new Map<string, string>();
  repointAll(root, (f) => {
    const at = going(f);
    const ext = extOf(f).slice(1).toLowerCase().replace("jpeg", "jpg");
    if (!at || !Object.values(IMAGE_TYPES).includes(ext)) return f;
    if (!kept.has(f)) {
      const dir = join(root, ATTACH_DIR);
      mkdirSync(dir, { recursive: true });
      const name = freeSlug(dir, slugOf(basename(f, extOf(f))) || "image", `.${ext}`);
      copyFileSync(at, join(dir, name));
      kept.set(f, `./${ATTACH_DIR}/${name}`);
    }
    return kept.get(f)!;
  });
}

/* the images the notes keep, each with the note that shows it (null when none does any more) */
export function noteImages(
  home: string,
  id: string,
): { name: string; size: number; mtime: number; note: string | null }[] {
  const root = notesDir(home, id);
  const dir = join(root, ATTACH_DIR);
  if (!existsSync(dir)) return [];
  const shownIn = new Map<string, string>();
  for (const e of listNotes(home, id).entries) {
    if (e.kind !== "note") continue;
    try {
      for (const m of readFileSync(join(root, e.path), "utf8").matchAll(/\.attachments\/([a-z0-9-]+\.[a-z]+)/g))
        if (!shownIn.has(m[1]!)) shownIn.set(m[1]!, e.path);
    } catch {
      /* removed meanwhile */
    }
  }
  return readdirSync(dir)
    .filter((n) => ASSET_RE.test(n))
    .map((name) => {
      const { size, mtimeMs } = statSync(join(dir, name));
      return { name, size, mtime: mtimeMs, note: shownIn.get(name) ?? null };
    });
}
