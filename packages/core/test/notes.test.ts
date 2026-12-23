/* Notes: the title inside, the file in kebab-case, and the images and files they show (projects/notes.ts, note-links.ts). */
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addFile, addFolder, moveFile, transferFile } from "../src/projects/files.ts";
import {
  createNote,
  deleteNote,
  filesShown,
  listNotes,
  moveNote,
  nameOldNotes,
  noteImages,
  readNote,
  restoreNote,
  saveNote,
  saveNoteImage,
  searchNotes,
  transferNote,
} from "../src/projects/notes.ts";
import { createProject } from "../src/projects/projects.ts";

const home = mkdtempSync(join(tmpdir(), "forge-notes-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
let n = 0;
const project = () => {
  const id = `p${++n}`;
  createProject(home, { id, name: id });
  return { id, notes: join(home, "projects", id, "notes"), files: join(home, "projects", id, "files") };
};
const raw = (...p: string[]) => readFileSync(join(...p), "utf8");
const bytes = (s: string) => new Response(s).body!;

test("the file is in kebab-case and the title is kept inside", () => {
  const { id, notes } = project();
  const a = createNote(home, id, {
    path: "Reunião: às 9h?.md".replace(/[:?]/g, ""),
    title: "Reunião: às 9h?",
    body: "Oi",
  });
  expect(a).toMatchObject({ path: "reuniao-as-9h.md", title: "Reunião: às 9h?", body: "Oi" });
  expect(readNote(home, id, a.path)).toMatchObject({ title: "Reunião: às 9h?", body: "Oi" });
  saveNote(home, id, { path: a.path, body: "---\nnot: frontmatter\n---\n", base: a.mtime });
  expect(readNote(home, id, a.path)).toMatchObject({ title: "Reunião: às 9h?", body: "---\nnot: frontmatter\n---\n" });
  expect(() => createNote(home, id, { path: "x.md", title: "reunião: às 9h?" })).toThrow("already exists");
  /* another title that makes the same name */
  expect(createNote(home, id, { path: "Reuniao as 9h.md" }).path).toBe("reuniao-as-9h-2.md");
  expect(createNote(home, id, { path: "日本.md" })).toMatchObject({ path: "note.md", title: "日本" });
  expect(searchNotes(home, id, "title").hits).toEqual([]);
  expect(readdirSync(notes).sort()).toEqual(["note.md", "reuniao-as-9h-2.md", "reuniao-as-9h.md"]);
});

test("renaming follows the title; moving keeps the name", () => {
  const { id } = project();
  const a = createNote(home, id, { path: "Mapa.md", body: "x" });
  expect(moveNote(home, id, { from: a.path, to: a.path, title: "Ideias do Mapa" }).path).toBe("ideias-do-mapa.md");
  const before = readNote(home, id, "ideias-do-mapa.md").mtime;
  /* the same file, another title: a page with text to save is not out of date */
  expect(moveNote(home, id, { from: "ideias-do-mapa.md", to: "ideias-do-mapa.md", title: "Ideias do mapa" }).path).toBe(
    "ideias-do-mapa.md",
  );
  const now = readNote(home, id, "ideias-do-mapa.md");
  expect(now.title).toBe("Ideias do mapa");
  expect(Math.abs(now.mtime - before)).toBeLessThan(1);
  mkdirSync(join(home, "projects", id, "notes", "Viagem"));
  expect(moveNote(home, id, { from: "ideias-do-mapa.md", to: "Viagem/ideias-do-mapa.md" }).path).toBe(
    "Viagem/ideias-do-mapa.md",
  );
  expect(listNotes(home, id).entries.find((e) => e.kind === "note")?.title).toBe("Ideias do mapa");
});

test("notes from before get their names once, with their dates, order and text", () => {
  const { id, notes } = project();
  mkdirSync(join(notes, "Pasta A"), { recursive: true });
  writeFileSync(join(notes, "Sem título.md"), "texto\n");
  writeFileSync(join(notes, "Pasta A", "Olá.md"), "---\ntags: [a]\n---\ncorpo");
  writeFileSync(join(notes, "ready.md"), "como está");
  writeFileSync(join(notes, ".order.json"), JSON.stringify({ "": ["ready.md", "Sem título.md"] }));
  utimesSync(join(notes, "Sem título.md"), 1_700_000_000, 1_700_000_000);
  nameOldNotes(home, [id]);
  nameOldNotes(home, [id]);
  expect(statSync(join(notes, "sem-titulo.md")).mtimeMs).toBe(1_700_000_000_000);
  expect(readNote(home, id, "sem-titulo.md")).toMatchObject({ title: "Sem título", body: "texto\n" });
  expect(readNote(home, id, "Sem título.md").path).toBe("sem-titulo.md"); // an old link
  expect(raw(notes, "Pasta A", "ola.md")).toBe('---\ntitle: "Olá"\ntags: [a]\n---\ncorpo');
  expect(raw(notes, "ready.md")).toBe("como está");
  expect(JSON.parse(raw(notes, ".order.json"))).toEqual({ "": ["ready.md", "sem-titulo.md"] });
});

test("an image of the notes is deleted and comes back", () => {
  const { id } = project();
  const { path, name } = saveNoteImage(home, id, "image/png", new Uint8Array([1]));
  const trash = deleteNote(home, id, { path });
  expect(noteImages(home, id)).toEqual([]);
  restoreNote(home, id, trash);
  expect(noteImages(home, id).map((i) => i.name)).toEqual([name]);
  for (const bad of [".attachments/../a.md", ".attachments", ".order.json", ".attachments/x.txt"])
    expect(() => deleteNote(home, id, { path: bad })).toThrow();
});

test("a note keeps showing a file that moves, and the note that moves too", async () => {
  const { id, notes } = project();
  addFolder(home, id, { path: "refs" });
  await addFile(home, id, { folder: "refs", name: "Mapa (1) ção.png" }, bytes("img"));
  const link = "files/refs/Mapa%20%281%29%20%C3%A7%C3%A3o.png";
  const a = createNote(home, id, { path: "Mapa.md", body: `![a](../${link}) [x](../../files/no.png)` });
  expect([...filesShown(home, id)]).toEqual([["refs/Mapa (1) ção.png", "Mapa"]]);
  moveFile(home, id, { from: "refs/Mapa (1) ção.png", to: "refs/novo.png" });
  expect(readNote(home, id, a.path).body).toBe("![a](../files/refs/novo.png) [x](../../files/no.png)");
  const later = readNote(home, id, a.path).mtime - a.mtime; // an open page sees it
  expect(later).toBeGreaterThan(1);
  expect(later).toBeLessThan(10);
  moveFile(home, id, { from: "refs", to: "Fotos" });
  mkdirSync(join(notes, "dir"));
  moveNote(home, id, { from: a.path, to: `dir/${a.path}` });
  expect(readNote(home, id, "dir/mapa.md").body).toContain("![a](../../files/Fotos/novo.png)");
  moveNote(home, id, { from: "dir", to: "outra" });
  expect([...filesShown(home, id).keys()]).toContain("Fotos/novo.png");
});

test("between projects, neither side loses the image", async () => {
  const [a, b] = [project(), project()];
  await addFile(home, a.id, { folder: "", name: "x.png" }, bytes("one"));
  await addFile(home, b.id, { folder: "", name: "x.png" }, bytes("other"));
  createNote(home, a.id, { path: "Uma.md", body: "![](../files/x.png)" });
  createNote(home, a.id, { path: "Duas.md", body: "![](../files/x.png)" });
  transferNote(home, { fromProject: a.id, toProject: b.id, from: "uma.md", to: "uma.md" });
  expect(readNote(home, b.id, "uma.md").body).toBe("![](../files/x%20%282%29.png)");
  expect(raw(b.files, "x (2).png")).toBe("one");
  expect(existsSync(join(a.files, "x.png"))).toBe(true);
  transferFile(home, { fromProject: a.id, toProject: b.id, from: "x.png", to: "y.png" });
  expect(readNote(home, a.id, "duas.md").body).toBe("![](.attachments/x.png)");
  expect(raw(a.notes, ".attachments", "x.png")).toBe("one");
});
