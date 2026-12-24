/* The log of a construction: its clock, what a replay skips, and the commands Forge finds in a repo. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suggestCommands } from "../src/flow/checks.ts";
import { clockOf, flowAt, flowSummary, realAt, shownAt, steady } from "../src/flow/flow-state.ts";
import type { FlowEvent } from "../src/flow/types.ts";
import { clockAgain, stampNow } from "../src/flow/units.ts";

const T0 = Date.parse("2026-12-23T12:00:00.000Z");
const at = (s: number, more: Partial<FlowEvent>): FlowEvent => ({
  n: 0,
  at: new Date(T0 + s * 1000).toISOString(),
  unit: "u",
  role: "code",
  kind: "tool",
  text: "",
  ...more,
});
const sec = (e: FlowEvent) => (Date.parse(e.at) - T0) / 1000;

describe("the clock of the log", () => {
  test("a clock that jumps ahead and comes back does not make the work longer", () => {
    const events = [at(0, { kind: "begin" }), at(1, {}), at(282, {}), at(3, {}), at(4, { kind: "end" })];
    expect(steady(events).map(sec)).toEqual([0, 1, 3, 3, 4]);
    expect(flowSummary(steady(events)).working).toBe(4);
    const fine = [at(0, {}), at(1, {})];
    expect(steady(fine)[1]).toBe(fine[1]!);
  });

  test("what is written follows the time that passed, until a new clock holds", () => {
    const wall = T0 + 1e9;
    const said = (w: number, up: number) => Date.parse(stampNow(wall + w, 1e9 + up)) - wall;
    /* another test may have left it anywhere: this one makes it hold */
    said(0, 0);
    said(70_000, 70_000);
    expect(said(71_000, 71_000)).toBe(71_000);
    expect(said(352_000, 72_000)).toBe(72_000);
    expect(said(73_000, 73_000)).toBe(73_000);
    /* it slept for an hour */
    expect(said(3_674_000, 74_000)).toBe(74_000);
    expect(said(3_735_000, 135_000)).toBe(3_735_000);
  });

  test("a replay goes through the hours with nobody at work at once, and comes back to the same moment", () => {
    const events = [
      at(0, { kind: "begin" }),
      at(100, { kind: "end" }),
      at(101, { kind: "state", state: "waiting" }),
      at(7_301, { kind: "state", state: "running" }),
      at(7_302, { kind: "begin" }),
      at(7_400, { kind: "end" }),
    ];
    const clock = clockOf(events);
    expect(clock.ms).toBeLessThan(205_000);
    expect(realAt(clock, clock.ms)).toBe(T0 + 7_400_000);
    for (const s of [0, 50, 7_350]) expect(realAt(clock, shownAt(clock, T0 + s * 1000))).toBe(T0 + s * 1000);
    expect(flowSummary(events)).toMatchObject({ waiting: 7_200, turns: 2 });
  });
});

describe("the time nobody worked", () => {
  test("Forge ended in the middle of a turn: the hours until it goes on are not work", () => {
    const events = [
      at(0, { kind: "state", state: "running" }),
      at(1, { kind: "step", step: "code" }),
      at(2, { kind: "begin" }),
      at(10, {}),
      at(28_810, { kind: "state", state: "running" }),
      at(28_811, { kind: "step", step: "code" }),
      at(28_812, { kind: "begin" }),
      at(28_820, { kind: "end" }),
    ];
    expect(flowSummary(events)).toMatchObject({ working: 20, waiting: 28_800 });
    const t = flowAt(events).trails.get("u")!;
    expect(t.steps.code!.ms + (Date.parse(events[7]!.at) - t.steps.code!.since)).toBeLessThan(20_000);
    expect(t.actors.code!.seconds).toBeLessThan(20);
  });

  test("the computer slept while the intent waited: the first line after the user is back has the right hour", () => {
    const wall = T0 + 2e9;
    clockAgain();
    const before = Date.parse(stampNow(wall, 2e9));
    clockAgain();
    const events = [
      { ...at(0, { kind: "state", state: "waiting" }), at: new Date(before).toISOString() },
      ...[0, 5].map((s) => ({
        ...at(0, { kind: s ? "end" : "begin" }),
        at: stampNow(wall + 28_800_000 + s * 1000, 2e9 + 1000 + s * 1000),
      })),
    ] as FlowEvent[];
    expect(flowSummary(events)).toMatchObject({ working: 5, waiting: 28_800 });
  });
});

describe("the commands a repo suggests", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-commands-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  test("two apps in one repo, one in Node and one in .NET, each from its folder", () => {
    mkdirSync(join(root, "web"));
    mkdirSync(join(root, "api"));
    writeFileSync(
      join(root, "web", "package.json"),
      JSON.stringify({ scripts: { test: "vitest run", lint: "eslint ." }, devDependencies: { vitest: "1" } }),
    );
    writeFileSync(join(root, "web", "package-lock.json"), "{}");
    writeFileSync(join(root, "api", "Curso.Api.csproj"), "");
    expect(suggestCommands(root)).toEqual({
      prepare: "(cd api && dotnet restore) && (cd web && npm ci)",
      test: "(cd api && dotnet test) && (cd web && npm run test)",
      checks: ["(cd web && npm run lint)"],
    });
  });
});
