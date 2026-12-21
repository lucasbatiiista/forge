/* Calendar days follow the local clock: pin the time zone so the tests mean the same everywhere. */
process.env.TZ = "America/Sao_Paulo";

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { computeHarbor } from "../src/harbor/compute.ts";
import { readMachineName, readProjects } from "../src/harbor/home.ts";
import { parsePulse, renderPulse } from "../src/harbor/pulse.ts";
import { renderTerminal } from "../src/harbor/terminal.ts";
import "../src/messages.ts";

const HOME = join(import.meta.dir, "fixtures", "home");
const NOW = new Date("2026-12-20T18:30:00-03:00");
const harbor = (now = NOW) => computeHarbor({ projects: readProjects(HOME), machine: readMachineName(HOME), now });
const byId = (id: string, d = harbor()) => d.projects.find((p) => p.id === id)!;
const kinds = (id: string, d = harbor()) => byId(id, d).signals.map((s) => s.kind);

describe("reading the home", () => {
  test("machine name from machine.toml", () => expect(readMachineName(HOME)).toBe("work laptop"));
  test("folders without pulse.md are not projects; archived ones are hidden", () => {
    const ids = harbor().projects.map((p) => p.id);
    expect(ids).not.toContain("not-a-project");
    expect(ids).not.toContain("old-thing");
  });
  test("a missing home has no projects", () => {
    expect(readProjects(join(HOME, "nope"))).toEqual([]);
  });
});

describe("pulse", () => {
  test("frontmatter and sections", () => {
    const p = byId("spanish-b2");
    expect(p.name).toBe("Spanish B2");
    expect(p.summary).toContain("speaking is the weak skill");
  });
  test("C5: an invalid pulse shows with the reason, the others are unaffected", () => {
    const d = harbor();
    expect(kinds("broken", d)).toEqual(["invalid-pulse"]);
    expect(d.summary.invalid).toBe(1);
    expect(byId("finannze", d).signals).toEqual([]);
  });
  test("a waiting project needs waiting_on; an active one needs nothing else", () => {
    expect(parsePulse("---\nname: A\nstatus: active\n---\n").ok).toBe(true);
    expect(parsePulse("---\nname: A\nstatus: waiting\nheadline: x\n---\n").ok).toBe(false);
    expect(parsePulse("no frontmatter").ok).toBe(false);
  });
  test("older files: next reads as the headline, ## State as the summary, converted on save", () => {
    const old = "---\nname: A\nstatus: active\nnext: do x\n---\n\n## State\nhalf done\n";
    const r = parsePulse(old);
    expect(r.ok && r.pulse.headline).toBe("do x");
    expect(r.ok && r.pulse.summary).toBe("half done");
    const saved = renderPulse(old, { deadline: "2027-01-01" }, { updated: "2026-12-21T10:00:00-03:00", machine: "m" });
    expect(saved).not.toContain("next:");
    expect(saved).not.toContain("## State");
    expect(saved).toContain('headline: "do x"');
    expect(saved).toContain("## Summary\nhalf done");
  });
});

describe("signals", () => {
  test("C2: cooling at 7 days, not at 6", () => {
    expect(kinds("spanish-b2")).toContain("cooling"); // 11 days
    const six = new Date("2026-12-15T12:00:00-03:00");
    expect(kinds("spanish-b2", harbor(six))).not.toContain("cooling");
    const seven = new Date("2026-12-16T12:00:00-03:00");
    expect(kinds("spanish-b2", harbor(seven))).toContain("cooling");
  });
  test("C3: due soon within 14 days, overdue before today, nothing beyond", () => {
    expect(byId("acme-portal").signals).toContainEqual({ kind: "due-soon", days: 13 });
    expect(kinds("acme-portal", harbor(new Date("2026-12-10T12:00:00-03:00")))).toEqual([]); // 23 days ahead
    expect(byId("acme-portal", harbor(new Date("2027-01-05T12:00:00-03:00"))).signals).toContainEqual({ kind: "overdue", days: 3 });
  });
  test("paused projects get no deadline or cooling signals", () => {
    expect(kinds("travel-map")).toEqual([]);
  });
  test("last session comes from the pulse (until hook capture)", () => {
    expect(byId("finannze").lastSession).toEqual({ at: "2026-12-18T21:00:00-03:00", source: "pulse", days: 2 });
    expect(harbor().unavailable).toContain("unclosed-session");
  });
});

describe("summary and order", () => {
  test("C1: groups in order active, waiting, paused", () => {
    const st = harbor().projects.map((p) => p.status);
    expect(st).toEqual([...st].sort((a, b) => ["active", "waiting", "paused"].indexOf(a) - ["active", "waiting", "paused"].indexOf(b)));
  });
  test("active: nearest deadline first, then most recent session", () => {
    const active = harbor().projects.filter((p) => p.status === "active" && !p.signals.some((s) => s.kind === "invalid-pulse"));
    expect(active.map((p) => p.id)).toEqual(["acme-portal", "finannze", "spanish-b2"]);
  });
  test("C4: over the WIP limit only past 4 active; nothing is blocked", () => {
    const d = harbor();
    expect(d.summary.active).toBe(4); // includes the invalid one, whose status is unknown → active
    expect(d.summary.overWip).toBe(false);
    const more = computeHarbor({ projects: readProjects(HOME), machine: "x", now: NOW, limits: { coolingDays: 7, wipLimit: 3, deadlineHorizonDays: 14 } });
    expect(more.summary.overWip).toBe(true);
    expect(more.projects.length).toBe(d.projects.length);
  });
});

describe("terminal view", () => {
  test("C6: sections in the FL-HARBOR-01 order, no color off a TTY", () => {
    const out = renderTerminal(harbor(), false);
    expect(out).not.toContain("\x1b[");
    const idx = ["⚓ Harbor", "Active (4/4)", "Waiting", "Due soon", "Paused: 1"].map((s) => out.indexOf(s));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
});
