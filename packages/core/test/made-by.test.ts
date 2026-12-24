/* Who created each thing: what an agent creates keeps its name through every change, and nothing sent can claim one. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childrenOf, createIntent, getIntent, listIntents, proposeProfile } from "../src/flow/intents.ts";
import { decideOn, proposeSplit } from "../src/flow/split.ts";
import { cleanTaskWidget, entriesOf, matching, TASK_WIDGET } from "../src/profile/task-groups.ts";
import { readActivity } from "../src/projects/activity.ts";
import { addComment, deleteComment, editComment, listComments } from "../src/projects/comments.ts";
import { listPlaces } from "../src/projects/explorer.ts";
import {
  addFile,
  deleteFile,
  filesDir,
  listFiles,
  moveFile,
  restoreFile,
  transferFile,
} from "../src/projects/files.ts";
import { asAgent } from "../src/projects/made-by.ts";
import {
  createNote,
  deleteNote,
  listNotes,
  moveNote,
  readNote,
  restoreNote,
  saveNote,
  transferNote,
} from "../src/projects/notes.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { createTask, deleteTask, readBoard, updateTask } from "../src/projects/tasks.ts";

const root = mkdtempSync(join(tmpdir(), "forge-made-by-"));
const home = join(root, "home");
const P = "finannze";
const Q = "acme-portal";
const AI = "claude-code";
const ai = <T>(run: () => T) => asAgent(AI, run);
beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, P, { folder: root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function* bytes(s: string) {
  yield new TextEncoder().encode(s);
}
const task = (id: string, p = P) => readBoard(home, p).tasks.find((x) => x.id === id);

describe("tasks and comments", () => {
  test("the mark stays after an edit, and comes back with an undo", () => {
    const made = ai(() => createTask(home, P, { title: "By the agent" }));
    expect(made.madeBy).toBe(AI);
    updateTask(home, P, made.id, { title: "Changed by hand", body: "text" });
    expect(task(made.id)?.madeBy).toBe(AI);
    const gone = deleteTask(home, P, made.id);
    createTask(home, P, { ...gone });
    expect(task(made.id)?.madeBy).toBe(AI);
  });
  test("what the user creates has none, whatever is sent, and an agent's change does not add one", () => {
    const mine = createTask(home, P, { title: "Mine", madeBy: AI });
    expect(mine.madeBy).toBeNull();
    ai(() => updateTask(home, P, mine.id, { title: "Still mine" }));
    expect(task(mine.id)?.madeBy).toBeNull();
    expect(addComment(home, P, mine.id, { body: "x", madeBy: AI }).madeBy).toBeNull();
  });
  test("a comment", () => {
    const { id } = createTask(home, P, { title: "Mine" });
    const c = ai(() => addComment(home, P, id, { body: "from the agent" }));
    editComment(home, P, id, c.id, { body: "edited" });
    expect(listComments(home, P, id)[0]?.madeBy).toBe(AI);
    addComment(home, P, id, { ...deleteComment(home, P, id, c.id) });
    expect(listComments(home, P, id)[0]?.madeBy).toBe(AI);
  });
});

test("a note keeps it when saved, renamed, moved to another project, deleted and restored", () => {
  const { path } = ai(() => createNote(home, P, { path: "plan.md", title: "Plan", body: "one" }));
  saveNote(home, P, { path, body: "two" });
  expect(readNote(home, P, path)).toMatchObject({ madeBy: AI, title: "Plan", body: "two" });
  const renamed = moveNote(home, P, { from: path, to: path, title: "The plan" }).path;
  const there = transferNote(home, { fromProject: P, toProject: Q, from: renamed, to: renamed }).path;
  restoreNote(home, Q, deleteNote(home, Q, { path: there }));
  expect(readNote(home, Q, there)).toMatchObject({ madeBy: AI, title: "The plan" });
  createNote(home, Q, { path: "mine.md", title: "Mine", body: "" });
  const list = listNotes(home, Q).entries;
  expect(list.find((e) => e.path === there)?.madeBy).toBe(AI);
  expect(list.find((e) => e.path === "mine.md")?.madeBy).toBeUndefined();
});

test("a file keeps it when moved, deleted and restored; its record is never listed nor left behind", async () => {
  const { path } = await ai(() => addFile(home, P, { name: "report.txt", folder: "" }, bytes("x")));
  await addFile(home, P, { name: "mine.txt", folder: "" }, bytes("x"));
  const of = (p: string, name: string) => listFiles(home, p).entries.find((e) => e.path === name);
  expect(of(P, path)?.madeBy).toBe(AI);
  expect(of(P, "mine.txt")?.madeBy).toBeUndefined();
  const moved = moveFile(home, P, { from: path, to: "final.txt" }).path;
  const there = transferFile(home, { fromProject: P, toProject: Q, from: moved, to: moved }).path;
  restoreFile(home, Q, deleteFile(home, Q, { path: there }));
  expect(of(Q, there)?.madeBy).toBe(AI);
  expect(listFiles(home, Q).entries.some((e) => e.path.includes("made-by"))).toBe(false);
  expect(readdirSync(filesDir(home, P)).filter((f) => f.endsWith(".made-by"))).toEqual([]);
});

test("the Files page knows who created the notes, tasks and comments it shows", () => {
  const { id } = ai(() => createTask(home, P, { title: "By the agent" }));
  ai(() => addComment(home, P, id, { body: "c" }));
  ai(() => createNote(home, P, { path: "a.md", title: "A", body: "" }));
  createNote(home, P, { path: "b.md", title: "B", body: "" });
  const all = listPlaces(home, P);
  expect(all.find((e) => e.path === ":notes/a.md")).toMatchObject({ title: "A", madeBy: AI });
  expect(all.find((e) => e.path === ":notes/b.md")?.madeBy).toBeNull();
  expect(all.find((e) => e.task === id && !e.comment && e.kind === "file")?.madeBy).toBe(AI);
  expect(all.find((e) => e.task === id && e.comment)?.madeBy).toBe(AI);
});

describe("intents", () => {
  test("marked by who created them, not by who worked on them", () => {
    const mine = createIntent(home, P, { idea: "Mine" }, { via: "ui" }).intent;
    proposeProfile(home, P, mine.ref, { profile: "bugfix", type: "fix", title: "T", reason: "R" }, { via: AI });
    expect(getIntent(home, P, mine.ref).madeBy).toBeNull();
    const its = createIntent(home, P, { idea: "The agent's" }, { via: AI }).intent;
    expect(its.madeBy).toBe(AI);
    expect(listIntents(home, P).filter((i) => i.madeBy)).toHaveLength(1);
  });
  test("of a split the user confirmed, those the agent proposed", () => {
    const { ref } = createIntent(home, P, { idea: "Large" }, { via: "ui" }).intent;
    const item = (key: string) => ({
      key,
      title: key,
      description: `About ${key}`,
      profile: "feature",
      type: "feat",
      reason: "Why",
      depends_on: [],
    });
    decideOn(home, P, ref, { what: "triage", verdict: "split" }, { via: "ui" });
    proposeSplit(home, P, ref, { overview: "All", items: [item("one"), item("two")] }, { via: AI });
    decideOn(home, P, ref, { what: "split", version: 1, items: [item("one"), item("added")] }, { via: "ui" });
    const made = Object.fromEntries(childrenOf(home, P, ref).map((c) => [c.key, c.madeBy]));
    expect(made).toEqual({ one: AI, added: null });
  });
});

test("the activity says which agent did it, and does not join it with what the user did", () => {
  const { id } = createTask(home, P, { title: "Mine" });
  updateTask(home, P, id, { title: "a" });
  ai(() => updateTask(home, P, id, { title: "b" }));
  updateTask(home, P, id, { title: "c" });
  const edits = readActivity(home, P).filter((e) => e.kind === "task.edited" && e.ref?.task === id);
  expect(edits.map((e) => e.by ?? null)).toEqual([null, AI, null]);
});

test("the Tasks widget filters by it, and a choice saved before it existed still works", () => {
  ai(() => createTask(home, P, { title: "By the agent" }));
  const entries = entriesOf([P], { [P]: readBoard(home, P) });
  const { madeBy: _, ...old } = TASK_WIDGET;
  expect(cleanTaskWidget(old).madeBy).toEqual([]);
  const only = (madeBy: ("ai" | "user")[]) => matching(entries, { ...TASK_WIDGET, madeBy }, "", new Date()).length;
  expect(only(["ai"])).toBe(1);
  expect(only(["ai"]) + only(["user"])).toBe(only([]));
});
