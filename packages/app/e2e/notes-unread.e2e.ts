/* Notes that cannot be read: their project stays in the Notes page and says so, in the window. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { accessSync, chmodSync, constants, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openForge } from "./forge.ts";

const NOTHING = "The notes could not be read.";
const SOME = "Some notes could not be read.";
const AGAIN = "Try again";
const ASIDE = 'Some projects have notes that could not be read. Use "Try again" in the list.';
const EMPTY = "No notes yet";
const PROJECTS = ["No project", "Acme Portal", "Broken one", "Finannze", "Home server", "Spanish B2", "3D travel map"];

const ACME = "projects/acme-portal/notes";
const FINANNZE = "projects/finannze/notes";
const SPANISH = "projects/spanish-b2/notes";

let forge: Awaited<ReturnType<typeof openForge>>;
let closed: { file: string; mode: number }[] = [];
beforeEach(async () => {
  forge = await openForge({
    [`${ACME}/alpha.md`]: "# Alpha\n",
    [`${FINANNZE}/gamma.md`]: "# Gamma\n",
    [`${SPANISH}/beta.md`]: "# Beta\n",
  });
});
afterEach(async () => {
  reopen(); // also when the test fails: the data can then be removed
  await forge?.close();
});

/** Nobody reads this folder or file until `reopen`. */
const close = (path: string) => {
  const file = join(forge.home, path);
  closed.push({ file, mode: statSync(file).mode & 0o777 });
  chmodSync(file, 0o000);
  let opens = true;
  try {
    accessSync(file, constants.R_OK);
  } catch {
    opens = false;
  }
  if (opens) throw new Error("root reads everything: run the tests as another user");
};
/** Everything that was closed, or only what has `part` in its path. */
const reopen = (part = "") => {
  for (const { file, mode } of closed.filter((c) => c.file.includes(part))) chmodSync(file, mode);
  closed = closed.filter((c) => !c.file.includes(part));
};
/** As when something changes in Forge: the engine tells the page, which reads again. */
const change = async (name: string) => {
  writeFileSync(join(forge.home, SPANISH, `${name}.md`), "x\n");
  await until(name, async () => (await under("Spanish B2")).includes(name));
};

const list = () => forge.page.execute(() => document.querySelector<HTMLElement>("main aside")?.innerText ?? "");
/** What the list shows of a project, below its name; nothing when the project is not in it. */
const under = async (project: string) => {
  const lines = (await list()).split("\n");
  const from = lines.findIndex((l) => l.includes(project));
  if (from < 0) return "";
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => PROJECTS.some((p) => l.includes(p)));
  return (to < 0 ? rest : rest.slice(0, to)).join("\n");
};
const until = async (what: string, so: () => Promise<boolean>) => {
  try {
    await forge.page.waitUntil(so);
  } catch {
    throw new Error(`not so: ${what}. The list shows:\n${await list()}`);
  }
};
const shows = (project: string, text: string) =>
  until(`“${text}” below “${project}”`, async () => (await under(project)).includes(text));
const warns = async (project: string, text: string) => {
  await shows(project, text);
  await shows(project, AGAIN);
};
const times = async (text: string) => (await list()).split(text).length - 1;
const noWarning = () =>
  until("no warning", async () => (await times(NOTHING)) + (await times(SOME)) + (await times(AGAIN)) === 0);
const again = () => forge.page.$(`(//main//aside//button[normalize-space()='${AGAIN}'])[1]`);

test("C17: projects whose folder of notes does not open are in the list, each with the warning and Try again", async () => {
  close(ACME);
  close(FINANNZE);
  await forge.go("Notes");
  await warns("Acme Portal", NOTHING);
  await warns("Finannze", NOTHING);
  expect([await times(NOTHING), await times(SOME), await times(AGAIN)]).toEqual([2, 0, 2]);
  /* not read is not empty */
  expect(await under("Acme Portal")).not.toContain(EMPTY);
  expect(await under("Finannze")).not.toContain(EMPTY);
  expect(await under("Spanish B2")).toContain("beta");

  /* pressing it while they are closed keeps them there */
  await again().click();
  await warns("Acme Portal", NOTHING);
  await warns("Finannze", NOTHING);

  /* a folder that opens is a change the engine tells: the page may read it before the button is pressed */
  reopen();
  try {
    if (await again().isExisting()) await again().click();
  } catch {} // it went away meanwhile
  await noWarning();
  await shows("Acme Portal", "alpha");
  await shows("Finannze", "gamma");
});

test("C17: what a project already showed stays when its folder stops opening", async () => {
  await forge.go("Notes");
  await shows("Acme Portal", "alpha");
  await shows("Finannze", "gamma");
  expect([await times(NOTHING), await times(SOME), await times(AGAIN)]).toEqual([0, 0, 0]);

  close(ACME);
  close(FINANNZE);
  await change("delta");
  await warns("Acme Portal", NOTHING);
  await warns("Finannze", NOTHING);
  expect(await under("Acme Portal")).toContain("alpha");
  expect(await under("Finannze")).toContain("gamma");
  expect(await times(NOTHING)).toBe(2);
});

/* The engine tells no change when only the permission of a note changes: here only the button reads again. */
test("C17: one Try again reads every project that failed, and the warnings go", async () => {
  close(`${ACME}/alpha.md`);
  close(`${FINANNZE}/gamma.md`);
  await forge.go("Notes");
  await warns("Acme Portal", NOTHING);
  await warns("Finannze", NOTHING);

  reopen();
  await again().click();
  await noWarning();
  await shows("Acme Portal", "alpha");
  await shows("Finannze", "gamma");
});

test("C17: after Try again, only the project that still fails keeps the warning", async () => {
  close(`${ACME}/alpha.md`);
  close(`${FINANNZE}/gamma.md`);
  await forge.go("Notes");
  await warns("Acme Portal", NOTHING);
  await warns("Finannze", NOTHING);

  reopen("finannze");
  await again().click();
  await shows("Finannze", "gamma");
  await until("one warning", async () => (await times(NOTHING)) === 1 && (await times(AGAIN)) === 1);
  await warns("Acme Portal", NOTHING);
});

test("C17: one note that cannot be read leaves the others in the list, with the warning that some failed", async () => {
  writeFileSync(join(forge.home, ACME, "omega.md"), "# Omega\n");
  close(`${ACME}/omega.md`);
  await forge.go("Notes");
  await warns("Acme Portal", SOME);
  expect(await under("Acme Portal")).toContain("alpha");
  expect([await times(NOTHING), await times(SOME), await times(AGAIN)]).toEqual([0, 1, 1]);

  reopen();
  await again().click();
  await noWarning();
  await shows("Acme Portal", "alpha");
  await shows("Acme Portal", "omega");

  /* one that was already in the list stays there too */
  close(`${ACME}/omega.md`);
  await change("delta");
  await warns("Acme Portal", SOME);
  expect(await under("Acme Portal")).toContain("alpha");
  expect(await under("Acme Portal")).toContain("omega");
});

test("C17: the warning and Try again show with the project closed", async () => {
  writeFileSync(join(forge.home, ACME, "omega.md"), "# Omega\n");
  close(`${ACME}/omega.md`);
  await forge.go("Notes");
  await warns("Acme Portal", SOME);
  await shows("Acme Portal", "alpha");

  await forge.page.$("//main//aside//button[.//span[normalize-space()='Acme Portal']]").click();
  await until("the project closed", async () => !(await under("Acme Portal")).includes("alpha"));
  await warns("Acme Portal", SOME);
});

test("C17: with no note to open, the right side speaks of the failure", async () => {
  for (const path of [ACME, FINANNZE, SPANISH]) close(path);
  await forge.go("Notes");
  await forge.page.$(`//main//*[normalize-space()='${ASIDE}']`).waitForDisplayed();
  const none = forge.page.$("//main//*[normalize-space()='No notes yet. Create one standalone or inside a project.']");
  expect(await none.isExisting()).toBe(false);
});
