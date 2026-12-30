/* The Notes page when the area seen changes, in the window. */
import { afterEach, expect, test } from "bun:test";
import { openForge } from "./forge.ts";

let forge: Awaited<ReturnType<typeof openForge>>;
afterEach(() => forge?.close());

test("New folder shows what it makes when the project in the filter is not in the area seen", async () => {
  forge = await openForge({
    "config.toml":
      '[user]\nname = "João"\n\n[areas]\nlist = [\n  { id = "personal", name = "Personal" },\n  { id = "work", name = "Work" },\n]\n',
    "projects/spanish-b2/notes/beta.md": "# Beta\n",
    "projects/spanish-b2/project.yaml": 'area: "work"\n',
  });
  const { page } = forge;
  await forge.go("Notes");
  await page.$("//main//*[@draggable='true'][contains(., 'beta') or contains(., 'Beta')]").waitForDisplayed();

  await page.$("button[aria-label='Project']").click();
  await page.$("//li[@role='option'][.//span[normalize-space()='Home server']]").click();
  const filter = page.$("button[aria-label='Remove filter Project']");
  await filter.waitForDisplayed();

  await page.$("//button[@aria-haspopup='menu'][normalize-space()='All areas']").click();
  await page.$("//*[@data-popover]//button[.//span[normalize-space()='Work']]").click();
  await filter.waitForExist({ reverse: true });

  await page.$("//main//button[normalize-space()='New folder']").click();
  await page.$("//*[@data-popover]//button[.//span[normalize-space()='Spanish B2']]").click();
  const name = page.$("main aside input");
  await name.waitForDisplayed();
  expect(await name.getValue()).toBe("New folder");
  expect(forge.has("projects/spanish-b2/notes/New folder")).toBe(true);
});
