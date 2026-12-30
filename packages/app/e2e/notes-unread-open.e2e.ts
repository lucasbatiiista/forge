/* The open note when it could not be read, in the window. */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openForge } from "./forge.ts";

const NOTES = "projects/acme-portal/notes";

let forge: Awaited<ReturnType<typeof openForge>>;
let reopen = () => {};
afterEach(async () => {
  reopen(); // also when the test fails: the data can then be removed
  await forge?.close();
});

test("a note opened while it could not be read shows its text after Try again", async () => {
  forge = await openForge({
    [`${NOTES}/alpha.md`]: "# Alpha\n\nwords of alpha\n",
    [`${NOTES}/omega.md`]: "# Omega\n\nwords of omega\n",
  });
  const { page, home } = forge;
  const row = (name: string) => page.$(`(//main//aside//*[@draggable='true'][contains(., '${name}')]//button)[1]`);
  const text = () => page.execute(() => document.querySelector<HTMLElement>("[data-note-body]")?.innerText ?? "");
  const again = page.$("//main//aside//button[normalize-space()='Try again']");

  await forge.go("Notes");
  await row("alpha").click();
  await page.waitUntil(async () => (await text()).includes("words of alpha"));

  const omega = join(home, NOTES, "omega.md");
  const mode = statSync(omega).mode & 0o777;
  reopen = () => chmodSync(omega, mode);
  chmodSync(omega, 0o000);
  writeFileSync(join(home, NOTES, "delta.md"), "x\n"); // the engine tells no change of a permission, but tells this one
  await again.waitForDisplayed();

  await row("omega").click();
  await page.$("[data-sonner-toast]").waitForExist(); // it says that the note could not be read
  expect(await text()).toBe("");

  reopen();
  await again.click();
  await page.waitUntil(async () => (await text()).includes("words of omega"));
  await again.waitForExist({ reverse: true });
});
