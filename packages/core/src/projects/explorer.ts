/* What the Files tab shows besides the files kept there: the rest of the project's own folder, which every project has
   (its notes, tasks, intents and activity, as the files they are), and, when one is set on this machine, the implementation
   folder, where the intents are worked on. Only to look at: each is changed in its own place.
   Their paths start with ":", which no kept file can have, so the two never mix: ":notes/Ideas.md", ":code/src/a.ts". */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { listIntents, workDir } from "../flow/intents.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { type FileEntry, filesDir, walk } from "./files.ts";
import { commentOwners, idOf, TASK_RE } from "./names.ts";
import { noteImages } from "./notes.ts";
import { ProjectError } from "./projects.ts";
import { expand, readSettings, tilde } from "./settings.ts";

/* title: what an intent is called, when its folder's name does not say; note: the note that shows this image; task: the
   task it is, or is a comment of */
export type PlaceEntry = FileEntry & { title?: string; note?: string; task?: string };
const DIR_MAX = 2000;
const HIDDEN = new Set([".git", "node_modules", ".DS_Store"]);

const roots = (home: string, id: string): Record<string, string> => {
  const own = isLoose(id) ? looseRoot(home, id) : dirname(filesDir(home, id)); // checks the project too
  return {
    ":notes": join(own, "notes"),
    ":tasks": join(own, "tasks"),
    ":activity": join(own, "activity"),
    ...(isLoose(id) ? {} : { ":intents": workDir(home, id), ":root": own }),
  };
};

/* the implementation folder and the clones outside it, by the name each shows under ":code"; alone, it is ":code" */
function codeRoots(home: string, id: string): Map<string, string> {
  if (isLoose(id)) return new Map();
  const s = readSettings(home, id);
  const all = [s.folder?.exists ? s.folder.path : null, ...s.repos.map((r) => (r.found ? r.path : null))]
    .flatMap((p) => (p ? [realpathSync(expand(p))] : []))
    .filter((p, i, list) => list.indexOf(p) === i);
  const outer = all.filter((p) => !all.some((o) => o !== p && p.startsWith(o + sep)));
  if (outer.length === 1) return new Map([["", outer[0]!]]);
  const out = new Map<string, string>();
  for (const p of outer) {
    let name = basename(p);
    for (let n = 2; out.has(name); n++) name = `${basename(p)} (${n})`;
    out.set(name, p);
  }
  return out;
}

/* where each of them is on this machine, to say so on the page; not when the clones are in more than one folder */
export function placePaths(home: string, id: string): Record<string, string> {
  const all: Record<string, string> = isLoose(id) ? {} : { "": dirname(filesDir(home, id)) };
  const code = codeRoots(home, id).get("");
  if (code) all[":code"] = code;
  return Object.fromEntries(Object.entries(all).map(([k, p]) => [k, tilde(p)]));
}

/* what is at the top of the project's folder and has no place of its own: project.yaml, pulse.md, the image… */
function atTop(own: string): FileEntry[] {
  const known = new Set(["files", "notes", "tasks", "activity", "work"]);
  return readdirSync(own, { withFileTypes: true }).flatMap((d): FileEntry[] => {
    if (d.name.startsWith(".") || known.has(d.name) || !(d.isFile() || d.isDirectory())) return [];
    const { size, mtimeMs: mtime } = lstatSync(join(own, d.name));
    if (d.isFile()) return [{ path: d.name, kind: "file", size, mtime }];
    const inside = walk(join(own, d.name)).map((e) => ({ ...e, path: `${d.name}/${e.path}` }));
    return [{ path: d.name, kind: "folder", size: 0, mtime }, ...inside];
  });
}

export function listPlaces(home: string, id: string): PlaceEntry[] {
  const out: PlaceEntry[] = [];
  const top = (path: string): PlaceEntry => ({ path, kind: "folder", size: 0, mtime: 0 });
  for (const [place, root] of Object.entries(roots(home, id))) {
    const inside = place === ":root" ? atTop(root) : walk(root);
    const images = place === ":notes" ? noteImages(home, id) : [];
    if (!inside.length && !images.length) continue;
    const about = place === ":tasks" ? tasksOf(root) : place === ":intents" ? titlesOf(home, id) : null;
    if (place !== ":root") out.push(top(place));
    for (const { local: _, ...e } of inside) out.push({ ...e, path: `${place}/${e.path}`, ...about?.(e.path) });
    if (images.length) out.push(top(":notes/.attachments"));
    for (const { name, size, mtime, note } of images)
      out.push({ path: `:notes/.attachments/${name}`, kind: "file", size, mtime, ...(note ? { note } : {}) });
  }
  if (codeRoots(home, id).size) out.push(top(":code"));
  return out;
}

function titlesOf(home: string, id: string) {
  const all = new Map(listIntents(home, id).map((i) => [i.ref, i.title]));
  return (path: string) => (all.has(path) ? { title: all.get(path)! } : {});
}

/* which task each file of `tasks/` is, or is about */
function tasksOf(root: string) {
  const folders = new Map([...commentOwners(root)].flatMap(([task, dirs]) => dirs.map((d) => [d, task] as const)));
  return (path: string): { task?: string } => {
    const [first, folder] = path.split("/");
    if (first === "comments") return folder && folders.has(folder) ? { task: folders.get(folder)! } : {};
    if (folder || !path.endsWith(".md")) return {};
    const task = idOf(path, readFileSync(join(root, path), "utf8"), TASK_RE);
    return task ? { task } : {};
  };
}

/* where a path of the implementation folder is; what leads out of it, by "..", or by a link, is not there */
function codeAt(home: string, id: string, path: string): string {
  const gone = () => new ProjectError("not-found", `no "${path}" in the implementation folder`);
  const all = codeRoots(home, id);
  const parts = path.split("/").slice(1);
  const root = all.get("") ?? all.get(parts.shift() ?? "");
  if (!root || parts.some((p) => !p || p === ".." || p === "." || HIDDEN.has(p))) throw gone();
  try {
    const at = realpathSync(join(root, ...parts));
    if (at === root || at.startsWith(root.endsWith(sep) ? root : root + sep)) return at;
  } catch {}
  throw gone();
}

/* one folder of it at a time: a repo can have more files than anyone would look at */
export function listCode(home: string, id: string, dir: unknown): { entries: PlaceEntry[] } {
  const path = typeof dir === "string" && /^:code(\/|$)/.test(dir) ? dir : ":code";
  const all = codeRoots(home, id);
  const top = path === ":code" && !all.has("");
  const at = top ? "" : codeAt(home, id, path);
  if (at && !lstatSync(at).isDirectory()) throw new ProjectError("invalid", "not a folder");
  const names = top ? [...all.keys()] : readdirSync(at).filter((n) => !HIDDEN.has(n));
  const entries = names.slice(0, DIR_MAX).flatMap((name): PlaceEntry[] => {
    const s = lstatSync(top ? all.get(name)! : join(at, name), { throwIfNoEntry: false });
    if (!s || (!s.isFile() && !s.isDirectory())) return [];
    const kind = s.isFile() ? "file" : "folder";
    return [{ path: `${path}/${name}`, kind, size: s.isFile() ? s.size : 0, mtime: s.mtimeMs }];
  });
  return { entries };
}

/* the file behind a path that starts with ":" */
export function placeFile(home: string, id: string, path: string): string {
  const [place, ...parts] = path.split("/");
  let at: string;
  if (place === ":code") at = codeAt(home, id, path);
  else {
    const root = roots(home, id)[place!];
    const hidden = (p: string, i: number) =>
      p.startsWith(".") && !(i === 0 && place === ":notes" && p === ".attachments");
    if (!root || !parts.length || parts.some((p, i) => !p || hidden(p, i)))
      throw new ProjectError("not-found", `no file "${path}"`);
    at = join(root, ...parts);
    if (existsSync(at) && realpathSync(at) !== join(realpathSync(root), ...parts))
      throw new ProjectError("not-found", `no file "${path}"`);
  }
  if (!lstatSync(at, { throwIfNoEntry: false })?.isFile()) throw new ProjectError("not-found", `no file "${path}"`);
  return at;
}
