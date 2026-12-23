/* What the "Where you left off" widget offers to go on with: the unfinished things last worked on, not the projects.
   Pure: the page uses it, so it imports nothing that reads files. */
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
};
type Note = { project: string; path: string; title: string; mtime: number; snippet: string };
type Intent = {
  ref: string;
  project: string;
  status: string;
  children: unknown;
  parent: unknown;
  created: { at: string };
  last: { at: string };
};
/* where an intent stands for the user; "later" and "done" leave nothing to go on with */
type Standing = "waiting" | "running" | "ready" | "later" | "done";

export type Resume<I = Intent> =
  | { kind: "task"; project: string; at: number; task: Task; category: string; step: Step | null }
  | { kind: "note"; project: string; at: number; note: Note }
  | { kind: "intent"; project: string; at: number; intent: I; standing: Standing };

export type Step = { done: number; total: number; next: string | null };

export const RESUME_MAX = 6;
export const KIND_MAX = 3; // of the same kind, even when there is nothing else
const NOTE_DAYS = 14; // a note has no end of its own: of the older ones, only the last shows
const TOUCHED_MS = 60_000; // changed later than this after it was made: someone worked on it
const FEW = 3; // with less than this to go on with, what to start next shows too

/* the checklist of a task's text: how far it went, and the first item still open, without its marks */
export function stepOf(body: string): Step | null {
  const items = [...body.matchAll(/^\s*[-*] \[( |x|X)\] ?(.*)$/gm)];
  if (!items.length) return null;
  const open = items.filter((m) => m[1] === " ");
  return {
    done: items.length - open.length,
    total: items.length,
    next: open.length ? plainLine(open[0]![2]!) || null : null,
  };
}

/* one line of markdown as text */
export const plainLine = (s: string) =>
  s
    .replace(/^\s*(?:#{1,6} |> ?|[-*+] (?:\[[ xX]\] )?|\d+\. )/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .trim();

const time = (iso: string) => Date.parse(iso) || 0;
const RANK = { high: 0, medium: 1, low: 2 };

export function resumeOf<I extends Intent>(from: {
  projects: string[]; // the ones in motion, loose ones included
  tasks: Record<string, Task[]>;
  categoryOf: (project: string, task: Task) => string;
  comments: { project: string; task: string; created: string }[];
  notes: Note[];
  intents: I[];
  standingOf: (intent: I) => Standing;
  now: number;
}): { items: Resume<I>[]; next: { project: string; task: Task }[] } {
  const inMotion = new Set(from.projects);
  const all: Resume<I>[] = [];

  const said = new Map<string, number>();
  for (const c of from.comments) {
    const key = `${c.project}/${c.task}`;
    said.set(key, Math.max(said.get(key) ?? 0, time(c.created)));
  }
  const todo: { project: string; task: Task }[] = [];
  for (const project of from.projects)
    for (const task of from.tasks[project] ?? []) {
      const category = from.categoryOf(project, task);
      if (category === "done") continue;
      const step = stepOf(task.body);
      const comment = said.get(`${project}/${task.id}`) ?? 0;
      /* one only written down is waiting to start, not left halfway */
      const touched = comment > 0 || time(task.updated) - time(task.created) > TOUCHED_MS;
      if (category === "doing" || touched)
        all.push({
          kind: "task",
          project,
          at: Math.max(time(task.updated), comment),
          task,
          category,
          step,
        });
      else if (category === "todo") todo.push({ project, task });
    }
  const notes = from.notes.filter((n) => inMotion.has(n.project)).sort((a, b) => b.mtime - a.mtime);
  for (const [i, note] of notes.entries())
    if (!i || from.now - note.mtime < NOTE_DAYS * 86_400_000)
      all.push({ kind: "note", project: note.project, at: note.mtime, note });
  for (const intent of from.intents) {
    if (!inMotion.has(intent.project) || intent.status !== "active" || intent.children) continue;
    const standing = from.standingOf(intent);
    if (standing === "later" || standing === "done") continue;
    /* made by dividing another one, and nobody has touched it */
    if (standing === "ready" && intent.parent && intent.last.at === intent.created.at) continue;
    all.push({ kind: "intent", project: intent.project, at: time(intent.last.at), intent, standing });
  }

  /* The latest is always in. Then the kind with the fewest so far, a project not there yet, and the latest: a day full
     of intents must not hide the note and the task left open. */
  all.sort((a, b) => b.at - a.at);
  const items: Resume<I>[] = [];
  const of = (kind: Resume["kind"]) => items.filter((x) => x.kind === kind).length;
  const known = (x: Resume<I>) => (items.some((y) => y.project === x.project) ? 1 : 0);
  while (items.length < RESUME_MAX) {
    const left = all.filter((x) => !items.includes(x) && of(x.kind) < KIND_MAX);
    if (!left.length) break;
    items.push(
      items.length ? left.sort((a, b) => of(a.kind) - of(b.kind) || known(a) - known(b) || b.at - a.at)[0]! : left[0]!,
    );
  }
  items.sort((a, b) => b.at - a.at);

  const next =
    items.length < FEW
      ? todo
          .sort(
            (a, b) =>
              (a.task.priority ? RANK[a.task.priority] : 3) - (b.task.priority ? RANK[b.task.priority] : 3) ||
              a.task.order - b.task.order,
          )
          .slice(0, FEW)
      : [];
  return { items, next };
}
