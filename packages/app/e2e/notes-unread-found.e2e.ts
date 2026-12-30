/* Notes that cannot be read, with a search or a filter by who created on: the list has only what was found, and still says so. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { openForge } from "./forge.ts";

const SOME = "Some notes could not be read and may be missing here.";
const AGAIN = "Try again";
const ALPHA = "projects/acme-portal/notes/alpha.md";

let forge: Awaited<ReturnType<typeof openForge>>;
const read = (can: boolean) => chmodSync(join(forge.home, ALPHA), can ? 0o644 : 0o000);
beforeEach(async () => {
  forge = await openForge({ [ALPHA]: "# Alpha\n", "projects/spanish-b2/notes/beta.md": "# Beta\n" });
  read(false);
  await forge.go("Notes");
  await until("the page came", async () => (await list()).includes("beta"));
});
afterEach(async () => {
  await forge?.close();
});

const list = () => forge.page.execute(() => document.querySelector<HTMLElement>("main aside")?.innerText ?? "");
const until = async (what: string, so: () => Promise<boolean>) => {
  try {
    await forge.page.waitUntil(so);
  } catch {
    throw new Error(`not so: ${what}. The list shows:\n${await list()}`);
  }
};
/** What the list has, all at once, and what it has not. */
const shows = (yes: string[], no: string[] = []) =>
  until(`${yes.join(", ")}, without ${no.join(", ") || "nothing"}`, async () => {
    const shown = await list();
    return yes.every((s) => shown.split(s).length === 2) && !no.some((s) => shown.includes(s));
  });
const search = (text: string) => forge.page.$("input[placeholder='Search notes…']").setValue(text);
const choose = async (label: string, option: string) => {
  await forge.page.$(`button[aria-label='${label}']`).click();
  await forge.page.$(`//*[@role='option'][contains(., '${option}')]`).click();
};
const again = () => forge.page.$(`//main//aside//button[normalize-space()='${AGAIN}']`).click();

test("C17: a search says that some notes could not be read, and Try again finds them", async () => {
  await search("beta");
  await shows(["Spanish B2", SOME, AGAIN], ["Acme Portal"]);
  await search("alpha");
  await shows(["No notes match", SOME, AGAIN]);

  read(true);
  await again();
  await shows(["Acme Portal", "alpha"], ["No notes match", SOME, AGAIN]);
});

test("C17: with the filter by who created, the same", async () => {
  await choose("Created by", "You");
  await shows(["Spanish B2", "beta", SOME, AGAIN], ["Acme Portal"]);
  read(true);
  await again();
  await shows(["Acme Portal", "alpha", "beta"], [SOME, AGAIN]);
});

test("C17: with a project in the filter that was read, a search says nothing", async () => {
  await choose("Project", "Spanish B2");
  await search("beta");
  await shows(["Spanish B2", "beta"], [SOME, AGAIN]);
});
