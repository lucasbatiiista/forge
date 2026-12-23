/* The rest of a project's implementation folder, and its implementation folder, as the Files tab shows them: only to look at. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIntent } from "../src/flow/intents.ts";
import { addComment } from "../src/projects/comments.ts";
import { listCode, listPlaces, onDisk, placeFile, placePaths } from "../src/projects/explorer.ts";
import { listFiles } from "../src/projects/files.ts";
import { createNote, saveNoteImage } from "../src/projects/notes.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { createTask } from "../src/projects/tasks.ts";
import { revealCommand } from "../src/ui-server/launch.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-explorer-"));
const home = join(root, "home");
const code = join(root, "code");
const P = "finannze";
beforeEach(() => {
  for (const d of [home, code]) rmSync(d, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(join(code, "src", "node_modules"), { recursive: true });
  mkdirSync(join(code, ".git"));
  writeFileSync(join(code, "src", "a.ts"), "export {}");
  writeFileSync(join(code, ".env"), "A=1");
  writeFileSync(join(root, "secret.txt"), "no");
  symlinkSync(join(root, "secret.txt"), join(code, "link.txt"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const names = (list: { path: string }[]) => list.map((e) => e.path).sort();

test("notes, tasks and intents show as the files they are, with the name Forge gives them", () => {
  const note = createNote(home, P, { path: "Ideas.md", body: "x" });
  saveNoteImage(home, P, "image/png", new Uint8Array([137, 80, 78, 71]));
  const task = createTask(home, P, { title: "", body: "Buy the **map**" });
  addComment(home, P, task.id, { body: "hello" });
  writeSettings(home, P, { folder: code }); // an intent needs one
  const { intent } = createIntent(home, P, { title: "Monthly report" }, { via: "ui" });
  const all = listPlaces(home, P);
  const by = new Map(all.map((e) => [e.path, e]));
  expect(by.get(`:notes/${note.path}`)?.kind).toBe("file");
  expect(all.some((e) => e.path.startsWith(":notes/.attachments/") && e.kind === "file")).toBe(true);
  expect(by.get(":tasks/buy-the-map.md")?.task).toBe(task.id);
  expect(by.get(":tasks/buy-the-map.md")?.title).toBe("Buy the map");
  expect(by.get(":tasks/comments/buy-the-map")).toMatchObject({ task: task.id, title: "Buy the map" });
  expect(all.find((e) => e.path.startsWith(":tasks/comments/buy-the-map/"))?.comment).toMatch(/^c[a-z0-9]+$/);
  expect(all.some((e) => e.path.startsWith(":activity/") && e.path.endsWith(".jsonl"))).toBe(true);
  expect(by.get(":root/pulse.md")?.kind).toBe("file");
  expect(all.some((e) => /^:root\/(notes|tasks|files|work)/.test(e.path))).toBe(false);
  expect(by.get(`:intents/${intent.ref}`)?.title).toBe("Monthly report");
  expect(by.has(`:intents/${intent.ref}/intent.yaml`)).toBe(true);
  expect(listFiles(home, P).entries).toEqual([]);
});

test("a place with nothing in it, and an implementation folder that is not set, do not show", () => {
  const all = names(listPlaces(home, "travel-map"));
  expect(all).not.toContain(":tasks");
  expect(all).not.toContain(":code");
  expect(names(listPlaces(home, "_general"))).not.toContain(":intents");
});

test("the implementation folder is read a folder at a time, and nothing outside it", () => {
  writeSettings(home, P, { folder: code });
  expect(names(listPlaces(home, P)).filter((p) => p.startsWith(":code"))).toEqual([":code"]);
  expect(placePaths(home, P)[":code"]).toEndWith("/code");
  expect(placePaths(home, P)[""]).toEndWith("/projects/finannze");
  expect(placePaths(home, "travel-map")[":code"]).toBeUndefined();
  expect(names(listCode(home, P, ":code").entries)).toEqual([":code/.env", ":code/src"]);
  expect(names(listCode(home, P, ":code/src").entries)).toEqual([":code/src/a.ts"]);
  expect(placeFile(home, P, ":code/src/a.ts")).toEndWith("/code/src/a.ts");
  for (const bad of [":code/../secret.txt", ":code/link.txt", ":code/.git/config", ":code/src", ":notes/../pulse.md"])
    expect(() => placeFile(home, P, bad)).toThrow("no ");
  for (const bad of [":nowhere/a", ":notes", ":tasks/.hidden", ":notes/.order.json"])
    expect(() => placeFile(home, P, bad)).toThrow("no file");
  expect(() => listCode(home, P, ":code/..")).toThrow("no ");
});

test("the server lists, reads and never changes them", async () => {
  writeSettings(home, P, { folder: code });
  createNote(home, P, { path: "Ideas.md", body: "text" });
  const server = startUi(home, 0);
  const at = `http://127.0.0.1:${server.port}/api/projects/${P}/files`;
  const post = (what: string, body: unknown) =>
    fetch(`${at}/${what}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(names((await (await fetch(at)).json()).data.places)).toContain(":notes/ideas.md");
    expect(names((await (await fetch(`${at}/code?dir=:code/src`)).json()).data.entries)).toEqual([":code/src/a.ts"]);
    const raw = await fetch(`${at}/raw?path=${encodeURIComponent(":notes/ideas.md")}`);
    expect(await raw.text()).toContain("text");
    expect((await post("delete", { path: ":notes/ideas.md" })).ok).toBe(false);
    expect((await post("move", { from: ":notes/ideas.md", to: "Ideas.md" })).ok).toBe(false);
    expect((await fetch(`${at}/raw?path=${encodeURIComponent(":notes/ideas.md")}`)).ok).toBe(true);
  } finally {
    server.stop(true);
  }
});

test("what is on the page is found on the disk, to be shown outside", () => {
  const own = join(home, "projects", P);
  expect(onDisk(home, P, "")).toEqual({ at: own, folder: true });
  expect(onDisk(home, P, ":files")).toEqual({ at: own, folder: true }); // nothing kept yet
  expect(onDisk(home, P, ":intents")).toEqual({ at: own, folder: true });
  mkdirSync(join(own, "files", "refs"), { recursive: true });
  writeFileSync(join(own, "files", "refs", "a, b.png"), "x");
  expect(onDisk(home, P, ":files").at).toBe(join(own, "files"));
  expect(onDisk(home, P, "refs/a, b.png")).toEqual({ at: join(own, "files", "refs", "a, b.png"), folder: false });
  expect(onDisk(home, P, ":root/pulse.md")).toEqual({ at: join(own, "pulse.md"), folder: false });
  for (const bad of ["nope.png", "../pulse.md", ":root/../../x", ":nope", ":code", ":notes/.."])
    expect(() => onDisk(home, P, bad)).toThrow();
});

test("each system's file manager gets its own command, and never runs the file", () => {
  const env = (platform: NodeJS.Platform, wsl = false, has: string[] = []) => ({
    platform,
    wsl,
    which: (c: string) => (has.includes(c) ? c : null),
  });
  const wsl = env("linux", true, ["explorer.exe", "wslpath"]);
  expect(revealCommand("C:\\a b\\c.bat", false, wsl)).toEqual(["explorer.exe", "/select,", "C:\\a b\\c.bat"]);
  expect(revealCommand("C:\\a\\b,c.png", false, wsl)).toEqual(["explorer.exe", "C:\\a"]);
  expect(revealCommand("C:\\a", true, env("win32"))).toEqual(["explorer", "C:\\a"]);
  expect(revealCommand("/a/b.sh", false, env("darwin"))).toEqual(["open", "-R", "/a/b.sh"]);
  expect(revealCommand("/a/b.sh", false, env("linux", false, ["xdg-open"]))).toEqual(["xdg-open", "/a"]);
  expect(revealCommand("/a", true, env("linux"))).toBeNull();
});
