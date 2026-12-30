/* The Notes page, in the window. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { openForge } from "./forge.ts";

let forge: Awaited<ReturnType<typeof openForge>>;
beforeEach(async () => {
  forge = await openForge({
    "projects/acme-portal/notes/alpha.md": "# Alpha\n",
    "projects/spanish-b2/notes/beta.md": "# Beta\n",
  });
  await forge.go("Notes");
  await note("alpha").waitForDisplayed();
});
afterEach(() => forge?.close());

const note = (name: string) => forge.page.$(`//*[@draggable='true'][contains(., '${name}')]`);

test("shows the notes of every project", async () => {
  expect(await note("beta").isDisplayed()).toBe(true);
});

test("a note dropped beside one of another project goes to that project", async () => {
  const drag = await forge.grab(note("alpha"));
  await drag.over(note("beta"));
  await drag.drop();
  await forge.page.waitUntil(() => forge.has("projects/spanish-b2/notes/alpha.md"));
  expect(forge.has("projects/acme-portal/notes/alpha.md")).toBe(false);
});
