"use client";
/* The construction as it happens, and again afterwards: the path of each work unit, who is on it and what each one does.
   All of it comes from the log (src/flow/flow-state.ts): nothing moves on the page that did not happen. */
import { t } from "@forge/shared";
import {
  Bot,
  Check,
  Download,
  FlaskConical,
  FolderGit2,
  GitMerge,
  Hammer,
  History,
  ListChecks,
  type LucideIcon,
  PackageCheck,
  Pause,
  Play,
  Radio,
  ScanSearch,
  Terminal,
  Undo2,
  UserCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  type Clock,
  clockOf,
  type FlowActor,
  type FlowState,
  type FlowStep,
  type FlowTrail,
  flowAt,
  flowSummary,
  realAt,
  shownAt,
  steady,
} from "../src/flow/flow-state.ts";
import { ATTEMPTS, CLOSING, type FlowEvent, type IntentView, type State } from "../src/flow/types.ts";
import { base } from "./intent-split";
import { api } from "./tasks";

const POLL_MS = 1_500;
const TICK_MS = 100;
const SPEEDS = [1, 5, 20, 60];
const ACTS_SHOWN = 36;
export const seconds = (n: number) =>
  n < 60
    ? t("rv.seconds", { n: Math.round(n) })
    : n < 3_600
      ? t("rv.minutes", { n: Math.round(n / 60) })
      : t("fl.hours", { h: Math.floor(n / 3_600), m: Math.round((n % 3_600) / 60) });
const clockText = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return s < 3_600
    ? `${Math.floor(s / 60)}:${two(s % 60)}`
    : `${Math.floor(s / 3_600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};

/* ---------- the log, and the moment being shown ---------- */

export type Flow = {
  events: FlowEvent[] | null; // null until it is read
  shown: FlowEvent[]; // up to the moment being shown
  state: FlowState;
  now: number; // the clock of what is shown
  at: number | null; // in the replay; null when it follows what happens
  clock: Clock;
  playing: boolean;
  speed: number;
  seek: (at: number | null) => void;
  seekTo: (e: FlowEvent) => void;
  play: (on: boolean) => void;
  setSpeed: (n: number) => void;
};

export function useFlow(intent: IntentView, running: boolean, tick: unknown): Flow {
  const url = `${base(intent)}/construction/log`;
  const [events, setEvents] = useState<FlowEvent[] | null>(null);
  const next = useRef(0);
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(async () => {
    const from = next.current;
    try {
      const more = (await api(`${url}?after=${from}`)) as FlowEvent[];
      if (next.current !== from) return; // another one brought them
      if (more.length) next.current = more.at(-1)!.n + 1;
      setEvents((all) => (more.length || !all ? steady([...(all ?? []), ...more]) : all));
    } catch {
      setEvents((all) => all ?? []);
    }
  }, [url]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` and the state say that something changed
  useEffect(() => void load(), [load, tick, intent.last.at, intent.stage.state, running]);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(load, POLL_MS);
    const second = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearInterval(id);
      clearInterval(second);
    };
  }, [running, load]);
  const clock = useMemo(() => clockOf(events ?? []), [events]);
  /* about a minute from end to end, whatever it took */
  const pace = speed ?? SPEEDS.find((s) => clock.ms / s <= 60_000) ?? SPEEDS.at(-1)!;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const id = setInterval(() => {
      const passed = performance.now() - last;
      last = performance.now();
      setAt((x) => Math.min(clock.ms, (x ?? 0) + passed * pace));
    }, TICK_MS);
    return () => clearInterval(id);
  }, [playing, pace, clock.ms]);
  useEffect(() => {
    if (playing && at !== null && at >= clock.ms) setPlaying(false);
  }, [playing, at, clock.ms]);
  const real = at === null ? null : realAt(clock, at);
  const shown = useMemo(
    () => (real === null ? (events ?? []) : (events ?? []).filter((e) => Date.parse(e.at) <= real)),
    [events, real],
  );
  /* only what was added changes it: between two events, the clock alone moves */
  const state = useMemo(() => flowAt(shown), [shown]);
  return {
    events,
    shown,
    state,
    now: real ?? now,
    at,
    clock,
    playing,
    speed: pace,
    seek: (x) => {
      setAt(x);
      if (x === null) setPlaying(false);
    },
    seekTo: (e) => {
      setPlaying(false);
      setAt(shownAt(clock, Date.parse(e.at)));
    },
    play: (on) => {
      if (on && (at === null || at >= clock.ms)) setAt(0);
      setPlaying(on);
    },
    setSpeed,
  };
}

/* ---------- the replay ---------- */

/* opens the replay; there is one only when the log is here */
export function ReplayButton({ flow }: { flow: Flow }) {
  if (!flow.events || flow.events.length < 2 || flow.at !== null) return null;
  return (
    <Button size="sm" variant="ghost" onClick={() => flow.play(true)}>
      <History />
      {t("fl.replay")}
    </Button>
  );
}

export function Replay({ flow, locale, running }: { flow: Flow; locale: string; running: boolean }) {
  const { at, clock } = flow;
  if (at === null) return null;
  const when = new Date(flow.now).toLocaleString(locale, { dateStyle: "short", timeStyle: "medium" });
  const place = (x: number) => ({ left: `${clock.ms ? (x / clock.ms) * 100 : 0}%` });
  const backs = (flow.events ?? []).filter((e) => e.kind === "back");
  return (
    <section aria-label={t("fl.replay")} className="border-primary/40 bg-primary/5 space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          size="icon-sm"
          aria-label={t(flow.playing ? "fl.pause" : "fl.play")}
          title={t(flow.playing ? "fl.pause" : "fl.play")}
          onClick={() => flow.play(!flow.playing)}
        >
          {flow.playing ? <Pause /> : <Play />}
        </Button>
        <span className="text-sm tabular-nums">
          {clockText(at)} <span className="text-muted-foreground">/ {clockText(clock.ms)}</span>
        </span>
        <span className="text-muted-foreground text-xs tabular-nums">{when}</span>
        <div className="ml-auto flex items-center gap-2">
          <Select
            value={String(flow.speed)}
            ariaLabel={t("fl.speed")}
            onChange={(v) => flow.setSpeed(Number(v))}
            options={SPEEDS.map((s) => ({ value: String(s), label: `${s}×` }))}
            triggerClassName="h-8"
          />
          <Button size="sm" variant="outline" onClick={() => flow.seek(null)}>
            {running ? <Radio /> : <X />}
            {t(running ? "fl.live" : "fl.leave")}
          </Button>
        </div>
      </div>
      <div className="relative">
        <input
          type="range"
          min={0}
          max={Math.max(1, Math.round(clock.ms))}
          step={100}
          value={Math.round(at)}
          aria-label={t("fl.moment")}
          aria-valuetext={when}
          onChange={(e) => {
            flow.play(false);
            flow.seek(Number(e.target.value));
          }}
          className="accent-primary block h-4 w-full cursor-pointer"
        />
        {/* where something went back, and where it stood waiting: those hours are skipped */}
        <div aria-hidden className="relative mx-2 h-1.5">
          {clock.spans
            .filter((s) => s.cut)
            .map((s) => (
              <span
                key={`w${s.shown}`}
                style={place(s.shown)}
                className="bg-warning absolute top-0 h-1.5 w-1 rounded-full"
              />
            ))}
          {backs.map((e) => (
            <span
              key={e.n}
              style={place(shownAt(clock, Date.parse(e.at)))}
              className="bg-destructive absolute top-0 h-1.5 w-1 rounded-full"
            />
          ))}
        </div>
      </div>
      {(backs.length > 0 || clock.spans.some((s) => s.cut)) && (
        <p className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {backs.length > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="bg-destructive h-1.5 w-1 rounded-full" />
              {t("fl.markBack")}
            </span>
          )}
          {clock.spans.some((s) => s.cut) && (
            <span className="flex items-center gap-1.5">
              <span className="bg-warning h-1.5 w-1 rounded-full" />
              {t("fl.markWait")}
            </span>
          )}
        </p>
      )}
    </section>
  );
}

/* what it took, in one line; the log goes along, for who wants to study it */
export function Took({ flow, intent }: { flow: Flow; intent: IntentView }) {
  const s = useMemo(() => flowSummary(flow.shown), [flow.shown]);
  if (!flow.shown.length) return null;
  const text = [
    t("fl.worked", { time: seconds(s.working) }),
    s.waiting >= 60 ? t("fl.waited", { time: seconds(s.waiting) }) : null,
    s.turns ? t(s.turns === 1 ? "fl.turn" : "fl.turns", { n: s.turns }) : null,
    s.backs ? t(s.backs === 1 ? "fl.back" : "fl.backs", { n: s.backs }) : null,
    s.tokens ? t("fl.tokens", { n: compact(s.tokens) }) : null,
  ];
  return (
    <p className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span>{text.filter(Boolean).join(" · ")}</span>
      <a
        href={`${base(intent)}/construction/log`}
        download={`${intent.ref}-log.json`}
        className="hover:text-foreground focus-visible:ring-ring/40 inline-flex items-center gap-1 rounded underline-offset-2 outline-none hover:underline focus-visible:ring-2"
      >
        <Download className="size-3" />
        {t("fl.downloadLog")}
      </a>
    </p>
  );
}
const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact" }).format(n);

/* ---------- the repos ---------- */

/* made before the first unit; nothing to say when they were all there */
export function MadeRepos({ flow }: { flow: Flow }) {
  const made = new Map<string, string[]>();
  for (const e of flow.shown)
    if (e.kind === "repo" && e.repo && !made.get(e.repo)?.includes(e.text))
      made.set(e.repo, [...(made.get(e.repo) ?? []), e.text]);
  if (!made.size) return null;
  return (
    <div className="flex items-start gap-3 px-5 py-4">
      <span className="border-success/40 text-success bg-success/10 grid size-7 shrink-0 place-items-center rounded-full border [&>svg]:size-3.5">
        <FolderGit2 />
      </span>
      <div className="min-w-0 text-sm">
        <p className="font-medium">{t("fl.repos")}</p>
        <ul className="text-muted-foreground text-xs">
          {[...made].map(([name, what]) => (
            <li key={name}>
              <span className="text-foreground font-mono">{name}</span> ·{" "}
              {what.map((w) => t(`fl.repo.${w}`)).join(", ")}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---------- the path of a unit ---------- */

const STEP_ICON: Record<FlowStep, LucideIcon> = {
  prepare: PackageCheck,
  tests: FlaskConical,
  code: Hammer,
  checks: ListChecks,
  review: ScanSearch,
  merge: GitMerge,
  evaluate: UserCheck,
};
type Look = "done" | "now" | "waiting" | "failed" | "todo";
const LOOK: Record<Look, string> = {
  done: "border-success/50 bg-success/10 text-success",
  now: "border-info bg-info/15 text-info ring-info/20 ring-4",
  waiting: "border-warning bg-warning/15 text-warning ring-warning/20 ring-4",
  failed: "border-destructive bg-destructive/10 text-destructive",
  todo: "border-border bg-card text-muted-foreground",
};

/* `steps`: those of this unit, in order; the ones it went through anyway are there too */
export function Trail({
  trail,
  steps,
  state,
  now,
}: {
  trail: FlowTrail;
  steps: FlowStep[];
  state: State;
  now: number;
}) {
  const at = state === "done" ? steps.length : trail.step ? steps.indexOf(trail.step) : 0;
  const lookOf = (s: FlowStep, i: number): Look => {
    if (i < at) return "done";
    if (i > at) return trail.steps[s]?.failed ? "failed" : "todo";
    if (state === "running") return "now";
    return state === "waiting" || state === "changes" ? "waiting" : state === "blocked" ? "failed" : "todo";
  };
  const took = (s: FlowStep) => {
    const x = trail.steps[s];
    if (!x) return 0;
    return (x.ms + (x.since && state === "running" ? Math.max(0, now - x.since) : 0)) / 1000;
  };
  const cols = { gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` };
  const back = trail.backs.at(-1);
  const from = back?.from ? steps.indexOf(back.from) : -1;
  const to = steps.indexOf("code");
  const center = (i: number) => ((i + 0.5) / steps.length) * 100;
  return (
    <div>
      <ol className="grid" style={cols}>
        {steps.map((s, i) => {
          const look = lookOf(s, i);
          const Icon = look === "done" ? Check : STEP_ICON[s];
          const time = took(s);
          return (
            <li
              key={s}
              aria-current={i === at ? "step" : undefined}
              className="relative flex min-w-0 flex-col items-center text-center"
            >
              {i > 0 && (
                <span
                  aria-hidden
                  className={cn(
                    "absolute top-4 right-[calc(50%+1rem)] h-0.5 w-[calc(100%-2rem)] -translate-y-1/2 transition-colors duration-500",
                    i <= at ? "bg-success/50" : "bg-border",
                  )}
                />
              )}
              <span
                className={cn(
                  "bg-card relative grid size-8 place-items-center rounded-full border transition-colors duration-300 [&>svg]:size-4",
                )}
              >
                <span
                  className={cn(
                    "absolute inset-0 grid place-items-center rounded-full border [&>svg]:size-4",
                    LOOK[look],
                  )}
                >
                  <Icon />
                </span>
              </span>
              <span
                className={cn(
                  "mt-2 w-full px-0.5 text-[11px] leading-tight sm:text-xs",
                  look === "todo" ? "text-muted-foreground" : "font-medium",
                  i !== at && "max-sm:sr-only",
                )}
              >
                {t(`bd.step.${s}`)}
              </span>
              <span className="text-muted-foreground mt-0.5 h-4 text-[11px] tabular-nums max-sm:hidden">
                {time >= 1 ? seconds(time) : ""}
              </span>
            </li>
          );
        })}
      </ol>
      {back && from > to && to >= 0 && (
        <div className="text-destructive relative mt-1 h-7">
          <span
            aria-hidden
            style={{ left: `${center(to)}%`, width: `${center(from) - center(to)}%` }}
            className="border-destructive/60 absolute top-0 h-3 rounded-b-lg border-x border-b"
          />
          <span
            aria-hidden
            style={{ left: `${center(to)}%` }}
            className="border-b-destructive/80 absolute -top-1 -translate-x-1/2 border-x-4 border-b-[5px] border-x-transparent"
          />
          <span
            style={{ left: `${(center(to) + center(from)) / 2}%` }}
            className="bg-card absolute top-1 flex -translate-x-1/2 items-center gap-1 px-1.5 text-[11px] whitespace-nowrap"
          >
            <Undo2 className="size-3" />
            {t("bd.attempt", { n: Math.max(2, trail.attempt), of: ATTEMPTS })}
          </span>
        </div>
      )}
      {back && (
        <p className="text-muted-foreground mt-2 line-clamp-2 text-xs" title={back.why}>
          {trail.key === CLOSING ? t("fl.fixWhy") : t("fl.backWhy")}{" "}
          <span className="text-foreground">{back.why.replaceAll("locked", t("bd.unlockedShort"))}</span>
        </p>
      )}
    </div>
  );
}

/* the same path, small, for a row that is closed */
export function MiniTrail({ steps, trail, state }: { steps: FlowStep[]; trail: FlowTrail | null; state: State }) {
  const at = state === "done" ? steps.length : trail?.step ? steps.indexOf(trail.step) : -1;
  return (
    <span aria-hidden className="hidden shrink-0 items-center gap-1 sm:flex">
      {steps.map((s, i) => (
        <span
          key={s}
          className={cn(
            "h-1.5 w-4 rounded-full transition-colors duration-300",
            i < at
              ? "bg-success"
              : i > at || state === "pending"
                ? "bg-border"
                : state === "running"
                  ? "bg-info"
                  : state === "blocked"
                    ? "bg-destructive"
                    : "bg-warning",
          )}
        />
      ))}
    </span>
  );
}

/* ---------- who is on it ---------- */

const known = (tool: string) => (["read", "search", "write"].includes(tool) ? tool : "other");
const actText = (tool: string, text: string) =>
  tool === "run" ? <span className="font-mono">{text}</span> : `${t(`bd.act.${known(tool)}`)} ${text}`;
const ACT_CLS: Record<string, string> = {
  read: "bg-info/50 h-1.5",
  search: "bg-info/50 h-1.5",
  write: "bg-success h-3",
  run: "bg-warning h-3",
  other: "bg-muted-foreground/50 h-1.5",
};

/* those at work, or in the last thing that happened: a review shows its three side by side */
export function Actors({ trail, events, now }: { trail: FlowTrail; events: FlowEvent[]; now: number }) {
  const actors = Object.values(trail.actors).filter((a) => a.active);
  if (!actors.length) return null;
  return (
    <ul className={cn("grid gap-2", actors.length > 1 && "lg:grid-cols-3")} aria-live="polite">
      {actors.map((a) => (
        <Actor key={a.role} actor={a} now={now} events={events} />
      ))}
    </ul>
  );
}
function Actor({ actor: a, now, events }: { actor: FlowActor; now: number; events: FlowEvent[] }) {
  const acts = events.filter((e) => e.role === a.role && e.kind === "tool" && Date.parse(e.at) >= a.since);
  return (
    <li className="bg-muted/40 min-w-0 rounded-lg p-3 text-sm">
      <div className="flex items-center gap-2">
        <span className="bg-info/10 text-info grid size-6 shrink-0 place-items-center rounded-md [&>svg]:size-3.5">
          {a.role === "forge" ? <Terminal /> : <Bot />}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{t(`bd.role.${a.role}`)}</span>
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
          {seconds(Math.max(0, (now - a.since) / 1000))}
        </span>
      </div>
      <p className="text-muted-foreground mt-1.5 truncate text-xs">
        {a.tool ? (
          actText(a.tool, a.doing)
        ) : a.role === "forge" ? (
          <span className="font-mono">{a.doing}</span>
        ) : (
          t("bd.thinking")
        )}
      </p>
      {/* one mark for each thing it did */}
      {a.role !== "forge" && acts.length > 0 && (
        <div className="mt-2 flex h-3 items-end gap-0.5" title={t("fl.acts", { n: acts.length })}>
          {acts.slice(-ACTS_SHOWN).map((e) => (
            <span key={e.n} className={cn("w-1 rounded-sm", ACT_CLS[e.tool ?? ""] ?? ACT_CLS.other)} />
          ))}
        </div>
      )}
    </li>
  );
}

/* ---------- what happened ---------- */

const LONG = 280;
function Line({ e }: { e: FlowEvent }) {
  const [all, setAll] = useState(false);
  const why = "text-muted-foreground";
  switch (e.kind) {
    case "text": {
      const long = e.text.length > LONG;
      return (
        <span className="leading-relaxed whitespace-pre-wrap">
          {long && !all ? `${e.text.slice(0, LONG)}… ` : e.text}
          {long && (
            <button
              type="button"
              onClick={() => setAll(!all)}
              className="text-primary cursor-pointer text-xs underline-offset-2 hover:underline"
            >
              {t(all ? "fl.less" : "fl.more")}
            </button>
          )}
        </span>
      );
    }
    case "tool":
      return <span className={cn(why, "text-xs")}>{actText(e.tool ?? "", e.text)}</span>;
    case "step":
      return <b className="font-medium">{t(`bd.step.${e.step}`)}</b>;
    case "back":
      return (
        <span className="text-destructive">
          {t("fl.wentBack")}{" "}
          <span className="whitespace-pre-wrap">{e.text.replaceAll("locked", t("bd.unlockedShort"))}</span>
        </span>
      );
    case "check":
      return (
        <span className="inline-flex items-center gap-1.5">
          {e.ok === false ? <X className="text-destructive size-3.5" /> : <Check className="text-success size-3.5" />}
          {e.text === "locked"
            ? t(e.ok === false ? "bd.unlocked" : "bd.locked")
            : `${e.text === "test" ? t("fl.tests") : e.text}${e.repo ? ` · ${e.repo}` : ""}`}
        </span>
      );
    case "finding":
      return (
        <span>
          <span className={e.ok === false ? "text-warning" : why}>
            {t(e.ok === false ? "rv.serious" : "fl.remark")} ·{" "}
          </span>
          {e.text}
        </span>
      );
    case "commit":
    case "merge":
      return (
        <span className={why}>
          {t(`fl.${e.kind}`)}{" "}
          <span className="font-mono text-xs">{/^[0-9a-f]{12,}$/.test(e.text) ? e.text.slice(0, 9) : e.text}</span>
          {e.repo ? ` · ${e.repo}` : ""}
        </span>
      );
    case "state":
      return (
        <b
          className={cn(
            "font-medium",
            e.state === "blocked" && "text-destructive",
            e.state === "waiting" && "text-warning",
          )}
        >
          {t(`bd.state.${e.state}`)}
        </b>
      );
    case "decision":
      return <span className="text-warning">{t(`fl.decision.${e.text}`)}</span>;
    case "note":
      return <span className={why}>{t(`bd.note.${e.text}`)}</span>;
    default:
      return null;
  }
}

/* A click goes to that moment. It stays at the end while things happen, unless the user is reading above. */
export function Feed({ flow, unit, locale }: { flow: Flow; unit: string; locale: string }) {
  const list = useRef<HTMLOListElement>(null);
  const stuck = useRef(true);
  const events = useMemo(
    () =>
      flow.shown.filter(
        (e) =>
          e.unit === unit && e.kind !== "begin" && e.kind !== "end" && !(e.kind === "state" && e.state === "running"),
      ),
    [flow.shown, unit],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new line is what moves it
  useEffect(() => {
    const el = list.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [events.length]);
  if (!events.length) return <p className="text-muted-foreground text-sm">{t("bd.noActs")}</p>;
  return (
    <ol
      ref={list}
      onScroll={(e) => {
        const el = e.currentTarget;
        stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-88 overflow-y-auto rounded-lg border py-1 text-sm"
    >
      {events.map((e, i) => {
        const before = events[i - 1];
        const other = !before || before.role !== e.role || before.kind === "step";
        const agent = e.role !== "forge";
        return (
          <li key={e.n} className={cn("flex gap-3 px-3 py-1", e.kind === "step" && i > 0 && "mt-1 border-t pt-2")}>
            <button
              type="button"
              onClick={() => flow.seekTo(e)}
              title={t("fl.goTo")}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 h-fit shrink-0 cursor-pointer rounded pt-0.5 text-[11px] tabular-nums outline-none focus-visible:ring-2"
            >
              {new Date(e.at).toLocaleTimeString(locale)}
            </button>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {agent && other && (
                <span className="text-muted-foreground block text-xs font-medium">{t(`bd.role.${e.role}`)}</span>
              )}
              <Line e={e} />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
