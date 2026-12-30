/* Creating notes and folders from the top of the Notes page, in the window. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Key } from "webdriverio";
import { openForge } from "./forge.ts";

/* two areas; Home server, Finannze and 3D travel map have no notes */
const DATA = {
  "config.toml":
    '[user]\nname = "João"\n\n[areas]\nlist = [\n  { id = "personal", name = "Personal" },\n  { id = "work", name = "Work" },\n]\n',
  "projects/acme-portal/notes/alpha.md": "# Alpha\n",
  "projects/spanish-b2/notes/beta.md": "# Beta\n",
  "projects/spanish-b2/project.yaml": 'area: "work"\n',
};
const EVERY = [
  "No project · Personal",
  "No project · Work",
  "Acme Portal",
  "Finannze",
  "Home server",
  "Spanish B2",
  "3D travel map",
];

let forge: Awaited<ReturnType<typeof openForge>>;
const open = async (more: Record<string, string> = {}) => {
  forge = await openForge({ ...DATA, ...more });
  await forge.go("Notes");
  await note("beta").waitForDisplayed();
};
afterEach(() => forge?.close());

const note = (name: string) => forge.page.$(`//main//*[@draggable='true'][contains(., '${name}')]`);
const button = (name: string) => forge.page.$(`//main//button[normalize-space()='${name}']`);
const PICKER = "//*[@data-popover][contains(., 'Where to create')]";
const picker = () => forge.page.$(PICKER);
const offered = (name: string) => forge.page.$(`${PICKER}//button[.//*[normalize-space()='${name}']]`);
const inList = (project: string) => forge.page.$(`//main//aside//button[.//span[normalize-space()='${project}']]`);
const search = () => forge.page.$("input[placeholder='Search notes…']");
const filter = (name: string) => forge.page.$(`button[aria-label='Remove filter ${name}']`);
const choose = async (select: string, option: string) => {
  await forge.page.$(`button[aria-label='${select}']`).click();
  await forge.page.$(`//li[@role='option'][.//span[normalize-space()='${option}']]`).click();
};
const written = (path: string) =>
  forge.page.waitUntil(() => forge.has(path), { timeoutMsg: `${path} was not created` });

/** The new folder's name is being edited: what is typed takes its place. */
const nameIt = async (name: string) => {
  const field = forge.page.$("main aside input");
  await field.waitForDisplayed();
  expect(await field.getValue()).toBe("New folder");
  await forge.page.waitUntil(() => field.isFocused(), { timeoutMsg: "the folder's name is not ready to be typed" });
  for (const letter of name) await forge.page.keys(letter);
  await forge.page.keys(Key.Enter);
};

describe("in every area", () => {
  beforeEach(() => open());

  test("C9: New note offers every project, the empty ones too, and No project of each area", async () => {
    await button("New note").click();
    await picker().waitForDisplayed();
    for (const name of EVERY) expect([name, await offered(name).isExisting()]).toEqual([name, true]);

    await offered("Home server").click();
    await written("projects/home-server/notes/untitled.md");
    await inList("Home server").waitForDisplayed();

    await button("New note").waitForEnabled();
    await button("New note").click();
    await offered("No project · Work").click();
    await written("areas/work/notes/untitled.md");
  });

  test("C10: New folder, beside New note, offers every project, the empty ones too", async () => {
    await button("New folder").waitForDisplayed();
    const [a, b] = [await button("New note").getLocation(), await button("New folder").getLocation()];
    expect(Math.abs(a.y - b.y)).toBeLessThan(5);

    await button("New folder").click();
    await picker().waitForDisplayed();
    for (const name of EVERY) expect([name, await offered(name).isExisting()]).toEqual([name, true]);
  });

  test("C10: New folder makes it in the empty project chosen, with its name being edited", async () => {
    await button("New folder").click();
    await offered("Home server").click();
    await written("projects/home-server/notes/New folder");
    await inList("Home server").waitForDisplayed();
    await nameIt("trips");
    await written("projects/home-server/notes/trips");
    await note("trips").waitForDisplayed();
    expect(forge.has("projects/home-server/notes/New folder")).toBe(false);
  });

  test("C10: New folder makes it in No project of the area chosen", async () => {
    await button("New folder").click();
    await offered("No project · Work").click();
    await written("areas/work/notes/New folder");
    await nameIt("trips");
    await written("areas/work/notes/trips");
  });

  test("C10: New folder clears the search and the filter by who created, and shows the folder", async () => {
    await search().setValue("alpha");
    await choose("Created by", "You");
    await filter("Text").waitForDisplayed();
    await filter("Created by").waitForDisplayed();

    await button("New folder").click();
    await offered("Home server").click();
    await written("projects/home-server/notes/New folder");
    await nameIt("trips");
    await written("projects/home-server/notes/trips");
    await note("trips").waitForDisplayed();
    expect(await search().getValue()).toBe("");
    expect(await filter("Text").isExisting()).toBe(false);
    expect(await filter("Created by").isExisting()).toBe(false);
    expect(await note("beta").isDisplayed()).toBe(true);
  });

  test("C10: with a project in the filter, New folder makes it there without asking, and the filter stays", async () => {
    await choose("Project", "Home server");
    await filter("Project").waitForDisplayed();
    await search().setValue("alpha");
    await filter("Text").waitForDisplayed();

    await button("New folder").click();
    await written("projects/home-server/notes/New folder");
    expect(await picker().isExisting()).toBe(false);
    await nameIt("trips");
    await written("projects/home-server/notes/trips");
    await note("trips").waitForDisplayed();
    expect(await search().getValue()).toBe("");
    expect(await filter("Project").isExisting()).toBe(true);
    expect(await inList("Acme Portal").isExisting()).toBe(false);
  });
});

test("C10: in one area, New folder offers only its projects and its No project", async () => {
  await open({ "local/machine.toml": '[machine]\nname = "laptop"\n\n[areas]\ncurrent = "work"\n' });
  await button("New folder").click();
  await picker().waitForDisplayed();
  for (const name of ["No project", "Spanish B2"])
    expect([name, await offered(name).isExisting()]).toEqual([name, true]);
  for (const name of ["No project · Personal", "Acme Portal", "Home server"])
    expect([name, await offered(name).isExisting()]).toEqual([name, false]);
});
