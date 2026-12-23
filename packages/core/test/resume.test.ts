/* "Where you left off": which unfinished things it offers, and in what order. */
import { describe, expect, test } from "bun:test";
import { plainLine, resumeOf, stepOf } from "../src/profile/resume.ts";

const now = Date.parse("2026-12-22T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const task = (id: string, column: string, hours: number, more: object = {}) => ({
  id,
  title: id,
  column,
  order: 0,
  priority: null,
  due: null,
  labels: [],
  body: "",
  created: ago(500),
  updated: ago(hours),
  ...more,
});
const intent = (ref: string, project: string, hours: number, standing: string, more: object = {}) => ({
  ref,
  project,
  status: "active",
  children: null,
  parent: null,
  created: { at: ago(500) },
  last: { at: ago(hours) },
  standing,
  ...more,
});
type Given = Partial<Omit<Parameters<typeof resumeOf>[0], "intents">> & { intents?: ReturnType<typeof intent>[] };
const run = (given: Given) =>
  resumeOf({
    projects: ["a", "b"],
    tasks: {},
    categoryOf: (_, t) => t.column,
    comments: [],
    notes: [],
    now,
    ...given,
    intents: given.intents ?? [],
    standingOf: (i) => (i as unknown as { standing: "ready" }).standing,
  });
const names = (r: ReturnType<typeof run>) =>
  r.items.map((x) => (x.kind === "task" ? x.task.id : x.kind === "note" ? x.note.path : x.intent.ref));

describe("where you left off", () => {
  test("a task counts when in progress or worked on since it was made, not when only written down or done", () => {
    const r = run({
      tasks: {
        a: [
          task("doing", "doing", 5, { created: ago(5) }),
          task("edited", "todo", 3),
          task("written", "todo", 1, { created: ago(1) }),
          task("done", "done", 1),
        ],
      },
    });
    expect(names(r)).toEqual(["edited", "doing"]);
  });

  test("a comment counts as work on its task", () => {
    const tasks = { a: [task("x", "doing", 9), task("y", "doing", 5)] };
    expect(names(run({ tasks, comments: [{ project: "a", task: "x", created: ago(1) }] }))).toEqual(["x", "y"]);
  });

  test("an intent counts when there is something to go on with", () => {
    const born = { parent: { id: "0001" }, created: { at: ago(2) } };
    const r = run({
      intents: [
        intent("waiting", "a", 4, "waiting"),
        intent("running", "a", 3, "running"),
        intent("ready", "a", 5, "ready"),
        intent("later", "a", 1, "later"),
        intent("done", "a", 1, "done"),
        intent("canceled", "a", 1, "waiting", { status: "canceled" }),
        intent("divided", "a", 1, "waiting", { children: { total: 2, done: 0 } }),
        intent("untouched", "a", 2, "ready", born),
      ],
    });
    expect(names(r)).toEqual(["running", "waiting", "ready"]);
  });

  test("of the old notes only the last shows, and projects that are not in motion stay out", () => {
    const note = (project: string, path: string, hours: number) => ({
      project,
      path,
      title: path,
      mtime: now - hours * 3_600_000,
      snippet: "",
    });
    const notes = [note("a", "new.md", 24), note("a", "old.md", 24 * 20), note("paused", "x.md", 1)];
    expect(names(run({ notes, intents: [intent("i", "paused", 1, "waiting")] }))).toEqual(["new.md"]);
    expect(names(run({ notes: [note("a", "old.md", 480), note("a", "older.md", 600)] }))).toEqual(["old.md"]);
  });

  test("a mix of tasks, notes and intents, however many intents are newer", () => {
    const r = run({
      intents: Array.from({ length: 9 }, (_, i) => intent(`i${i}`, "a", i + 1, "waiting")),
      tasks: { a: [task("t1", "doing", 50), task("t2", "todo", 60), task("t3", "todo", 70)] },
      notes: [80, 90, 95].map((h) => ({
        project: "a",
        path: `n${h}`,
        title: `n${h}`,
        mtime: now - h * 3_600_000,
        snippet: "",
      })),
    });
    expect(names(r)).toEqual(["i0", "i1", "t1", "t2", "n80", "n90"]);
  });

  test("the latest on top, no more than three of a kind, and a quiet project still there", () => {
    const busy = Array.from({ length: 10 }, (_, i) => intent(`a${i}`, "a", i + 1, "waiting"));
    const r = run({ intents: busy, tasks: { b: [task("quiet", "doing", 200)] } });
    expect(names(r)).toEqual(["a0", "a1", "a2", "quiet"]);
  });

  test("what to start next shows only when little was left halfway, by priority", () => {
    const made = { created: ago(9), updated: ago(9) };
    const todo = [
      task("low", "todo", 1, { priority: "low", ...made }),
      task("high", "todo", 9, { priority: "high", ...made }),
    ];
    expect(run({ tasks: { a: todo } }).next.map((x) => x.task.id)).toEqual(["high", "low"]);
    const doing = [1, 2, 3].map((n) => task(`d${n}`, "doing", n));
    expect(run({ tasks: { a: [...todo, ...doing] } }).next).toEqual([]);
  });

  test("the next step of a checklist, as text", () => {
    expect(stepOf("Plan\n- [x] one\n- [ ] **two** in [here](http://x)\n- [ ] three")).toEqual({
      done: 1,
      total: 3,
      next: "two in here",
    });
    expect(stepOf("no list")).toBeNull();
    expect(plainLine("## A `title`")).toBe("A title");
  });
});
