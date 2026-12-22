/* The Home's grid in reading order, and the Tasks widget: its choices and the list they make. */
import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { added, type Cell, flowed } from "../src/profile/grid.ts";
import { readHomeLayout, writeHomeLayout } from "../src/profile/profile.ts";
import {
  cleanTaskWidget,
  dueOf,
  entriesOf,
  grouped,
  matching,
  shown,
  TASK_WIDGET,
  type TaskWidget,
} from "../src/profile/task-groups.ts";
import { readTaskWidget, writeTaskWidget } from "../src/profile/task-widget.ts";
import { startUi } from "../src/ui-server/server.ts";

const at = (i: string, x: number, y: number, w: number, h: number): Cell => ({ i, x, y, w, h });

const where = (cells: Cell[]) => Object.fromEntries(cells.map((c) => [c.i, [c.x, c.y]]));

describe("reading order", () => {
  test("widgets fill a row before the next, and a space above before going down", () => {
    expect(
      where(
        flowed(
          ["a", "b", "c", "d"].map((i, n) => at(i, 0, n * 6, 4, 6)),
          12,
        ),
      ),
    ).toEqual({
      a: [0, 0],
      b: [4, 0],
      c: [8, 0],
      d: [0, 6],
    });
  });
  test("a new widget takes an empty space it fits, and the others stay", () => {
    const two = [at("a", 0, 0, 8, 5), at("b", 0, 5, 8, 5)];
    expect(where(added(two, at("c", 0, 0, 4, 5), 12))).toEqual({ a: [0, 0], b: [0, 5], c: [8, 0] });
    expect(where(added(two, at("c", 0, 0, 5, 5), 12))).toEqual({ a: [0, 0], b: [0, 5], c: [0, 10] });
    expect(where(added([], at("c", 6, 5, 5, 5), 12))).toEqual({ c: [0, 0] });
  });
  test("a Home with spaces at the left closes them", () => {
    const saved = [
      at("active", 7, 0, 3, 5),
      at("doing", 3, 0, 3, 5),
      at("due", 6, 5, 3, 5),
      at("notes", 9, 5, 3, 5),
      at("quick", 0, 5, 4, 8),
      at("left", 4, 10, 4, 8),
      at("projects", 8, 10, 4, 8),
    ];
    expect(where(flowed(saved, 12))).toEqual({
      doing: [0, 0],
      active: [3, 0],
      quick: [6, 0],
      due: [0, 5],
      notes: [3, 5],
      left: [6, 8],
      projects: [0, 10],
    });
  });
  test("the others make room for the dragged one, each way, and stay in their order", () => {
    const row = ["a", "b", "c", "d"].map((i, n) => at(i, n * 3, 0, 3, 5));
    const drag = (i: string, x: number, y: number, cells = row) =>
      flowed(
        cells.map((c) => (c.i === i ? { ...c, x, y } : c)),
        12,
        i,
      )
        .sort((p, q) => p.y - q.y || p.x - q.x)
        .map((c) => c.i)
        .join("");
    expect(drag("a", 3, 0)).toBe("bacd");
    expect(drag("a", 9, 1)).toBe("bcda");
    expect(drag("d", 1, 0)).toBe("dabc");
    expect(drag("a", 1, 0)).toBe("abcd");
    expect(drag("b", 2, 30)).toBe("acdb");
  });
  test("a small one goes down from the first row, and stays there", () => {
    const home = [
      ...["a", "b", "c", "d"].map((i, n) => at(i, n * 3, 0, 3, 5)),
      at("tasks", 0, 5, 6, 6),
      at("quick", 6, 5, 6, 6),
      at("left", 0, 11, 4, 8),
      at("projects", 4, 11, 4, 8),
      at("activity", 8, 11, 4, 8),
    ];
    expect(where(flowed(home, 12))).toEqual(where(home));
    for (const i of ["a", "b", "c", "d"])
      for (const [x, y] of [
        [0, 7],
        [6, 6],
        [0, 12],
        [4, 14],
        [0, 40],
      ] as const) {
        const next = flowed(
          home.map((c) => (c.i === i ? { ...c, x, y } : c)),
          12,
          i,
        );
        expect(where(next)[i]![1]).toBeGreaterThanOrEqual(5);
        expect(where(flowed(next, 12))).toEqual(where(next));
      }
  });
  test("whatever the sizes and the drag: nothing overlaps or is left out, and doing it again changes nothing", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let round = 0; round < 300; round++) {
      const cells = Array.from({ length: 1 + rnd(12) }, (_, n) =>
        at(`w${n}`, rnd(10), rnd(30), 2 + rnd(11), 2 + rnd(9)),
      );
      const out = flowed(cells, 12, round % 2 ? "w0" : undefined);
      expect(out).toHaveLength(cells.length);
      for (const a of out) {
        expect(a.x + a.w).toBeLessThanOrEqual(12);
        for (const b of out)
          if (a !== b) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
      expect(where(flowed(out, 12))).toEqual(where(out));
    }
  });
});

const now = new Date(2026, 11, 22, 23, 30);
const task = (id: string, column: string, more: object = {}) => ({
  id,
  title: id,
  column,
  order: 1,
  priority: null,
  due: null,
  labels: [],
  body: "",
  created: "2026-12-01T10:00:00Z",
  updated: "2026-12-01T10:00:00Z",
  ...more,
});
const col = (id: string, category: "todo" | "doing" | "done", name: string | null = null) => ({ id, category, name });
const boards = {
  app: {
    columns: [col("todo", "todo"), col("doing", "doing"), col("rev", "doing", "Review"), col("done", "done")],
    tasks: [
      task("a1", "todo", { priority: "low", due: "2026-12-21" }),
      task("a2", "todo", { priority: "high", labels: ["ui"], due: "2026-12-22" }),
      task("a3", "rev"),
      task("a4", "done", { updated: "2026-12-10T10:00:00Z" }),
      task("a5", "done", { updated: "2026-12-20T10:00:00Z", priority: "low" }),
      task("a6", "gone"),
    ],
  },
  site: { columns: [col("x", "doing", "review"), col("done", "done")], tasks: [task("s1", "x"), task("s2", "")] },
};
const entries = entriesOf(["app", "site", "unknown"], boards);
const w = (part: Partial<TaskWidget>): TaskWidget => ({ ...TASK_WIDGET, ...part });
const show = (v: TaskWidget, text = "") =>
  grouped(shown(matching(entries, v, text, now), v), v, (c) => c.name ?? c.id, now).map((g) => [
    g.key,
    g.entries.map((e) => e.task.id).join(" "),
  ]);

describe("the Tasks widget", () => {
  test("by status: in progress first, one group for the same status of two projects, done left out", () => {
    expect(show(w({}))).toEqual([
      ["doing/Review", "a3 s1"],
      ["todo/todo", "a2 a1 a6"],
      ["none", "s2"],
    ]);
    expect(show(w({ show: ["done"] }))).toEqual([["done/done", "a5 a4"]]);
    expect(show(w({ show: [] })).flatMap(([, ids]) => ids!.split(" "))).toHaveLength(8);
  });
  test("statuses of one category follow the board, whatever the order of the tasks", () => {
    const one = { app: { ...boards.app, tasks: [task("r", "rev", { priority: "high" }), task("d", "doing")] } };
    const list = entriesOf(["app"], one);
    expect(grouped(list, w({}), (c) => c.name ?? c.id, now).map((g) => g.key)).toEqual(["doing/doing", "doing/Review"]);
  });
  test("by project, priority, due date or nothing", () => {
    expect(show(w({ group: "project" })).map(([k]) => k)).toEqual(["app", "site"]);
    expect(show(w({ group: "priority" })).map(([k]) => k)).toEqual(["high", "low", "none"]);
    expect(show(w({ group: "due" })).map(([k]) => k)).toEqual(["late", "today", "none"]);
    expect(show(w({ group: "none", sort: "due", show: ["todo", "done"] }))).toEqual([["", "a1 a2 a6 a5 a4"]]);
  });
  test("filters add up", () => {
    expect(show(w({ projects: ["site"] })).map(([, ids]) => ids)).toEqual(["s1", "s2"]);
    expect(show(w({ priorities: ["high", "low"], due: ["late"] }))).toEqual([["todo/todo", "a1"]]);
    expect(show(w({ labels: ["ui"] }))).toEqual([["todo/todo", "a2"]]);
    expect(show(w({}), " A3 ")).toEqual([["doing/Review", "a3"]]);
  });
  test("a due date is read by the day here, also late at night", () => {
    expect(["2026-12-21", "2026-12-22", "2026-12-29", "2026-12-30", null].map((d) => dueOf(d, now))).toEqual([
      "late",
      "today",
      "week",
      "later",
      "none",
    ]);
  });
  test("the choices are kept in config.toml beside the layout; what is not known is dropped", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-widgets-"));
    const home = join(root, "home");
    cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
    const server = startUi(home, 0);
    try {
      expect(readTaskWidget(home)).toEqual(TASK_WIDGET);
      writeHomeLayout(home, { lg: [at("tasks", 0, 0, 8, 10)] });
      writeTaskWidget(home, { group: "due", show: ["done", "nope"], labels: ['a "b" ]', 3], extra: 1 });
      const kept = w({ group: "due", show: ["done"], labels: ['a "b" ]'] });
      expect(readTaskWidget(home)).toEqual(kept);
      expect(readHomeLayout(home)!.lg).toHaveLength(1);
      writeHomeLayout(home, { lg: [] });
      expect(readTaskWidget(home)).toEqual(kept);
      expect(readFileSync(join(home, "config.toml"), "utf8")).toContain("[user]");
      const url = `http://127.0.0.1:${server.port}/api/tasks-widget`;
      const put = await fetch(url, { method: "PUT", body: JSON.stringify({ show: [], sort: "title" }) });
      expect(((await put.json()) as any).data).toMatchObject({ show: [], sort: "title", group: "status" });
      expect(((await (await fetch(url)).json()) as any).data.sort).toBe("title");
      expect((await fetch(url, { method: "PUT", body: "x" })).status).toBe(400);
    } finally {
      server.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
    expect(cleanTaskWidget(null)).toEqual(TASK_WIDGET);
  });
});
