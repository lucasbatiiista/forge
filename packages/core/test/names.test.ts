/* The files of tasks and comments are called like what they are; the id that links use is inside. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addComment, deleteComment, editComment, listComments } from "../src/projects/comments.ts";
import { nameOldFiles, taskSlug } from "../src/projects/names.ts";
import { saveNoteImage } from "../src/projects/notes.ts";
import { createTask, deleteTask, readBoard, updateTask } from "../src/projects/tasks.ts";

const root = mkdtempSync(join(tmpdir(), "forge-names-"));
const home = join(root, "home");
const P = "finannze";
const tasks = join(home, "projects", P, "tasks");
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const md = (dir = tasks) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort();

test("a name comes from the title, or from how the description starts", () => {
  expect(taskSlug({ title: "Preço: R$ 10/mês?", body: "" })).toBe("preco-r-10-mes");
  expect(taskSlug({ title: "", body: "Buy the **map**\n\nand more" })).toBe("buy-the-map-and-more");
  expect(taskSlug({ title: "", body: "![](x.png)" })).toBe("task");
  const long = taskSlug({ title: "word ".repeat(40).trim(), body: "" });
  expect(long.length).toBeLessThanOrEqual(60);
  expect(long).toEndWith("-word");
});

test("the file and its comments follow the title, and the id stays", () => {
  const a = createTask(home, P, { title: "Map" });
  const b = createTask(home, P, { title: "map" });
  expect(md()).toEqual(["map-2.md", "map.md"]);
  addComment(home, P, a.id, { body: "one" });
  addComment(home, P, b.id, { body: "two" });
  updateTask(home, P, a.id, { title: "City map" });
  updateTask(home, P, b.id, { priority: "high" }); // the name does not change
  expect(md()).toEqual(["city-map.md", "map-2.md"]);
  expect(readdirSync(join(tasks, "comments")).sort()).toEqual(["city-map", "map-2"]);
  expect(readBoard(home, P).tasks.map((t) => [t.id, t.title, t.comments])).toEqual([
    [a.id, "City map", 1],
    [b.id, "map", 1],
  ]);
  updateTask(home, P, a.id, { title: "city map" }); // only the case
  expect(md()).toContain("city-map.md");
});

test("comments are named by when and who, and are edited, deleted and brought back by their id", () => {
  const t = createTask(home, P, { title: "Map" });
  const c = addComment(home, P, t.id, { body: "one" });
  addComment(home, P, t.id, { body: "two" });
  const dir = join(tasks, "comments", "map");
  expect(md(dir)).toHaveLength(2);
  expect(md(dir)[0]).toMatch(/^\d{4}-\d\d-\d\d-\d{4}/);
  editComment(home, P, t.id, c.id, { body: "ONE" });
  const gone = deleteComment(home, P, t.id, c.id);
  expect(listComments(home, P, t.id).map((x) => x.body)).toEqual(["two"]);
  addComment(home, P, t.id, gone);
  expect(listComments(home, P, t.id).find((x) => x.id === c.id)?.body).toBe("ONE");
});

test("a task deleted and brought back finds its comments, even under another folder", () => {
  const t = createTask(home, P, { title: "Map" });
  addComment(home, P, t.id, { body: "one" });
  const gone = deleteTask(home, P, t.id);
  createTask(home, P, { title: "Map" });
  createTask(home, P, { ...gone });
  expect(listComments(home, P, t.id)).toHaveLength(1);
  /* what another machine left in the old folder counts too */
  mkdirSync(join(tasks, "comments", "Old"));
  writeFileSync(join(tasks, "comments", "Old", "x.md"), `---\nid: "cabcdef"\ntask: "${t.id}"\n---\n\nthree\n`);
  expect(listComments(home, P, t.id)).toHaveLength(2);
  expect(readBoard(home, P).tasks.find((x) => x.id === t.id)?.comments).toBe(2);
});

test("files called by their ids are read, and named once without losing anything", () => {
  const t = createTask(home, P, { title: "Map", body: "text", labels: ["a"] });
  const c = addComment(home, P, t.id, { body: "one" });
  const dir = join(tasks, "comments", "map");
  const strip = (from: string, to: string) => {
    writeFileSync(from, readFileSync(from, "utf8").replace(/^(id|task): .*\n/gm, ""));
    renameSync(from, to);
  };
  strip(join(dir, md(dir)[0]!), join(dir, `${c.id}.md`));
  renameSync(dir, join(tasks, "comments", t.id));
  strip(join(tasks, "map.md"), join(tasks, `${t.id}.md`));
  writeFileSync(join(tasks, "tbroken1.md"), "not a task");
  const before = [readBoard(home, P).tasks, listComments(home, P, t.id)];
  expect(before[0]).toHaveLength(1);
  expect(before[1]).toHaveLength(1);
  expect(nameOldFiles(tasks)).toBe(2);
  expect(md()).toEqual(["map.md", "tbroken1.md"]);
  expect(readdirSync(join(tasks, "comments"))).toEqual(["map"]);
  expect([readBoard(home, P).tasks, listComments(home, P, t.id)]).toEqual(before);
  expect(nameOldFiles(tasks)).toBe(0);
});

test("the comments of a deleted task are named by what the activity says it was called", () => {
  const t = createTask(home, P, { title: "Gone map" });
  addComment(home, P, t.id, { body: "one" });
  deleteTask(home, P, t.id);
  renameSync(join(tasks, "comments", "gone-map"), join(tasks, "comments", t.id));
  nameOldFiles(tasks);
  expect(readdirSync(join(tasks, "comments"))).toEqual(["gone-map"]);
});

test("a note's image is called like the note", () => {
  const png = new Uint8Array([1]);
  const a = saveNoteImage(home, P, "image/png", png, "Trips/Ideias do mapa.md").name;
  const b = saveNoteImage(home, P, "image/png", png, "Trips/Ideias do mapa.md").name;
  expect(a).toMatch(/^ideias-do-mapa-\d{4}-\d\d-\d\d-\d{4}\.png$/);
  expect(b).not.toBe(a);
});
