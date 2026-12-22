/* An intent's title: the agent writes a brief one in place of the beginning of the idea. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIntent, decide, proposeProfile, TITLE_MAX } from "../src/flow/intents.ts";
import { writeSettings } from "../src/projects/settings.ts";

const root = mkdtempSync(join(tmpdir(), "forge-title-"));
const home = join(root, "home");
const P = "finannze";
const ui = { via: "ui" };
const agent = { via: "claude-code" };
const IDEA =
  "I would like a system with sign in, a list of English modules with grammar, a sales page and a way to watch";
const better = { profile: "feature", type: "feat", title: "Online English course", reason: "x" };
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, P, { folder: root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const create = (more = {}) => createIntent(home, P, { idea: IDEA, ...more }, ui).intent;

test("the agent's title replaces the automatic one at once, and stays when the user splits", () => {
  const i = create();
  expect(i.title).toStartWith("I would like a system");
  expect(proposeProfile(home, P, i.ref, better, agent).title).toBe("Online English course");
  expect(decide(home, P, i.ref, { what: "triage", verdict: "split" }, ui)).toMatchObject({
    title: "Online English course",
    ref: i.ref,
    origin: { text: IDEA },
  });
});
test("a title the user wrote changes only when they confirm it", () => {
  const i = create({ title: "My course" });
  expect(proposeProfile(home, P, i.ref, better, agent)).toMatchObject({
    title: "My course",
    proposal: { title: "Online English course" },
  });
  const named = { what: "triage", verdict: "split", title: "Course, version 1" };
  expect(decide(home, P, i.ref, named, ui).title).toBe("Course, version 1");
});
test("a second proposal does not undo the first title, and a long one is refused", () => {
  const i = create();
  proposeProfile(home, P, i.ref, better, agent);
  expect(proposeProfile(home, P, i.ref, { ...better, title: "Another" }, agent).title).toBe("Online English course");
  expect(TITLE_MAX).toBeGreaterThan(80);
  expect(() => proposeProfile(home, P, i.ref, { ...better, title: "x".repeat(81) }, agent)).toThrow("the title");
});
