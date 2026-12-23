/* A project's own files: kept, listed, organized, served, and left out of the sync when too big. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readActivity } from "../src/projects/activity.ts";
import { areaCounts } from "../src/projects/areas.ts";
import {
  addFile,
  addFolder,
  deleteFile,
  fileAt,
  filesSignature,
  listFiles,
  moveFile,
  orderFiles,
  restoreFile,
  SYNC_MAX,
  safeName,
  transferFile,
} from "../src/projects/files.ts";
import { createNote, noteImages, saveNoteImage } from "../src/projects/notes.ts";
import { renameProject } from "../src/projects/projects.ts";
import { enableSync, runSync } from "../src/sync/sync.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-files-"));
const home = join(root, "home");
const P = "finannze";
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function* bytes(s: string | Uint8Array) {
  yield typeof s === "string" ? new TextEncoder().encode(s) : s;
}
const add = (name: string, folder = "", body: string | Uint8Array = "x") =>
  addFile(home, P, { name, folder }, bytes(body));
const paths = () =>
  listFiles(home, P)
    .entries.map((e) => e.path)
    .sort();

test("names are made safe, and a taken one gets a number whatever its case", async () => {
  expect(safeName('../a:b?"c.png')).toBe("-a-b--c.png");
  expect(safeName("con.txt")).toBe("_con.txt");
  expect(safeName("...")).toBe("file");
  expect((await add("Map.png")).path).toBe("Map.png");
  expect((await add("map.png")).path).toBe("map (2).png");
  expect(paths()).toEqual(["Map.png", "map (2).png"]);
});

test("an empty file, an unknown folder and a path that leaves are refused, and leave nothing behind", async () => {
  await expect(add("a.png", "", "")).rejects.toThrow("empty");
  const short = addFile(home, P, { name: "a.png", size: 9 }, bytes("x"));
  await expect(short).rejects.toThrow("whole");
  await expect(add("a.png", "nowhere")).rejects.toThrow("no folder");
  await expect(add("a.png", "../../x")).rejects.toThrow("name");
  expect(() => fileAt(home, P, "../project.yaml")).toThrow();
  expect(() => listFiles(home, "nope")).toThrow("no project");
  expect(readdirSync(join(home, "local", "uploads"))).toEqual([]);
  expect(paths()).toEqual([]);
});

test("a link is not listed nor followed", async () => {
  await add("a.png");
  const dir = join(home, "projects", P, "files");
  writeFileSync(join(root, "secret.txt"), "s");
  symlinkSync(join(root, "secret.txt"), join(dir, "link.txt"));
  symlinkSync(root, join(dir, "out"));
  expect(paths()).toEqual(["a.png"]);
  expect(() => fileAt(home, P, "link.txt")).toThrow("no file");
  expect(() => fileAt(home, P, "out/secret.txt")).toThrow("no file");
});

test("folders, moving, renaming, deleting and undoing, even after the project's id changed", async () => {
  addFolder(home, P, { path: "refs" });
  expect(() => addFolder(home, P, { path: "Refs" })).toThrow("exists");
  await add("a.png");
  await add("b.png", "refs");
  const before = filesSignature(join(home, "projects", P));
  moveFile(home, P, { from: "a.png", to: "refs/a.png" });
  expect(filesSignature(join(home, "projects", P))).not.toBe(before);
  expect(() => moveFile(home, P, { from: "refs/a.png", to: "refs/B.png" })).toThrow("exists");
  expect(moveFile(home, P, { from: "refs/a.png", to: "refs/A.png" }).path).toBe("refs/A.png");
  expect(() => moveFile(home, P, { from: "refs", to: "refs/in" })).toThrow("inside itself");
  const gone = deleteFile(home, P, { path: "refs" });
  expect(paths()).toEqual([]);
  renameProject(home, P, "money");
  restoreFile(home, "money", gone);
  expect(listFiles(home, "money").entries).toHaveLength(3);
});

test("the order of a folder is kept, follows renames and moves, and changes the live signature", async () => {
  addFolder(home, P, { path: "refs" });
  for (const n of ["a.png", "b.png", "c.png"]) await add(n);
  const at = () => listFiles(home, P).order;
  const before = filesSignature(join(home, "projects", P));
  orderFiles(home, P, { order: ["refs", "c.png", "a.png", "b.png", "gone.png"] });
  expect(at()).toEqual({ "": ["refs", "c.png", "a.png", "b.png"] });
  expect(filesSignature(join(home, "projects", P))).not.toBe(before);
  moveFile(home, P, { from: "a.png", to: "refs/a.png", order: ["a.png"] });
  moveFile(home, P, { from: "refs", to: "Mapa" });
  moveFile(home, P, { from: "c.png", to: "z.png" });
  expect(at()).toEqual({ "": ["Mapa", "z.png", "b.png"], Mapa: ["a.png"] });
  moveFile(home, P, { from: "b.png", to: "b.png", order: ["Mapa", "b.png", "z.png"] });
  expect(at()[""]).toEqual(["Mapa", "b.png", "z.png"]);
});

test("between projects, and without one: the folder's order goes along and both sides say it", async () => {
  addFolder(home, P, { path: "refs" });
  for (const n of ["a.png", "b.png"]) await add(n, "refs");
  orderFiles(home, P, { dir: "refs", order: ["b.png", "a.png"] });
  transferFile(home, { fromProject: P, toProject: "_general", from: "refs", to: "refs" });
  expect(paths()).toEqual([]);
  expect(listFiles(home, "_general").order).toEqual({ refs: ["b.png", "a.png"] });
  expect(fileAt(home, "_general", "refs/a.png").file).toBe(join(home, "files", "refs", "a.png"));
  expect(readActivity(home, P, 1)[0]?.ref).toEqual({ path: "refs", project: "_general", way: "to" });
  expect(readActivity(home, "_general", 1)[0]?.ref).toEqual({ path: "refs", project: P, way: "from" });
  await addFile(home, "travel-map", { name: "a.png" }, bytes("x"));
  const back = { fromProject: "_general", toProject: "travel-map", from: "refs/a.png", to: "A.png" };
  expect(() => transferFile(home, back)).toThrow("exists");
});

test("several files added to a folder are one line of the activity", async () => {
  await add("a.png");
  await add("b.png");
  addFolder(home, P, { path: "refs" });
  await add("c.png", "refs");
  expect(readActivity(home, P, 3).map((e) => [e.kind, e.ref?.path, e.n])).toEqual([
    ["file.added", "refs/c.png", undefined],
    ["folder.created", "refs", undefined],
    ["file.added", "b.png", 2],
  ]);
});

test("the images of the notes come with the note that shows them", () => {
  const shown = saveNoteImage(home, P, "image/png", new Uint8Array([1]));
  const lost = saveNoteImage(home, P, "image/png", new Uint8Array([1]));
  createNote(home, P, { path: "Mapa.md", body: `![](.attachments/${shown.name})` });
  expect(Object.fromEntries(noteImages(home, P).map((i) => [i.name, i.note]))).toMatchObject({
    [shown.name]: "mapa.md",
    [lost.name]: null,
  });
});

test("a file too big for git stays on its machine, and two machines never undo each other", async () => {
  await add("small.png");
  await add("big [1].glb", "", new Uint8Array(SYNC_MAX + 1));
  await add("big 1.glb");
  await addFile(home, "_general", { name: "loose.glb" }, bytes(new Uint8Array(SYNC_MAX + 1)));
  const local = listFiles(home, P).entries.filter((e) => e.local);
  expect(local.map((e) => e.path)).toEqual(["big [1].glb"]);
  const git = (at: string, ...args: string[]) => Bun.spawnSync(["git", "-C", at, ...args]).stdout.toString();
  const remote = join(root, "remote.git");
  Bun.spawnSync(["git", "init", "-q", "--bare", remote]);
  const other = join(root, "other");
  mkdirSync(other);
  await enableSync(home, remote);
  await enableSync(other, remote);
  await runSync(home);
  await runSync(other);
  const sent = git(other, "ls-files", "-z").split("\0");
  const has = (p: string) => sent.includes(`projects/${P}/files/${p}`);
  expect([has("small.png"), has("big 1.glb"), has("big [1].glb"), sent.includes("files/loose.glb")]).toEqual([
    true,
    true,
    false,
    false,
  ]);
  const commits = git(remote, "rev-list", "--all", "--count");
  for (const at of [home, other, home, other]) await runSync(at);
  expect(git(remote, "rev-list", "--all", "--count")).toBe(commits);
  expect(paths()).toEqual(["big 1.glb", "big [1].glb", "small.png"]);
}, 30_000);

test("an area with files of no project counts them, whatever their folder is called", async () => {
  addFolder(home, "_general", { path: "comments" });
  await addFile(home, "_general", { name: "a.png", folder: "comments" }, bytes("x"));
  orderFiles(home, "_general", { order: ["comments"] });
  expect(areaCounts(home, []).personal?.files).toBe(1);
});

test("the API: upload, read, a part, a download, and nothing that runs", async () => {
  const server = startUi(home, 0);
  const at = `http://127.0.0.1:${server.port}/api/projects/${P}/files`;
  const put = (name: string, body: string, headers = {}) =>
    fetch(`${at}?name=${encodeURIComponent(name)}`, { method: "POST", body, headers });
  try {
    expect((await (await put("página.svg", "<svg>olá</svg>")).json()).data.path).toBe("página.svg");
    const raw = `${at}/raw?path=${encodeURIComponent("página.svg")}`;
    const r = await fetch(raw);
    expect(await r.text()).toBe("<svg>olá</svg>");
    expect(r.headers.get("content-security-policy")).toStartWith("sandbox");
    const part = await fetch(raw, { headers: { Range: "bytes=0-3" } });
    expect([part.status, await part.text(), part.headers.get("content-range")]).toEqual([206, "<svg", "bytes 0-3/15"]);
    expect((await fetch(`${raw}&download`)).headers.get("content-disposition")).toContain("p%C3%A1gina.svg");
    await put("page.html", "<script>1</script>");
    expect((await fetch(`${at}/raw?path=page.html`)).headers.get("content-type")).toStartWith("text/plain");
    expect((await put("x.png", "x", { Origin: "https://evil.test" })).status).toBe(403);
    expect((await (await fetch(at)).json()).data.entries).toHaveLength(2);
    expect(readFileSync(join(home, "projects", P, "files", "página.svg"), "utf8")).toBe("<svg>olá</svg>");
  } finally {
    await server.stop(true);
  }
});
