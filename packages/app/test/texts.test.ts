/* Every text of the interface exists in both languages, with the same values to fill in, and every one used exists. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import "../ui/messages.ts";
import { catalogs } from "../ui/model/i18n.ts";

const { en, pt } = catalogs;
const values = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("both languages say the same things", () => {
  expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
  const different = Object.keys(en).filter(
    (k) => [...new Set(values(en[k]!))].join() !== [...new Set(values(pt[k]!))].join(),
  );
  expect(different).toEqual([]);
});

test("what the screens ask for is there", async () => {
  const ui = join(import.meta.dir, "../ui");
  const missing: string[] = [];
  for await (const file of new Glob("{*,components/**/*,model/*,lib/*}.{ts,tsx}").scan(ui)) {
    const code = await Bun.file(join(ui, file)).text();
    for (const [, key] of code.matchAll(/\bt\("([\w.-]+)"/g)) if (!(key! in en)) missing.push(`${file}: ${key}`);
  }
  expect(missing).toEqual([]);
});
