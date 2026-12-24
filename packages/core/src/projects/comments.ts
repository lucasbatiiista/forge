/* Comments on a task, in Forge's own open format:
     projects/<id>/tasks/comments/<task>/<when>-<who>.md   one file per comment: YAML frontmatter (id, task, author,
       machine, created, edited) and the text in markdown as the body. <task> is the name of the task's file (names.ts).
   One file per comment, like tasks, so two machines commenting on the same task never conflict in the git sync.
   Deleting a task keeps its comments, so Undo brings the task back whole. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity, taskTitleIn } from "./activity.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { readMachineName } from "./home.ts";
import { agentNow, madeByIn } from "./made-by.ts";
import {
  COMMENT_RE,
  commentFolders,
  commentOwners,
  commentSlug,
  findCommentFile,
  findTaskFile,
  freeSlug,
  idOf,
  TASK_RE,
} from "./names.ts";
import { isoNow, ProjectError, pulseFile } from "./projects.ts";

export type Comment = {
  id: string;
  author: string;
  machine: string;
  created: string;
  edited: string | null;
  madeBy: string | null; // the agent that wrote it, for the author; null: the author
  body: string;
};

const BODY_MAX = 20_000;

function tasksDir(home: string, id: string, tid: string): string {
  if (!isLoose(id) && !existsSync(pulseFile(home, id))) throw new ProjectError("not-found", `no project "${id}"`);
  if (!TASK_RE.test(tid)) throw new ProjectError("not-found", `no task "${tid}"`);
  return join(isLoose(id) ? looseRoot(home, id) : join(home, "projects", id), "tasks");
}
/* the folders with the task's comments; one, but for what two machines did apart */
const dirsOf = (tasks: string, tid: string) => commentFolders(tasks, tid).map((d) => join(tasks, "comments", d));
function commentFile(tasks: string, tid: string, cid: string): string {
  const file = COMMENT_RE.test(cid) ? findCommentFile(dirsOf(tasks, tid), cid) : null;
  if (!file) throw new ProjectError("not-found", `no comment "${cid}"`);
  return file;
}
const newCommentId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function parse(cid: string, text: string): Comment | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  let fm: Record<string, unknown>;
  try {
    fm = (Bun.YAML.parse(m[1]!) ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    id: cid,
    author: s(fm.author),
    machine: s(fm.machine),
    created: s(fm.created),
    edited: s(fm.edited) || null,
    madeBy: madeByIn(fm.made_by),
    body: m[2]!.replace(/^\n+/, "").replace(/\s+$/, ""),
  };
}
/* who wrote a comment whose file is already read */
export const commentMaker = (cid: string, text: string) => parse(cid, text)?.madeBy ?? null;
function render(c: Comment, task: string): string {
  const fm: Record<string, string> = { id: c.id, task, author: c.author, machine: c.machine, created: c.created };
  if (c.edited) fm.edited = c.edited;
  if (c.madeBy) fm.made_by = c.madeBy;
  return `---\n${Object.entries(fm)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n")}\n---\n\n${c.body}\n`;
}
function cleanBody(body: unknown): string {
  if (typeof body !== "string" || !body.trim()) throw new ProjectError("invalid", "a comment needs text");
  if (body.length > BODY_MAX) throw new ProjectError("invalid", `a comment takes up to ${BODY_MAX} characters`);
  return body.replace(/\s+$/, "");
}

export function listComments(home: string, id: string, tid: string): Comment[] {
  const out: Comment[] = [];
  const seen = new Set<string>();
  for (const dir of dirsOf(tasksDir(home, id, tid), tid))
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".md")) continue;
      const text = readFileSync(join(dir, f), "utf8");
      const cid = idOf(f, text, COMMENT_RE);
      const c = cid && !seen.has(cid) ? parse(cid, text) : null;
      if (!c) continue;
      seen.add(c.id);
      out.push(c);
    }
  return out.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

/* how many each task has */
export function commentCounts(projectDir: string): Map<string, number> {
  const tasks = join(projectDir, "tasks");
  const out = new Map<string, number>();
  for (const [task, folders] of commentOwners(tasks)) {
    const files = folders.flatMap((d) => readdirSync(join(tasks, "comments", d)));
    out.set(task, files.filter((f) => f.endsWith(".md")).length);
  }
  return out;
}

const taskTitleOf = (home: string, id: string, tid: string) =>
  taskTitleIn(findTaskFile(tasksDir(home, id, tid), tid) ?? "");

/* an id and a date are accepted only to restore a comment just deleted (Undo) */
export function addComment(
  home: string,
  id: string,
  tid: string,
  input: { body?: unknown; id?: unknown; created?: unknown; author?: unknown; machine?: unknown; madeBy?: unknown },
): Comment {
  const tasks = tasksDir(home, id, tid);
  const taskPath = findTaskFile(tasks, tid);
  if (!taskPath) throw new ProjectError("not-found", `no task "${tid}"`);
  const dirs = dirsOf(tasks, tid);
  const restore = typeof input.id === "string" && COMMENT_RE.test(input.id) && !findCommentFile(dirs, input.id);
  const str = (v: unknown, d: string) => (restore && typeof v === "string" && v ? v : d);
  const c: Comment = {
    id: restore ? (input.id as string) : newCommentId(),
    author: str(input.author, readUserName(home) ?? ""),
    machine: str(input.machine, readMachineName(home)),
    created: str(input.created, isoNow()),
    edited: null,
    madeBy: agentNow() ?? (restore ? madeByIn(input.madeBy) : null),
    body: cleanBody(input.body),
  };
  const root = join(tasks, "comments");
  const dir = dirs[0] ?? join(root, freeSlug(root, basename(taskPath, ".md"), ""));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, freeSlug(dir, commentSlug(c), ".md")), render(c, tid));
  logActivity(home, id, {
    kind: restore ? "comment.restored" : "comment.added",
    ref: { task: tid, title: taskTitleIn(taskPath) },
  });
  return c;
}

export function editComment(home: string, id: string, tid: string, cid: string, input: { body?: unknown }): Comment {
  const file = commentFile(tasksDir(home, id, tid), tid, cid);
  const c = parse(cid, readFileSync(file, "utf8"));
  if (!c) throw new ProjectError("invalid", "the comment file is malformed");
  const next = { ...c, body: cleanBody(input.body), edited: isoNow() };
  writeFileSync(file, render(next, tid));
  logActivity(home, id, { kind: "comment.edited", ref: { task: tid, title: taskTitleOf(home, id, tid) } });
  return next;
}

export function deleteComment(home: string, id: string, tid: string, cid: string): Comment {
  const file = commentFile(tasksDir(home, id, tid), tid, cid);
  const c = parse(cid, readFileSync(file, "utf8"));
  rmSync(file);
  logActivity(home, id, { kind: "comment.deleted", ref: { task: tid, title: taskTitleOf(home, id, tid) } });
  try {
    if (!readdirSync(join(file, "..")).length) rmSync(join(file, ".."), { recursive: true });
  } catch {
    /* already gone */
  }
  return c ?? { id: cid, author: "", machine: "", created: "", edited: null, madeBy: null, body: "" };
}

/* for the live updates: changes when any task's comments change */
export function commentsSignature(projectDir: string): string {
  const root = join(projectDir, "tasks", "comments");
  if (!existsSync(root)) return "";
  let n = 0,
    newest = statSync(root).mtimeMs;
  for (const d of readdirSync(root)) {
    try {
      const dir = join(root, d);
      newest = Math.max(newest, statSync(dir).mtimeMs);
      for (const f of readdirSync(dir)) {
        n++;
        newest = Math.max(newest, statSync(join(dir, f)).mtimeMs);
      }
    } catch {
      /* removed meanwhile */
    }
  }
  return `${n}:${newest}`;
}
