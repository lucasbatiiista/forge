/* The log of a construction: its clock and what a replay skips. */
import { describe, expect, test } from "bun:test";
import { clockOf, flowAt, flowSummary, realAt, shownAt, steady } from "../ui/model/flow-state.ts";
import type { FlowEvent } from "../ui/model/intents.ts";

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
});
