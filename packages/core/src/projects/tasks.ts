/* A project's tasks and its board (the "mini Jira"), in Forge's own open format:
     projects/<id>/tasks/<name>.md   one file per task, called like the task and renamed with it (names.ts); YAML
                                     frontmatter (id, what every link and the activity know it by; title, column, order, priority, due, labels,
                                     created, updated) and the description in markdown as the body;
     projects/<id>/tasks/board.yaml  the statuses (board columns), in order: { id, name, category }; the category
                                     (todo | doing | done, the Jira pattern) says what counts as progress.
   One file per task so two machines editing different tasks never conflict in the git sync (D185/D186); a task's
   place in its column is a fractional `order`, so moving a card rewrites only that card. Lists and boards are two
   views of the same tasks. A task with `column: ""` has no status yet (a loose task, outside every column); it counts as
   open, and is moved into a status when the dev wants. */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { logActivity } from "./activity.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { commentCounts, commentsSignature } from "./comments.ts";
import { agentNow, madeByIn } from "./made-by.ts";
import { findTaskFile, freeSlug, idOf, nameOldFiles, nameTask, TASK_RE, taskSlug } from "./names.ts";
import { isoNow, ProjectError, pulseFile } from "./projects.ts";
import { taskLabel } from "./title.ts";

export const PRIORITIES = ["low", "medium", "high"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const CATEGORIES = ["todo", "doing", "done"] as const;
export type Category = (typeof CATEGORIES)[number];
export type Column = { id: string; name: string | null; category: Category };
export type Task = {
  id: string;
  title: string;
  column: string;
  order: number;
  priority: Priority | null;
  due: string | null;
  labels: string[];
  body: string;
  created: string;
  updated: string;
  madeBy: string | null; // the agent that created it; null: the user
  comments?: number;
};

/* labels: free words that group tasks (ui, docs, bug…); up to 8 per task, 1–24 characters, unique ignoring case */
const LABELS_MAX = 8;
const LABEL_MAX = 24;
/* looseAt: where the "No status" group sits among the statuses (0 = before the first), board.yaml `no_status_at` */
export type Board = { columns: Column[]; tasks: Task[]; looseAt: number };

/* default columns; a null name means "the default name, in the page's language" */
export const DEFAULT_COLUMNS: Column[] = [
  { id: "todo", name: null, category: "todo" },
  { id: "doing", name: null, category: "doing" },
  { id: "done", name: null, category: "done" },
];

const COLUMN_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TITLE_MAX = 200;
const BODY_MAX = 20_000;
const COLUMNS_MAX = 12;
const NAME_MAX = 40;

function tasksDir(home: string, id: string): string {
  if (isLoose(id)) return join(looseRoot(home, id), "tasks");
  const file = pulseFile(home, id); // validates the project id
  if (!existsSync(file)) throw new ProjectError("not-found", `no project "${id}"`);
  return join(home, "projects", id, "tasks");
}
const boardFile = (dir: string) => join(dir, "board.yaml");
/* the file of a task, whatever it is called */
function taskFile(dir: string, tid: string): string {
  const file = findTaskFile(dir, tid);
  if (!file) throw new ProjectError("not-found", `no task "${tid}"`);
  return file;
}
export const newTaskId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ---------- reading ---------- */

function readColumns(dir: string): Column[] {
  const file = boardFile(dir);
  if (!existsSync(file)) return DEFAULT_COLUMNS;
  try {
    const data = Bun.YAML.parse(readFileSync(file, "utf8")) as { columns?: unknown };
    const cols = (Array.isArray(data?.columns) ? data.columns : []).flatMap((c): Column[] => {
      const { id, name, done, category } = (c ?? {}) as Record<string, unknown>;
      if (typeof id !== "string" || !COLUMN_RE.test(id)) return [];
      return [
        {
          id,
          name: typeof name === "string" && name.trim() ? name.trim() : null,
          category: categoryOf(category, done, id),
        },
      ];
    });
    return cols.length ? cols : DEFAULT_COLUMNS;
  } catch {
    return DEFAULT_COLUMNS;
  }
}

function readLooseAt(dir: string, count: number): number {
  const file = boardFile(dir);
  if (!existsSync(file)) return 0;
  try {
    const n = (Bun.YAML.parse(readFileSync(file, "utf8")) as { no_status_at?: unknown })?.no_status_at;
    return typeof n === "number" && Number.isInteger(n) ? Math.max(0, Math.min(n, count)) : 0;
  } catch {
    return 0;
  }
}

/* an older board.yaml has done: true|false instead of a category */
function categoryOf(category: unknown, done: unknown, id: string): Category {
  if (CATEGORIES.includes(category as Category)) return category as Category;
  if (done === true) return "done";
  return id === "doing" ? "doing" : "todo";
}

function parseTask(tid: string, text: string): Task | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  let fm: Record<string, unknown>;
  try {
    fm = (Bun.YAML.parse(m[1]!) ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
  const title = fm.title ?? "";
  if (typeof title !== "string") return null;
  const date = (v: unknown) =>
    v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "string" && DATE_RE.test(v) ? v : null;
  return {
    id: tid,
    title,
    column: typeof fm.column === "string" ? fm.column : "",
    order: typeof fm.order === "number" && Number.isFinite(fm.order) ? fm.order : 0,
    priority: PRIORITIES.includes(fm.priority as Priority) ? (fm.priority as Priority) : null,
    due: date(fm.due),
    labels: Array.isArray(fm.labels)
      ? fm.labels
          .filter((l): l is string => typeof l === "string" && l.trim() !== "")
          .map((l) => l.trim())
          .slice(0, LABELS_MAX)
      : [],
    body: m[2]!.replace(/^\n+/, "").replace(/\s+$/, ""),
    created: typeof fm.created === "string" ? fm.created : "",
    updated: typeof fm.updated === "string" ? fm.updated : "",
    madeBy: madeByIn(fm.made_by),
  };
}

export function readBoard(home: string, id: string): Board {
  const dir = tasksDir(home, id);
  const columns = readColumns(dir);
  const known = new Set(columns.map((c) => c.id));
  const tasks: Task[] = [];
  if (existsSync(dir)) {
    const comments = commentCounts(join(dir, ".."));
    const seen = new Set<string>(); // a copy of a file made by hand has the same id
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith(".md")) continue;
      const text = readFileSync(join(dir, f), "utf8");
      const tid = idOf(f, text, TASK_RE);
      const task = tid && !seen.has(tid) ? parseTask(tid, text) : null;
      if (!task) continue;
      seen.add(task.id);
      if (task.column && !known.has(task.column)) task.column = columns[0]!.id; // a column removed elsewhere: show it in the first
      task.comments = comments.get(task.id) ?? 0;
      tasks.push(task);
    }
  }
  tasks.sort((a, b) => a.order - b.order || a.created.localeCompare(b.created));
  return { columns, tasks, looseAt: readLooseAt(dir, columns.length) };
}

/* files called by their ids, from before they had names: once, when Forge starts. A scope that fails stays as it was. */
export function nameOldTasks(home: string, ids: string[]): void {
  for (const id of ids)
    try {
      nameOldFiles(tasksDir(home, id));
    } catch (e) {
      console.error(`tasks of ${id}: ${(e as Error).message}`);
    }
}

/* ---------- writing ---------- */

function renderTask(t: Task): string {
  const fm: Record<string, unknown> = { id: t.id, title: t.title, column: t.column, order: t.order };
  if (t.priority) fm.priority = t.priority;
  if (t.due) fm.due = t.due;
  if (t.labels.length) fm.labels = t.labels;
  fm.created = t.created;
  fm.updated = t.updated;
  if (t.madeBy) fm.made_by = t.madeBy;
  const yaml = Object.entries(fm)
    .map(([k, v]) => `${k}: ${typeof v === "number" ? v : JSON.stringify(v)}`)
    .join("\n");
  return `---\n${yaml}\n---\n${t.body ? `\n${t.body}\n` : ""}`;
}

export type TaskInput = {
  id?: unknown;
  title?: unknown;
  column?: unknown;
  order?: unknown;
  priority?: unknown;
  due?: unknown;
  labels?: unknown;
  body?: unknown;
  created?: unknown;
  madeBy?: unknown; // only with an id, to restore
  base_body?: unknown; // the description the change was written on: refused when it is another one by now
};

const REF_MAX = 120; // what the activity keeps of a task without a title

function clean(input: TaskInput, columns: Column[]): Partial<Task> {
  const out: Partial<Task> = {};
  if (input.title !== undefined) {
    if (typeof input.title !== "string") throw new ProjectError("invalid", "the title is a text");
    if (input.title.length > TITLE_MAX)
      throw new ProjectError("invalid", `the title takes up to ${TITLE_MAX} characters`);
    out.title = input.title.trim().replace(/\s+/g, " ");
  }
  if (input.column !== undefined) {
    if (typeof input.column !== "string" || (input.column !== "" && !columns.some((c) => c.id === input.column)))
      throw new ProjectError("invalid", "unknown column");
    out.column = input.column;
  }
  if (input.order !== undefined) {
    if (typeof input.order !== "number" || !Number.isFinite(input.order))
      throw new ProjectError("invalid", "invalid order");
    out.order = input.order;
  }
  if (input.priority !== undefined) {
    if (input.priority !== null && !PRIORITIES.includes(input.priority as Priority))
      throw new ProjectError("invalid", "priority is low, medium or high");
    out.priority = (input.priority as Priority | null) ?? null;
  }
  if (input.due !== undefined) {
    if (
      input.due !== null &&
      input.due !== "" &&
      (typeof input.due !== "string" || !DATE_RE.test(input.due) || Number.isNaN(Date.parse(input.due)))
    )
      throw new ProjectError("invalid", "the due date is YYYY-MM-DD");
    out.due = (input.due as string | null) || null;
  }
  if (input.labels !== undefined) {
    if (!Array.isArray(input.labels) || input.labels.some((l) => typeof l !== "string"))
      throw new ProjectError("invalid", "labels are a list of words");
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const raw of input.labels as string[]) {
      const l = raw.trim().replace(/\s+/g, " ");
      if (!l) continue;
      if (l.length > LABEL_MAX) throw new ProjectError("invalid", `a label takes up to ${LABEL_MAX} characters`);
      if (seen.has(l.toLowerCase())) continue;
      seen.add(l.toLowerCase());
      labels.push(l);
    }
    if (labels.length > LABELS_MAX) throw new ProjectError("invalid", `a task takes up to ${LABELS_MAX} labels`);
    out.labels = labels;
  }
  if (input.body !== undefined) {
    if (typeof input.body !== "string" || input.body.length > BODY_MAX)
      throw new ProjectError("invalid", `the description takes up to ${BODY_MAX} characters`);
    out.body = input.body.replace(/\s+$/, "");
  }
  return out;
}

/* a title is optional; with neither a title nor a description there would be nothing to show */
const checkText = (t: { title: string; body: string }) => {
  if (!t.title && !t.body.trim()) throw new ProjectError("invalid", "a task needs a title or a description");
};

/* Create a task (at the end of its column unless an order is given). An id is accepted only to restore a task just
   deleted (Undo). */
export function createTask(home: string, id: string, input: TaskInput): Task {
  const dir = tasksDir(home, id);
  const { columns, tasks } = readBoard(home, id);
  const fields = clean(input, columns);
  const tid = typeof input.id === "string" && TASK_RE.test(input.id) ? input.id : newTaskId();
  if (findTaskFile(dir, tid)) throw new ProjectError("exists", "the task already exists");
  const column = fields.column ?? columns.find((c) => c.category === "todo")?.id ?? columns[0]!.id;
  const last = tasks.filter((t) => t.column === column).at(-1);
  const now = isoNow();
  const task: Task = {
    id: tid,
    title: fields.title ?? "",
    column,
    order: fields.order ?? (last ? Math.floor(last.order) + 1 : 1),
    priority: fields.priority ?? null,
    due: fields.due ?? null,
    labels: fields.labels ?? [],
    body: fields.body ?? "",
    created: typeof input.created === "string" && input.created ? input.created : now,
    updated: now,
    madeBy: agentNow() ?? (input.id === tid ? madeByIn(input.madeBy) : null),
  };
  checkText(task);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, freeSlug(dir, taskSlug(task), ".md")), renderTask(task));
  /* an id comes only with Undo of a delete */
  logActivity(home, id, {
    kind: input.id === tid ? "task.restored" : "task.created",
    ref: { task: tid, title: taskLabel(task, REF_MAX) },
  });
  return task;
}

export function updateTask(home: string, id: string, tid: string, input: TaskInput): Task {
  const dir = tasksDir(home, id);
  const file = taskFile(dir, tid);
  const current = parseTask(tid, readFileSync(file, "utf8"));
  if (!current) throw new ProjectError("invalid", "the task file is not valid; fix it by hand first");
  if (typeof input.base_body === "string" && input.base_body.trimEnd() !== current.body.trimEnd())
    throw new ProjectError("stale", "the description changed elsewhere");
  const next: Task = { ...current, ...clean(input, readColumns(dir)), updated: isoNow() };
  checkText(next);
  writeFileSync(file, renderTask(next));
  if (taskSlug(next) !== taskSlug(current)) nameTask(dir, basename(file), next, true);
  const ref = { task: tid, title: taskLabel(next, REF_MAX) };
  if (next.column !== current.column)
    logActivity(home, id, { kind: "task.status", ref, from: current.column, to: next.column });
  /* the order alone (a drag inside a column) is not activity */
  const fields = (["title", "body", "priority", "due", "labels"] as const).filter(
    (k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]),
  );
  if (fields.length) logActivity(home, id, { kind: "task.edited", ref, fields: [...fields] });
  return next;
}

export function deleteTask(home: string, id: string, tid: string): Task {
  const dir = tasksDir(home, id);
  const file = taskFile(dir, tid);
  const task = parseTask(tid, readFileSync(file, "utf8"));
  rmSync(file);
  logActivity(home, id, {
    kind: "task.deleted",
    ref: { task: tid, title: task ? taskLabel(task, REF_MAX) : undefined },
  });
  return task ?? ({ id: tid } as Task);
}

/* Replace the columns. A column that goes away takes its tasks to `moveTo` (required when it has any). */
export function writeColumns(
  home: string,
  id: string,
  input: { columns?: unknown; moveTo?: unknown; looseAt?: unknown },
): Board {
  const dir = tasksDir(home, id);
  if (!Array.isArray(input.columns) || !input.columns.length)
    throw new ProjectError("invalid", "a board needs at least one column");
  if (input.columns.length > COLUMNS_MAX) throw new ProjectError("invalid", `up to ${COLUMNS_MAX} columns`);
  const seen = new Set<string>();
  const columns: Column[] = input.columns.map((c) => {
    const { id: cid, name, done, category } = (c ?? {}) as Record<string, unknown>;
    if (typeof cid !== "string" || !COLUMN_RE.test(cid) || seen.has(cid))
      throw new ProjectError("invalid", "invalid column id");
    seen.add(cid);
    if (name !== null && name !== undefined && (typeof name !== "string" || !name.trim() || name.length > NAME_MAX))
      throw new ProjectError("invalid", `a column name takes 1 to ${NAME_MAX} characters`);
    if (category !== undefined && !CATEGORIES.includes(category as Category))
      throw new ProjectError("invalid", "a status category is todo, doing or done");
    return { id: cid, name: typeof name === "string" ? name.trim() : null, category: categoryOf(category, done, cid) };
  });
  const { tasks, looseAt: currentLoose, columns: before } = readBoard(home, id);
  if (
    input.looseAt !== undefined &&
    (typeof input.looseAt !== "number" || !Number.isInteger(input.looseAt) || input.looseAt < 0)
  )
    throw new ProjectError("invalid", "invalid position for No status");
  const looseAt = Math.min(typeof input.looseAt === "number" ? input.looseAt : currentLoose, columns.length);
  const orphans = tasks.filter((t) => t.column && !seen.has(t.column));
  if (orphans.length) {
    if (typeof input.moveTo !== "string" || !seen.has(input.moveTo))
      throw new ProjectError("invalid", "the removed column has tasks: say where they go");
  }
  mkdirSync(dir, { recursive: true });
  const body = columns
    .map((c) => `  - id: ${c.id}\n${c.name ? `    name: ${JSON.stringify(c.name)}\n` : ""}    category: ${c.category}`)
    .join("\n");
  writeFileSync(boardFile(dir), `columns:\n${body}\n${looseAt ? `no_status_at: ${looseAt}\n` : ""}`);
  /* only a change of the statuses themselves (names, order, categories), not the No status position */
  if (JSON.stringify(before) !== JSON.stringify(columns)) logActivity(home, id, { kind: "board.statuses" });
  for (const t of orphans) updateTask(home, id, t.id, { column: input.moveTo }); // after the board, so the target exists
  return readBoard(home, id);
}

/* "- [ ] a / - [x] b" in a description */
export function checklistOf(body: string): { done: number; total: number } | null {
  const items = body.match(/^\s*[-*] \[( |x|X)\]/gm);
  if (!items) return null;
  return { done: items.filter((i) => /\[(x|X)\]/.test(i)).length, total: items.length };
}

/* ---------- summaries and live updates ---------- */

export function taskSummary(home: string, id: string): { tasksOpen: number; tasksDone: number } {
  try {
    const { columns, tasks } = readBoard(home, id);
    const done = new Set(columns.filter((c) => c.category === "done").map((c) => c.id));
    const n = tasks.filter((t) => done.has(t.column)).length;
    return { tasksOpen: tasks.length - n, tasksDone: n };
  } catch {
    return { tasksOpen: 0, tasksDone: 0 };
  }
}

/* changes when a task or the board is added, removed or edited (folder mtime for add/remove, newest file for edits) */
export function tasksSignature(projectDir: string): string {
  const dir = join(projectDir, "tasks");
  if (!existsSync(dir)) return "";
  let newest = statSync(dir).mtimeMs;
  for (const f of readdirSync(dir)) {
    try {
      newest = Math.max(newest, statSync(join(dir, f)).mtimeMs);
    } catch {
      /* removed meanwhile */
    }
  }
  return `${readdirSync(dir).length}:${newest}:${commentsSignature(projectDir)}`;
}
