/* Where the construction stands at a moment, from its log alone (units.ts): the page shows the last one while agents work,
   and any of the past in a replay. No node imports: the page runs it. */
import type { BuildRole, BuildStep, CloseStep, FlowEvent, State } from "./intents.ts";

export type FlowStep = BuildStep | CloseStep;
/* someone at work, or who was: how long, how many times, what it is on */
export type FlowActor = {
  role: BuildRole;
  active: boolean;
  since: number;
  seconds: number; // of the turns that ended
  turns: number;
  acts: number;
  tokens: number;
  failed: boolean; // its last turn
  tool: string;
  doing: string;
};
export type FlowTrail = {
  key: string;
  title: string;
  state: State;
  step: FlowStep | null;
  seen: FlowStep[]; // the steps it went through, for who has to say which did not happen
  attempt: number;
  backs: { at: number; from: FlowStep | null; why: string }[];
  /* by step: when it was there, how long in all, and whether what it gave last was wrong */
  steps: Partial<Record<FlowStep, { since: number; ms: number; failed: boolean }>>;
  actors: Partial<Record<BuildRole, FlowActor>>;
  checks: { name: string; ok: boolean }[];
  findings: number;
  started: number;
  last: number;
};
export type FlowState = { trails: Map<string, FlowTrail>; now: string | null; at: number };

const trail = (key: string, at: number): FlowTrail => ({
  key,
  title: "",
  state: "running",
  step: null,
  seen: [],
  attempt: 1,
  backs: [],
  steps: {},
  actors: {},
  checks: [],
  findings: 0,
  started: at,
  last: at,
});

const leave = (t: FlowTrail, at: number) => {
  const s = t.step && t.steps[t.step];
  if (s?.since) Object.assign(s, { ms: s.ms + at - s.since, since: 0 });
};
/* nobody of it is at work any more */
const rest = (t: FlowTrail, at: number) => {
  leave(t, at);
  for (const a of Object.values(t.actors))
    if (a.active) Object.assign(a, { active: false, seconds: a.seconds + (at - a.since) / 1000 });
};

/* The lines are in the order things happened, and the clock of the machine is not always: it can jump ahead and come back
   (a virtual machine does). None is later than the one after it. */
export function steady(events: readonly FlowEvent[]): FlowEvent[] {
  let next = Number.POSITIVE_INFINITY;
  return events
    .toReversed()
    .map((e) => {
      const at = Date.parse(e.at);
      if (at <= next) next = at;
      return at === next ? e : { ...e, at: new Date(next).toISOString() };
    })
    .toReversed();
}

/* `until`: only what happened by then */
export function flowAt(events: readonly FlowEvent[], until = Number.POSITIVE_INFINITY): FlowState {
  const trails = new Map<string, FlowTrail>();
  let now: string | null = null;
  let last = 0;
  for (const e of events) {
    const at = Date.parse(e.at);
    if (at > until) break;
    last = at;
    if (!e.unit) continue;
    let t = trails.get(e.unit);
    if (!t) {
      t = trail(e.unit, at);
      trails.set(e.unit, t);
    }
    /* it starts, or goes on after a stop or a crash, which leaves no line of its own: whoever was at work had ended */
    if (e.kind === "state" && e.state === "running") rest(t, t.last);
    t.last = at;
    if (e.title) t.title = e.title;
    if (e.attempt) t.attempt = e.attempt;
    const actor = () => {
      const had = t.actors[e.role];
      if (had) return had;
      const made: FlowActor = {
        role: e.role,
        active: false,
        since: at,
        seconds: 0,
        turns: 0,
        acts: 0,
        tokens: 0,
        failed: false,
        tool: "",
        doing: "",
      };
      t.actors[e.role] = made;
      return made;
    };
    if (e.kind === "step") {
      leave(t, at);
      t.step = e.step ?? null;
      if (t.step) {
        if (!t.seen.includes(t.step)) t.seen.push(t.step);
        t.steps[t.step] = { since: at, ms: t.steps[t.step]?.ms ?? 0, failed: false };
      }
      if (t.step === "checks") t.checks = [];
      if (t.step === "review") t.findings = 0;
      now = e.unit;
    } else if (e.kind === "back") {
      t.backs.push({ at, from: t.step, why: e.text });
      const s = t.step && t.steps[t.step];
      if (s) s.failed = true;
    } else if (e.kind === "begin") {
      Object.assign(actor(), { active: true, since: at, tool: "", doing: e.text, failed: false });
      now = e.unit;
    } else if (e.kind === "end") {
      const a = actor();
      a.seconds += e.seconds ?? (a.active ? (at - a.since) / 1000 : 0);
      a.tokens += e.tokens ?? 0;
      a.turns++;
      Object.assign(a, { active: false, failed: e.ok === false });
    } else if (e.kind === "tool") Object.assign(actor(), { tool: e.tool ?? "", doing: e.text, acts: actor().acts + 1 });
    else if (e.kind === "check") t.checks.push({ name: e.text, ok: e.ok !== false });
    else if (e.kind === "finding") t.findings++;
    else if (e.kind === "state" && e.state) {
      t.state = e.state;
      if (e.state === "running") {
        const s = t.step && t.steps[t.step];
        if (s && !s.since) s.since = at;
      } else {
        rest(t, at);
        const s = t.step && t.steps[t.step];
        if (s && e.state === "blocked") s.failed = true;
        if (now === e.unit) now = null;
      }
    }
  }
  return { trails, now, at: last };
}

/* ---------- the time of a replay ---------- */

/* Hours can go by with nobody at work, waiting for the user or stopped: a replay goes through them at once. `real` and
   `shown` are where each stretch starts, in the clock and in the replay. */
export type Clock = { spans: { real: number; shown: number; ms: number; cut: boolean }[]; ms: number };
const LONG_MS = 15_000;
const SHORT_MS = 1_500;

export function clockOf(events: readonly FlowEvent[]): Clock {
  const spans: Clock["spans"] = [];
  let shown = 0;
  let busy = new Set<string>();
  events.forEach((e, n) => {
    const real = Date.parse(e.at);
    const who = `${e.unit} ${e.role}`;
    if (e.kind === "begin") busy.add(who);
    else if (e.kind === "end") busy.delete(who);
    else if (e.kind === "state" && e.state !== "running") busy = new Set();
    const next = events[n + 1];
    if (!next) return;
    const gap = Math.max(0, Date.parse(next.at) - real);
    const starts = (next.kind === "state" && next.state === "running") || next.kind === "repo";
    const cut = (!busy.size || starts) && gap > LONG_MS;
    const ms = cut ? SHORT_MS : gap;
    const last = spans.at(-1);
    if (last && !cut && !last.cut) last.ms += ms;
    else spans.push({ real, shown, ms, cut });
    shown += ms;
  });
  return { spans, ms: shown };
}
export function realAt(clock: Clock, shown: number): number {
  const s = clock.spans.findLast((x) => x.shown <= shown) ?? clock.spans[0];
  if (!s) return 0;
  /* a cut one is all at its start until it is over */
  return s.real + (s.cut ? 0 : Math.min(s.ms, Math.max(0, shown - s.shown)));
}
export function shownAt(clock: Clock, real: number): number {
  const s = clock.spans.findLast((x) => x.real <= real);
  if (!s) return 0;
  return s.shown + (s.cut ? 0 : Math.min(s.ms, real - s.real));
}

/* ---------- what the log says of how it went ---------- */

export type FlowSummary = {
  working: number; // seconds with someone at work
  waiting: number; // seconds stopped, or waiting for the user
  turns: number; // of agents
  tokens: number;
  backs: number; // times something failed and went back
  checks: { passed: number; failed: number };
  roles: { role: BuildRole; seconds: number; turns: number; tokens: number }[];
};
export function flowSummary(events: readonly FlowEvent[]): FlowSummary {
  const { trails } = flowAt(events);
  const clock = clockOf(events);
  const roles = new Map<BuildRole, { role: BuildRole; seconds: number; turns: number; tokens: number }>();
  let backs = 0;
  for (const t of trails.values()) {
    backs += t.backs.length;
    for (const a of Object.values(t.actors)) {
      const r = roles.get(a.role) ?? { role: a.role, seconds: 0, turns: 0, tokens: 0 };
      roles.set(a.role, {
        ...r,
        seconds: r.seconds + a.seconds,
        turns: r.turns + a.turns,
        tokens: r.tokens + a.tokens,
      });
    }
  }
  const checks = events.filter((e) => e.kind === "check");
  const first = Date.parse(events[0]?.at ?? "") || 0;
  const working = clock.spans.filter((s) => !s.cut).reduce((n, s) => n + s.ms, 0) / 1000;
  const all = Object.values([...roles.values()]);
  const agents = all.filter((r) => r.role !== "forge");
  return {
    working,
    waiting: events.length ? Math.max(0, (Date.parse(events.at(-1)!.at) - first) / 1000 - working) : 0,
    turns: agents.reduce((n, r) => n + r.turns, 0),
    tokens: agents.reduce((n, r) => n + r.tokens, 0),
    backs,
    checks: {
      passed: checks.filter((c) => c.ok !== false).length,
      failed: checks.filter((c) => c.ok === false).length,
    },
    roles: all,
  };
}
