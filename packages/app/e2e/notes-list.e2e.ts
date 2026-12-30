/* Which projects the Notes page lists, and what it says when there is nothing to list, in the window. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Key } from "webdriverio";
import { openForge } from "./forge.ts";

const AREAS =
  '[user]\nname = "João"\n\n[areas]\nlist = [\n  { id = "personal", name = "Personal" },\n  { id = "work", name = "Work" },\n]\n';
const IN_WORK = '[machine]\nname = "laptop"\n\n[areas]\ncurrent = "work"\n';
const ACME = { "projects/acme-portal/notes/alpha.md": "# Alpha\n" };
/* Work has a project and no notes; Personal has a note */
const EMPTY_WORK = { ...ACME, "config.toml": AREAS, "projects/spanish-b2/project.yaml": 'area: "work"\n' };

const TITLE = "No notes yet";
const TEXT = "No notes yet. Create one standalone or inside a project.";
const HOME_EMPTY = "Home server is empty. Create the first note here.";

let forge: Awaited<ReturnType<typeof openForge>>;
afterEach(() => forge?.close());

/** Opens the Notes page on the sample data, whose projects have no notes, with `files` and the empty `folders` added. */
const open = async (files: Record<string, string>, folders: string[] = []) => {
  forge = await openForge(files);
  for (const path of folders) mkdirSync(join(forge.home, path), { recursive: true });
  await forge.go("Notes");
};

const ROW = (name: string) => `//main//aside//*[@draggable='true'][contains(., '${name}')]`;
const row = (name: string) => forge.page.$(ROW(name));
const button = (name: string) => forge.page.$(`//main//button[normalize-space()='${name}']`);
const offered = (name: string) =>
  forge.page.$(`//*[@data-popover][contains(., 'Where to create')]//button[.//*[normalize-space()='${name}']]`);
const inList = (project: string) => forge.page.$(`//main//aside//button[.//span[normalize-space()='${project}']]`);
const listed = async (...projects: string[]) => {
  const there: string[] = [];
  for (const name of projects) if (await inList(name).isExisting()) there.push(name);
  return there;
};
/* by script: a search fails when the list changes in the middle of it */
const gone = (project: string) =>
  forge.page.waitUntil(
    () =>
      forge.page.execute(
        (name: string) =>
          ![...document.querySelectorAll("main aside button span")].some((e) => e.textContent?.trim() === name),
        project,
      ),
    { timeoutMsg: `${project} is still in the list` },
  );
/** The button of a notice: the first one after its text, not the one at the top of the page. */
const buttonAfter = (text: string) =>
  forge.page.$(`(//main//*[normalize-space()='${text}']/following::button[normalize-space()='New note'])[1]`);
/** How many times the page shows a line. */
const times = async (line: string) => {
  const text = await forge.page.execute(() => document.querySelector<HTMLElement>("main")?.innerText ?? "");
  return text.split("\n").filter((l) => l.trim() === line).length;
};
const choose = async (project: string) => {
  await forge.page.$("button[aria-label='Project']").click();
  await forge.page.$(`//li[@role='option'][.//span[normalize-space()='${project}']]`).click();
};
const written = (path: string) =>
  forge.page.waitUntil(() => forge.has(path), { timeoutMsg: `${path} was not created` });
const remove = async (name: string) => {
  await forge.page.$(`${ROW(name)}//button[@aria-label='More actions']`).click();
  const item = forge.page.$("//*[@data-popover]//button[normalize-space()='Delete']");
  await item.waitForDisplayed();
  await item.click();
};

test("C1: only the project with notes is in the list", async () => {
  await open(ACME);
  await row("alpha").waitForDisplayed();
  expect(await listed("Acme Portal", "Finannze", "Home server", "Spanish B2", "3D travel map")).toEqual([
    "Acme Portal",
  ]);
});

describe("C2: No project", () => {
  const BOTH = ["No project · Personal", "No project · Work"];

  test("C2: No project is not in the list when it is empty", async () => {
    await open(ACME);
    await row("alpha").waitForDisplayed();
    expect(await listed("No project")).toEqual([]);
  });

  test("C2: No project is in the list with a note, and that of another area, empty, is not", async () => {
    await open({ ...ACME, "config.toml": AREAS, "areas/work/notes/loose.md": "# Loose\n" });
    await row("loose").waitForDisplayed();
    expect(await listed(...BOTH)).toEqual(["No project · Work"]);
  });

  test("C2: No project is in the list with only a folder, and that of another area, empty, is not", async () => {
    await open({ ...ACME, "config.toml": AREAS }, ["notes/ideas"]); // what is loose in the first area is at the root
    await row("ideas").waitForDisplayed();
    expect(await listed(...BOTH)).toEqual(["No project · Personal"]);
  });
});

test("C3: a project with folders and no notes is in the list, with its folders", async () => {
  await open(ACME, ["projects/finannze/notes/plans", "projects/finannze/notes/receipts"]);
  await inList("Finannze").waitForDisplayed();
  await row("plans").waitForDisplayed();
  await row("receipts").waitForDisplayed();
  expect(await listed("Acme Portal", "Finannze", "Home server")).toEqual(["Acme Portal", "Finannze"]);
});

describe("C4: the list follows what is created and deleted", () => {
  /* a mark on the page that a reload would take away */
  const mark = () =>
    forge.page.execute(() => {
      document.documentElement.dataset.sameLoad = "yes";
    });
  const sameLoad = () => forge.page.execute(() => document.documentElement.dataset.sameLoad === "yes");
  const start = async () => {
    await open(ACME);
    await row("alpha").waitForDisplayed();
    await mark();
    expect(await listed("Acme Portal", "Home server")).toEqual(["Acme Portal"]);
  };
  const newNote = async () => {
    await button("New note").click();
    await offered("Home server").click();
    await written("projects/home-server/notes/untitled.md");
    await row("Untitled").waitForDisplayed();
  };
  const newFolder = async () => {
    await button("New folder").waitForEnabled();
    await button("New folder").click();
    await offered("Home server").click();
    await written("projects/home-server/notes/New folder");
    const name = forge.page.$("main aside input");
    await name.waitForDisplayed();
    await forge.page.waitUntil(() => name.isFocused());
    await forge.page.keys(Key.Enter);
    await row("New folder").waitForDisplayed();
  };

  test("C4: an empty project comes with its first note and goes with its last, without a reload", async () => {
    await start();
    await newNote();
    expect(await inList("Home server").isDisplayed()).toBe(true);

    await remove("Untitled");
    await gone("Home server");
    expect(await listed("Acme Portal")).toEqual(["Acme Portal"]);
    expect(await sameLoad()).toBe(true);
  });

  test("C4: an empty project comes with its first folder and goes with its last, without a reload", async () => {
    await start();
    await newFolder();
    expect(await inList("Home server").isDisplayed()).toBe(true);

    await remove("New folder");
    await gone("Home server");
    expect(await listed("Acme Portal")).toEqual(["Acme Portal"]);
    expect(await sameLoad()).toBe(true);
  });

  test("C4: a project that loses its only note stays while it has a folder", async () => {
    await start();
    await newNote();
    await newFolder();

    await remove("Untitled");
    await row("Untitled").waitForExist({ reverse: true });
    expect(await inList("Home server").isDisplayed()).toBe(true);

    await remove("New folder");
    await gone("Home server");
    expect(await sameLoad()).toBe(true);
  });
});

test("C8: an empty project chosen in the filter shows itself, the notice and the button that creates in it", async () => {
  await open(ACME);
  await row("alpha").waitForDisplayed();
  await choose("Home server");
  await forge.page.waitUntil(async () => (await times(HOME_EMPTY)) === 1, {
    timeoutMsg: `the page does not show once “${HOME_EMPTY}”`,
  });
  expect(await times(TITLE)).toBeGreaterThan(0);
  expect(await inList("Home server").isDisplayed()).toBe(true);
  expect(await listed("Acme Portal")).toEqual([]);

  await buttonAfter(HOME_EMPTY).click();
  await written("projects/home-server/notes/untitled.md");
  await row("Untitled").waitForDisplayed();
  expect(await inList("Home server").isDisplayed()).toBe(true);
  expect(await times(HOME_EMPTY)).toBe(0);
  expect(await forge.page.$("button[aria-label='Remove filter Project']").isExisting()).toBe(true);
});

describe("C11: an area with nothing", () => {
  const oneNotice = async () => {
    await forge.page.waitUntil(async () => (await times(TITLE)) === 1 && (await times(TEXT)) === 1, {
      timeoutMsg: "the page does not show one notice, and only one",
    });
    expect(await listed("No project", "No project · Work", "Spanish B2", "Acme Portal")).toEqual([]);
  };

  test("C11: one notice and no list, though another area has notes, and its button creates the first note", async () => {
    await open({ ...EMPTY_WORK, "local/machine.toml": IN_WORK });
    await oneNotice();
    /* a project can still be chosen */
    expect(await forge.page.$("button[aria-label='Project']").isDisplayed()).toBe(true);

    await buttonAfter(TEXT).click();
    await offered("Spanish B2").click();
    await written("projects/spanish-b2/notes/untitled.md");
    await inList("Spanish B2").waitForDisplayed();
    expect(await times(TEXT)).toBe(0);
    expect(await listed("No project", "Acme Portal")).toEqual([]);
  });

  test("C11: the notice comes when the area seen changes to one with nothing", async () => {
    await open(EMPTY_WORK);
    await row("alpha").waitForDisplayed();
    expect(await times(TEXT)).toBe(0);

    await forge.page.$("//button[@aria-haspopup='menu'][normalize-space()='All areas']").click();
    await forge.page.$("//*[@data-popover]//button[.//span[normalize-space()='Work']]").click();
    await oneNotice();
    await buttonAfter(TEXT).waitForDisplayed(); // the page comes back from the change of area with a fade
  });
});
