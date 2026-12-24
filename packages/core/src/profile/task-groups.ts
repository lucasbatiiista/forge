/* The Tasks widget's choices and the list they make. Pure: the page and the server both use it. */
import { MAKERS, type Maker } from "../projects/makers.ts";
import { taskLabel } from "../projects/title.ts";

/* what it needs of a board (projects/tasks.ts), without its module: the page cannot load what reads files */
type Column = { id: string; name: string | null; category: "todo" | "doing" | "done" };
type Task = {
  id: string;
  title: string;
  column: string;
  order: number;
  priority: "high" | "medium" | "low" | null;
  due: string | null;
  labels: string[];
  body: string;
  created: string;
  updated: string;
  madeBy?: string | null;
};
type Board = { columns: Column[]; tasks: Task[] };

export const SHOWS = ["doing", "todo", "none", "done"] as const; // a status by its category; none: without a status
export const GROUPS = ["status", "project", "priority", "due", "none"] as const;
export const SORTS = ["priority", "due", "updated", "created", "title"] as const;
export const FIELDS = ["project", "priority", "due", "labels", "checklist"] as const;
export const PRIORITIES = ["high", "medium", "low", "none"] as const;
export const DUES = ["late", "today", "week", "later", "none"] as const;

export type Show = (typeof SHOWS)[number];
export type TaskWidget = {
  show: Show[];
  group: (typeof GROUPS)[number];
  sort: (typeof SORTS)[number];
  fields: (typeof FIELDS)[number][];
  projects: string[]; // empty: every one; the same for the rest
  priorities: (typeof PRIORITIES)[number][];
  due: (typeof DUES)[number][];
  labels: string[];
  madeBy: Maker[]; // one of the two; both are the same as none
};
export const TASK_WIDGET: TaskWidget = {
  show: ["doing", "todo", "none"],
  group: "status",
  sort: "priority",
  fields: ["project", "priority", "due"],
  projects: [],
  priorities: [],
  due: [],
  labels: [],
  madeBy: [],
};

/* anything not known is dropped, and what is missing takes its default */
export function cleanTaskWidget(input: unknown): TaskWidget {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const some = <T extends string>(k: keyof TaskWidget, all: readonly T[]): T[] =>
    Array.isArray(o[k]) ? all.filter((x) => (o[k] as unknown[]).includes(x)) : (TASK_WIDGET[k] as T[]);
  const one = <T extends string>(k: keyof TaskWidget, all: readonly T[]): T =>
    all.includes(o[k] as T) ? (o[k] as T) : (TASK_WIDGET[k] as T);
  const words = (k: string) =>
    Array.isArray(o[k])
      ? [
          ...new Set((o[k] as unknown[]).filter((x): x is string => typeof x === "string" && !!x && x.length <= 80)),
        ].slice(0, 100)
      : [];
  return {
    show: some("show", SHOWS),
    group: one("group", GROUPS),
    sort: one("sort", SORTS),
    fields: some("fields", FIELDS),
    projects: words("projects"),
    priorities: some("priorities", PRIORITIES),
    due: some("due", DUES),
    labels: words("labels"),
    madeBy: some("madeBy", MAKERS),
  };
}

export type Entry = { project: string; task: Task; column: Column | null; at: number; show: Show }; // at: the status's place on its board
export type TaskGroup = { key: string; entries: Entry[] };

/* a task whose status is gone shows in the first one, as on its board */
export function entriesOf(projects: string[], boards: Record<string, Board>): Entry[] {
  return projects.flatMap((project) =>
    (boards[project]?.tasks ?? []).map((task) => {
      const columns = boards[project]!.columns;
      const column = task.column ? (columns.find((c) => c.id === task.column) ?? columns[0] ?? null) : null;
      return { project, task, column, at: column ? columns.indexOf(column) : 0, show: column?.category ?? "none" };
    }),
  );
}

const day = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!) / 86_400_000;
};
export function dueOf(due: string | null, now: Date): (typeof DUES)[number] {
  if (!due) return "none";
  const left = day(due) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
  return left < 0 ? "late" : left === 0 ? "today" : left <= 7 ? "week" : "later";
}

/* everything but the status, so the quick filters can say how many each has */
export function matching(entries: Entry[], w: TaskWidget, text: string, now: Date): Entry[] {
  const q = text.trim().toLowerCase();
  const any = (list: readonly string[], v: string) => !list.length || list.includes(v);
  return entries.filter(
    ({ project, task }) =>
      any(w.projects, project) &&
      any(w.priorities, task.priority ?? "none") &&
      any(w.due, dueOf(task.due, now)) &&
      any(w.madeBy, task.madeBy ? "ai" : "user") &&
      (!w.labels.length || w.labels.some((l) => task.labels.includes(l))) &&
      (!q || task.title.toLowerCase().includes(q) || task.body.toLowerCase().includes(q)),
  );
}
/* with none chosen, every one shows */
export const shown = (entries: Entry[], w: TaskWidget) =>
  w.show.length ? entries.filter((e) => w.show.includes(e.show)) : entries;

const RANK = { high: 0, medium: 1, low: 2 } as const;
const newest = (a: string, b: string) => (Date.parse(b) || 0) - (Date.parse(a) || 0);
const SORT: Record<TaskWidget["sort"], (a: Task, b: Task) => number> = {
  priority: (a, b) => (a.priority ? RANK[a.priority] : 3) - (b.priority ? RANK[b.priority] : 3),
  due: (a, b) => (a.due ? day(a.due) : 1e9) - (b.due ? day(b.due) : 1e9),
  updated: (a, b) => newest(a.updated, b.updated),
  created: (a, b) => newest(a.created, b.created),
  title: (a, b) => taskLabel(a).localeCompare(taskLabel(b)),
};

/* `nameOf`: a status as it is read, so the same one of two projects makes one group. Done tasks are always the newest
   first: what was finished last is what one looks for. */
export function grouped(entries: Entry[], w: TaskWidget, nameOf: (c: Column) => string, now: Date): TaskGroup[] {
  const sorted = [...entries].sort((a, b) =>
    a.show === "done" && b.show === "done"
      ? newest(a.task.updated, b.task.updated)
      : Number(a.show === "done") - Number(b.show === "done") ||
        SORT[w.sort](a.task, b.task) ||
        newest(a.task.updated, b.task.updated),
  );
  const keyOf = (e: Entry): string => {
    if (w.group === "status") return e.column ? `${e.show}/${nameOf(e.column)}` : "none";
    if (w.group === "project") return e.project;
    if (w.group === "priority") return e.task.priority ?? "none";
    if (w.group === "due") return dueOf(e.task.due, now);
    return "";
  };
  const by = new Map<string, Entry[]>();
  for (const e of sorted) {
    const k = keyOf(e);
    /* two projects may write a status with another case */
    const same = [...by.keys()].find((x) => x.toLowerCase() === k.toLowerCase()) ?? k;
    by.set(same, [...(by.get(same) ?? []), e]);
  }
  const fixed: Record<string, readonly string[]> = { priority: PRIORITIES, due: DUES };
  /* statuses: by category, then where each sits on its board; projects: in the order they came */
  const projects = [...new Set(entries.map((e) => e.project))];
  const statuses = new Map<string, number>();
  for (const e of entries)
    if (w.group === "status") {
      const k = keyOf(e).toLowerCase();
      const at = SHOWS.indexOf(e.show) * 1000 + e.at;
      statuses.set(k, Math.min(statuses.get(k) ?? at, at));
    }
  const place = (k: string) =>
    w.group === "status" ? (statuses.get(k.toLowerCase()) ?? 0) : (fixed[w.group] ?? projects).indexOf(k);
  return [...by].map(([key, list]) => ({ key, entries: list })).sort((a, b) => place(a.key) - place(b.key));
}
