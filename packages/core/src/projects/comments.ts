/* Comments on a task, in Forge's own open format:
     projects/<id>/tasks/comments/<task>/<comment>.md   one file per comment: YAML frontmatter (author, machine,
                                                        created, edited) and the text in markdown as the body.
   One file per comment, like tasks, so two machines commenting on the same task never conflict in the git sync.
   Deleting a task keeps its comments, so Undo brings the task back whole. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readUserName } from "../profile/profile.ts";
import { logActivity, taskTitleIn } from "./activity.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { readMachineName } from "./home.ts";
import { isoNow, ProjectError, pulseFile } from "./projects.ts";

export type Comment = {
  id: string;
  author: string;
  machine: string;
  created: string;
  edited: string | null;
  body: string;
};

const TASK_RE = /^t[a-z0-9]{4,24}$/;
const COMMENT_RE = /^c[a-z0-9]{4,32}$/;
const BODY_MAX = 20_000;

function commentsDir(home: string, id: string, tid: string): string {
  if (!isLoose(id) && !existsSync(pulseFile(home, id))) throw new ProjectError("not-found", `no project "${id}"`);
  if (!TASK_RE.test(tid)) throw new ProjectError("not-found", `no task "${tid}"`);
  return join(isLoose(id) ? looseRoot(home, id) : join(home, "projects", id), "tasks", "comments", tid);
}
function commentFile(dir: string, cid: string): string {
  if (!COMMENT_RE.test(cid)) throw new ProjectError("not-found", `no comment "${cid}"`);
  return join(dir, `${cid}.md`);
}
/* ids sort by time, so the folder lists comments in order */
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
    body: m[2]!.replace(/^\n+/, "").replace(/\s+$/, ""),
  };
}
function render(c: Comment): string {
  const fm: Record<string, string> = { author: c.author, machine: c.machine, created: c.created };
  if (c.edited) fm.edited = c.edited;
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
  const dir = commentsDir(home, id, tid);
  if (!existsSync(dir)) return [];
  const out: Comment[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".md") || !COMMENT_RE.test(f.slice(0, -3))) continue;
    const c = parse(f.slice(0, -3), readFileSync(join(dir, f), "utf8"));
    if (c) out.push(c);
  }
  return out.sort((a, b) => a.created.localeCompare(b.created));
}

export function commentCount(projectDir: string, tid: string): number {
  const dir = join(projectDir, "tasks", "comments", tid);
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".md")).length;
  } catch {
    return 0;
  }
}

const taskTitleOf = (home: string, id: string, tid: string) =>
  taskTitleIn(join(isLoose(id) ? looseRoot(home, id) : join(home, "projects", id), "tasks", `${tid}.md`));

/* an id and a date are accepted only to restore a comment just deleted (Undo) */
export function addComment(
  home: string,
  id: string,
  tid: string,
  input: { body?: unknown; id?: unknown; created?: unknown; author?: unknown; machine?: unknown },
): Comment {
  const dir = commentsDir(home, id, tid);
  const taskPath = join(isLoose(id) ? looseRoot(home, id) : join(home, "projects", id), "tasks", `${tid}.md`);
  if (!existsSync(taskPath)) throw new ProjectError("not-found", `no task "${tid}"`);
  const restore = typeof input.id === "string" && COMMENT_RE.test(input.id) && !existsSync(join(dir, `${input.id}.md`));
  const str = (v: unknown, d: string) => (restore && typeof v === "string" && v ? v : d);
  const c: Comment = {
    id: restore ? (input.id as string) : newCommentId(),
    author: str(input.author, readUserName(home) ?? ""),
    machine: str(input.machine, readMachineName(home)),
    created: str(input.created, isoNow()),
    edited: null,
    body: cleanBody(input.body),
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(commentFile(dir, c.id), render(c));
  logActivity(home, id, {
    kind: restore ? "comment.restored" : "comment.added",
    ref: { task: tid, title: taskTitleIn(taskPath) },
  });
  return c;
}

export function editComment(home: string, id: string, tid: string, cid: string, input: { body?: unknown }): Comment {
  const file = commentFile(commentsDir(home, id, tid), cid);
  if (!existsSync(file)) throw new ProjectError("not-found", `no comment "${cid}"`);
  const c = parse(cid, readFileSync(file, "utf8"));
  if (!c) throw new ProjectError("invalid", "the comment file is malformed");
  const next = { ...c, body: cleanBody(input.body), edited: isoNow() };
  writeFileSync(file, render(next));
  logActivity(home, id, { kind: "comment.edited", ref: { task: tid, title: taskTitleOf(home, id, tid) } });
  return next;
}

export function deleteComment(home: string, id: string, tid: string, cid: string): Comment {
  const file = commentFile(commentsDir(home, id, tid), cid);
  if (!existsSync(file)) throw new ProjectError("not-found", `no comment "${cid}"`);
  const c = parse(cid, readFileSync(file, "utf8"));
  rmSync(file);
  logActivity(home, id, { kind: "comment.deleted", ref: { task: tid, title: taskTitleOf(home, id, tid) } });
  try {
    if (!readdirSync(join(file, "..")).length) rmSync(join(file, ".."), { recursive: true });
  } catch {
    /* already gone */
  }
  return c ?? { id: cid, author: "", machine: "", created: "", edited: null, body: "" };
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
