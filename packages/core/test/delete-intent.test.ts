/* Deleting a canceled intent: out of the lists and the activity, and back whole with an Undo. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteIntent, restoreIntent } from "../src/flow/delete.ts";
import { cancelIntent, createIntent, getIntent, listIntents } from "../src/flow/intents.ts";
import { readActivity } from "../src/projects/activity.ts";
import { writeSettings } from "../src/projects/settings.ts";

const root = mkdtempSync(join(tmpdir(), "forge-delete-"));
const home = join(root, "home");
const P = "finannze";
const UI = { via: "ui" };
beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, P, { folder: root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const start = (idea: string, more = {}) => createIntent(home, P, { idea, ...more }, UI).intent.ref;
const refs = () => listIntents(home, P).map((i) => i.ref);
const said = (ref: string) => readActivity(home, P, 500).filter((e) => e.ref?.intent === ref).length;

test("only a canceled one; it leaves the list, the activity and the conversation, and the Undo brings all back", () => {
  const ref = start("By mistake");
  const other = start("Stays");
  expect(() => deleteIntent(home, P, ref)).toThrow("only a canceled intent");
  cancelIntent(home, P, ref, UI);
  const talk = join(home, "local", "agents", P);
  mkdirSync(talk, { recursive: true });
  for (const f of [`${ref}.json`, `${ref}.jsonl`, `${other}.jsonl`]) writeFileSync(join(talk, f), "{}");
  const events = said(ref);
  expect(events).toBeGreaterThan(1);

  const { trash } = deleteIntent(home, P, ref);
  expect(refs()).toEqual([other]);
  expect(said(ref)).toBe(0);
  expect(said(other)).toBe(1);
  expect(existsSync(join(talk, `${ref}.jsonl`))).toBe(false);
  expect(existsSync(join(talk, `${other}.jsonl`))).toBe(true);

  restoreIntent(home, P, trash);
  expect(getIntent(home, P, ref).status).toBe("canceled");
  expect(said(ref)).toBe(events);
  expect(existsSync(join(talk, `${ref}.jsonl`))).toBe(true);
  expect(() => restoreIntent(home, P, trash)).toThrow("nothing to restore");
  expect(() => restoreIntent(home, P, "../../x")).toThrow("nothing to restore");
});

test("its number is not used again", () => {
  const ref = start("Last one");
  cancelIntent(home, P, ref, UI);
  deleteIntent(home, P, ref);
  expect(getIntent(home, P, start("Next one")).id).not.toBe(ref.slice(0, 4));
});

test("the type chosen when it is created skips the triage", () => {
  const i = getIntent(home, P, start("The total is wrong", { profile: "bugfix", type: "fix" }));
  expect(i.stages[0]).toMatchObject({ id: "triage", state: "done" });
  expect(i).toMatchObject({ profile: "bugfix", type: "fix" });
});
