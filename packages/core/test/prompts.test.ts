/* The texts for an AI live in src/prompts, as markdown. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRD_SECTIONS, SHORT_SECTIONS, SPEC_SECTIONS } from "../src/flow/prd-text.ts";
import { AGENT, fill, INTENT } from "../src/prompts/prompts.ts";

const SRC = join(import.meta.dir, "..", "src");
const files = (end: string) =>
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => f.endsWith(end));

describe("the prompts", () => {
  test("the sections an agent is told to write are the ones its text is checked for", () => {
    const numbers = (text: string) => [...text.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1]));
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect(numbers(INTENT.requirements)).toEqual(upTo(PRD_SECTIONS));
    expect(numbers(INTENT.spec)).toEqual(upTo(SPEC_SECTIONS));
    for (const text of [INTENT.diagnosis, INTENT.miniSpec]) expect(numbers(text)).toEqual(upTo(SHORT_SECTIONS));
  });

  test("every file is used, and none is empty", () => {
    const index = readFileSync(join(SRC, "prompts/prompts.ts"), "utf8");
    const all = files(".md");
    expect(all.length).toBeGreaterThan(30);
    for (const f of all) expect(index).toContain(`"./${f.replace("prompts/", "")}"`);
    for (const text of [...Object.values(INTENT), ...Object.values(AGENT)].flatMap((x) =>
      typeof x === "string" ? [x] : Object.values(x),
    ))
      expect(text.length).toBeGreaterThan(10);
    expect(Object.keys(INTENT.profiles)).toEqual(["bugfix", "express", "refactor", "feature", "exploration"]);
    expect(Object.keys(INTENT.participationLevels)).toEqual(["all", "impact", "auto"]);
  });

  test("the code writes no instructions of its own", () => {
    for (const f of files(".ts"))
      expect([f, readFileSync(join(SRC, f), "utf8").match(/\binstructions:\s*["'`](?!\$\{)[^\n]*/)?.[0]]).toEqual([
        f,
        undefined,
      ]);
  });

  test("filling in: every name is given, and what a person wrote is left as it is", () => {
    expect(fill("a {{x}} b {{x}}", { x: "$& {{y}}" })).toBe("a $& {{y}} b $& {{y}}");
    expect(() => fill("{{x}}", {})).toThrow("x");
    expect(() => fill(undefined, {})).toThrow();
  });
});
