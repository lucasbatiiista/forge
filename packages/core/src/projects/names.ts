/* File names a person can read, for what Forge writes in a project's folder: it is there to be looked at, in the Files tab
   and out of Forge. A task's file is called like the task, and its id, which every link uses, is inside it. */
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { taskLabel } from "./title.ts";

const PART_MAX = 120;
const SLUG_MAX = 60;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused in file names on purpose
export const BAD = /[<>:"|?*\\/\u0000-\u001f]/;
const BAD_ALL = new RegExp(BAD.source, "g");
export const WINDOWS = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
export const TASK_RE = /^t[a-z0-9]{4,24}$/;
export const COMMENT_RE = /^c[a-z0-9]{4,32}$/;
const HEAD = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export const extOf = (name: string) => /\.[^.]{1,12}$/.exec(name)?.[0] ?? "";

/* any file name, made one that every system takes */
export function safeName(raw: string): string {
  const name = raw
    .normalize("NFC")
    .replace(BAD_ALL, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const ext = extOf(name);
  const stem =
    name
      .slice(0, name.length - ext.length)
      .slice(0, PART_MAX - 8 - ext.length)
      .trim() || "file";
  return `${WINDOWS.test(name) ? "_" : ""}${stem}${ext}`;
}

/* a name nobody has there, whatever its case: "map.png", "map (2).png"… */
export function freeName(dir: string, name: string): string {
  const taken = new Set(existsSync(dir) ? readdirSync(dir).map((n) => n.toLowerCase()) : []);
  const ext = extOf(name);
  const stem = name.slice(0, name.length - ext.length);
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem} (${n})${ext}`;
  return free;
}

/* "Ideias do mapa" → "ideias-do-mapa", cut between words: how Forge calls the files it names itself */
export function slugOf(text: string, max = SLUG_MAX): string {
  const slug = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= max) return slug;
  return slug
    .slice(0, max + 1)
    .replace(/-[^-]*$/, "")
    .slice(0, max);
}
/* "map", "map-2"…; `ext` is ".md", or nothing for a folder */
export function freeSlug(dir: string, slug: string, ext: string): string {
  let free = slug;
  for (let n = 2; existsSync(join(dir, free + ext)); n++) free = `${slug}-${n}`;
  return free + ext;
}

/* ---------- tasks ---------- */

const mdIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : []);
const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return ""; // removed meanwhile
  }
};
/* a key of the frontmatter, without reading the whole of it */
const keyIn = (text: string, key: string) =>
  new RegExp(`^${key}: *"?([a-z0-9]+)"? *\\r?$`, "m").exec(HEAD.exec(text)?.[1] ?? "")?.[1];
/* the id inside; in files from before (and those of an older Forge), the file's name */
export const idOf = (name: string, text: string, re: RegExp): string | null =>
  [keyIn(text, "id"), name.slice(0, -3)].find((id) => id && re.test(id)) ?? null;

function findIn(dir: string, id: string, re: RegExp): string | null {
  const old = join(dir, `${id}.md`);
  if (existsSync(old) && idOf(`${id}.md`, read(old), re) === id) return old;
  for (const f of mdIn(dir)) if (idOf(f, read(join(dir, f)), re) === id) return join(dir, f);
  return null;
}
export const findTaskFile = (tasksDir: string, id: string) => (TASK_RE.test(id) ? findIn(tasksDir, id, TASK_RE) : null);

/* what a task's file is called, without the .md: its title, or how its description starts */
export const taskSlug = (task: { title: string; body: string }) => slugOf(taskLabel(task, 300)) || "task";
/* "map-2" is still called "map" */
const isCalled = (name: string, slug: string) => name.startsWith(slug) && /^(-\d+)?\.md$/.test(name.slice(slug.length));

/* the file, and the folder of its comments, follow the task's name; `changed`: it has a new one. Returns whether anything
   was renamed */
export function nameTask(
  tasksDir: string,
  name: string,
  task: { id: string; title: string; body: string },
  changed = false,
): boolean {
  const slug = taskSlug(task);
  let now = name;
  if (changed ? name !== `${slug}.md` : !isCalled(name, slug)) {
    now = freeSlug(tasksDir, slug, ".md");
    renameSync(join(tasksDir, name), join(tasksDir, now));
  }
  const root = join(tasksDir, "comments");
  const stem = now.slice(0, -3);
  const [folder, ...others] = commentFolders(tasksDir, task.id);
  const moves = !!folder && !others.length && folder !== stem && !existsSync(join(root, stem));
  if (moves) renameSync(join(root, folder), join(root, stem));
  return moves || now !== name;
}

/* ---------- comments: comments/<the task's file name>/<when>-<who>.md, each with its id and its task's ---------- */

const ownerOf = (dir: string, folder: string) => {
  for (const f of mdIn(dir)) {
    const id = keyIn(read(join(dir, f)), "task");
    if (id && TASK_RE.test(id)) return id;
  }
  return TASK_RE.test(folder) ? folder : null;
};
/* whose each folder of comments is; two machines can leave a task with two */
export function commentOwners(tasksDir: string): Map<string, string[]> {
  const root = join(tasksDir, "comments");
  const out = new Map<string, string[]>();
  if (!existsSync(root)) return out;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const id = ownerOf(join(root, d.name), d.name);
    if (id) out.set(id, [...(out.get(id) ?? []), d.name].sort());
  }
  return out;
}
export const commentFolders = (tasksDir: string, id: string) => commentOwners(tasksDir).get(id) ?? [];
export const findCommentFile = (dirs: string[], id: string) => {
  for (const d of dirs) {
    const file = findIn(d, id, COMMENT_RE);
    if (file) return file;
  }
  return null;
};
/* without the .md: "2026-12-22-1939-joao" */
export const commentSlug = (c: { created: string; author: string }) => {
  const when = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)/.exec(c.created);
  return slugOf(`${when ? `${when[1]} ${when[2]}${when[3]}` : ""} ${c.author}`) || "comment";
};

/* ---------- files from before, called by their ids ---------- */

function titlesIn(activityDir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(activityDir)) return out;
  for (const f of readdirSync(activityDir)
    .filter((n) => n.endsWith(".jsonl"))
    .sort())
    for (const line of read(join(activityDir, f)).split("\n"))
      try {
        const { task, title } = (JSON.parse(line) as { ref?: { task?: unknown; title?: unknown } }).ref ?? {};
        if (typeof task === "string" && typeof title === "string" && title) out.set(task, title);
      } catch {
        /* not a line of it */
      }
  return out;
}

/* Gives every file the name it should have: nothing else in them changes but the id written inside. In order, so two
   machines that do it on their own come to the same names. Returns how many changed; the next time, none. */
export function nameOldFiles(tasksDir: string): number {
  let n = 0;
  const withKeys = (file: string, text: string, keys: Record<string, string>) => {
    const missing = Object.entries(keys).filter(([k]) => !keyIn(text, k));
    if (missing.length)
      writeFileSync(
        file,
        text.replace(/^---\r?\n/, (m) => m + missing.map(([k, v]) => `${k}: "${v}"\n`).join("")),
      );
  };
  for (const [task, folders] of commentOwners(tasksDir))
    for (const folder of folders) {
      const dir = join(tasksDir, "comments", folder);
      for (const f of mdIn(dir).sort()) {
        const text = read(join(dir, f));
        const head = HEAD.exec(text)?.[1];
        const id = idOf(f, text, COMMENT_RE);
        if (!id || !head) continue;
        const line = (k: string) => new RegExp(`^${k}: *"?(.*?)"? *\\r?$`, "m").exec(head)?.[1] ?? "";
        const slug = commentSlug({ created: line("created"), author: line("author") });
        withKeys(join(dir, f), text, { id, task });
        if (isCalled(f, slug)) continue;
        renameSync(join(dir, f), join(dir, freeSlug(dir, slug, ".md")));
        n++;
      }
    }
  /* the comments of a task deleted since: the activity remembers its title */
  const left = [...commentOwners(tasksDir)].filter(([task, d]) => d.includes(task) && !findTaskFile(tasksDir, task));
  if (left.length) {
    const titles = titlesIn(join(tasksDir, "..", "activity"));
    const root = join(tasksDir, "comments");
    for (const [task] of left) {
      const title = titles.get(task);
      if (!title || !mdIn(join(root, task)).length) continue;
      renameSync(join(root, task), join(root, freeSlug(root, taskSlug({ title, body: "" }), "")));
      n++;
    }
  }
  for (const f of mdIn(tasksDir).sort()) {
    const text = read(join(tasksDir, f));
    const m = HEAD.exec(text);
    const id = idOf(f, text, TASK_RE);
    if (!id || !m) continue;
    let title: unknown;
    try {
      title = (Bun.YAML.parse(m[1]!) as { title?: unknown } | null)?.title ?? "";
    } catch {
      continue; // left as it is, to be fixed by hand
    }
    if (typeof title !== "string") continue;
    withKeys(join(tasksDir, f), text, { id });
    if (nameTask(tasksDir, f, { id, title, body: m[2]! })) n++;
  }
  return n;
}
