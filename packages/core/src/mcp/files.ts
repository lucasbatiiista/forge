/* Listing and searching a project's files, for an agent inside the page that has no tool for it (D216). Only in the
   server Forge starts for that conversation: the others explore with their own tools. */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";

const LIST_MAX = 400;
const FILES_MAX = 20_000;
const MATCHES_MAX = 80;
const SIZE_MAX = 1_000_000;
const LINES_MAX = 600;
const CHARS_MAX = 60_000;
const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "target", "vendor", ".venv"]);

const foldersOf = (home: string, project: string): string[] => {
  const s = readSettings(home, project);
  const all = [s.folder?.exists ? s.folder.path : null, ...s.repos.map((r) => (r.found ? r.path : null))];
  return [...new Set(all.flatMap((p) => (p ? [realpathSync(expand(p))] : [])))];
};
const inside = (folder: string, path: string) => path === folder || path.startsWith(folder + sep);

/* where to look: the project's implementation folder, or a path in one of its folders; a link that leads out of them is out */
function placeOf(home: string, project: string, path: string | undefined): { folder: string; at: string } {
  const folders = foldersOf(home, project);
  if (!folders.length) throw new ProjectError("invalid", "this project has no implementation folder on this machine");
  for (const folder of folders) {
    let at: string;
    try {
      at = realpathSync(path?.startsWith("/") ? path : join(folder, path ?? "."));
    } catch {
      continue;
    }
    if (inside(folder, at)) return { folder, at };
  }
  throw new ProjectError("not-found", `no "${path}" in the project's implementation folders`);
}

/* what git knows and does not ignore; without git, everything but the folders that hold generated files */
function filesIn(path: string): string[] {
  const isFolder = lstatSync(path).isDirectory();
  const at = isFolder ? path : dirname(path);
  const what = isFolder ? "." : `:(literal)${basename(path)}`;
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", what];
  const git = Bun.spawnSync(["git", "-C", at, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 10_000,
  });
  if (git.exitCode === 0) {
    const names = new Set(git.stdout.toString().split("\0").filter(Boolean));
    return [...names].slice(0, FILES_MAX).map((f) => join(at, f));
  }
  if (!isFolder) return [path];
  const files: string[] = [];
  for (const f of new Bun.Glob("**/*").scanSync({ cwd: at, dot: false, onlyFiles: true, followSymlinks: false })) {
    if (f.split(sep).some((p) => SKIP.has(p))) continue;
    files.push(join(at, f));
    if (files.length >= FILES_MAX) break;
  }
  return files;
}

export function listFiles(home: string, project: string, path?: string, pattern?: string) {
  const { folder, at } = placeOf(home, project, path);
  const glob = pattern ? new Bun.Glob(pattern) : null;
  const all = filesIn(at)
    .map((f) => relative(folder, f))
    .filter((f) => !glob || glob.match(f) || glob.match(basename(f)))
    .sort();
  return { folder, files: all.slice(0, LIST_MAX), total: all.length };
}

export function readFile(home: string, project: string, path: string, from = 1, count = LINES_MAX) {
  const { folder, at } = placeOf(home, project, path);
  const file = relative(folder, at);
  if (!lstatSync(at).isFile()) throw new ProjectError("invalid", `"${path}" is not a file; use list_files`);
  if (!filesIn(at).length) throw new ProjectError("invalid", `git ignores "${path}", so it is not shown`);
  if (lstatSync(at).size > SIZE_MAX) throw new ProjectError("invalid", `"${path}" is too big to read here`);
  const body = readFileSync(at, "utf8");
  if (body.includes("\0")) throw new ProjectError("invalid", `"${path}" is not text`);
  const lines = body.split("\n");
  const part = lines.slice(from - 1, from - 1 + Math.min(count, LINES_MAX));
  return { folder, file, from, lines: lines.length, text: part.join("\n").slice(0, CHARS_MAX) };
}

export function searchFiles(home: string, project: string, text: string, path?: string, pattern?: string) {
  const { folder, at } = placeOf(home, project, path);
  const glob = pattern ? new Bun.Glob(pattern) : null;
  const wanted = text.toLowerCase();
  const matches: { file: string; line: number; text: string }[] = [];
  for (const file of filesIn(at)) {
    const name = relative(folder, file);
    if (glob && !glob.match(name) && !glob.match(basename(name))) continue;
    let body: string;
    try {
      const s = lstatSync(file);
      if (!s.isFile() || s.size > SIZE_MAX) continue;
      body = readFileSync(file, "utf8");
    } catch {
      continue; // gone meanwhile, or not readable
    }
    if (body.includes("\0") || !body.toLowerCase().includes(wanted)) continue;
    for (const [n, line] of body.split("\n").entries())
      if (line.toLowerCase().includes(wanted)) {
        if (matches.length >= MATCHES_MAX) return { folder, matches, more: true };
        matches.push({ file: name, line: n + 1, text: line.trim().slice(0, 240) });
      }
  }
  return { folder, matches, more: false };
}
