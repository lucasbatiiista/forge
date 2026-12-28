"use client";
/* The path of one work unit, or of the closing: its steps one under the other, what each agent did and says inside the
   step where it happened, and the ways back beside them. The path of the whole intent is the one across the page
   (intent-stage.tsx); this one goes down, so that nobody takes one for the other. All of it comes from the log. */
import { t } from "@forge/shared";
import {
  Bot,
  Check,
  ChevronDown,
  Eye,
  FilePen,
  FlaskConical,
  GitMerge,
  Hammer,
  ListChecks,
  Loader2,
  type LucideIcon,
  PackageCheck,
  ScanSearch,
  Search,
  Terminal,
  Undo2,
  UserCheck,
  Wrench,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { FlowActor, FlowStep, FlowTrail } from "../src/flow/flow-state.ts";
import { type BuildRole, CLOSING, type FlowEvent, type FlowKind, type State } from "../src/flow/types.ts";
import { type Flow, seconds } from "./intent-flow";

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
const locked = (text: string) => text.replaceAll("locked", t("bd.unlockedShort"));

/* ---------- the ways back ---------- */

type Way = { from: number; to: number; lane: number; times: number; live: boolean; text: string };

/* only those the engine makes (build-unit.ts, closing.ts) */
function waysBack(trail: FlowTrail, steps: FlowStep[], state: State, events: FlowEvent[]): Way[] {
  const closing = trail.key === CLOSING;
  const to = closing ? 0 : steps.indexOf("code");
  const asked = events.filter((e) => e.kind === "decision" && e.text === "changes").length;
  const again = !closing && state === "running" && trail.step === "code" && trail.attempt > 1;
  const last = trail.backs.at(-1)?.from;
  const from: FlowStep[] = closing ? ["checks", "evaluate"] : ["checks", "review", "merge"];
  return from
    .filter((s) => to >= 0 && steps.indexOf(s) > to)
    .map((s, lane) => {
      const times = s === "merge" || s === "evaluate" ? asked : trail.backs.filter((b) => b.from === s).length;
      const key = `fw.${times ? "did" : "if"}.${closing ? "closing." : ""}${s}`;
      return {
        from: steps.indexOf(s),
        to,
        lane,
        times,
        live: again && last === s,
        text: t(key, { to: t(`bd.step.${steps[to]}`) }) + (times > 1 ? ` · ${times}×` : ""),
      };
    });
}
const LANE = 9;
const MID = 14; // the middle of a dot, from the top of its step
const tone = (w: Way) =>
  w.live
    ? "border-destructive text-destructive"
    : w.times
      ? "border-warning text-warning"
      : "border-muted-foreground/40 text-muted-foreground/60";

/* the part of each way that goes by this step; steps grow with what is in them, and the lines with them */
function Lanes({ ways, at, width }: { ways: Way[]; at: number; width: number }) {
  return (
    <span aria-hidden className="absolute inset-y-0 left-0" style={{ width }}>
      {ways
        .filter((w) => at >= w.to && at <= w.from)
        .toSorted((a, b) => a.times - b.times)
        .map((w) => {
          const left = width - 10 - w.lane * LANE;
          const line = cn(
            "absolute transition-colors duration-500",
            w.times ? "border-solid" : "border-dashed",
            tone(w),
          );
          const thick = w.times ? 2 : 1;
          if (at === w.to)
            return (
              <span key={w.lane}>
                <span
                  className={cn(line, "rounded-tl-md")}
                  style={{ left, right: 4, top: MID, bottom: 0, borderTopWidth: thick, borderLeftWidth: thick }}
                />
                <span
                  className={cn(
                    "absolute border-y-4 border-l-[6px] border-y-transparent",
                    tone(w),
                    "border-y-transparent",
                  )}
                  style={{
                    right: 0,
                    top: MID - 4 + thick / 2,
                    borderTopColor: "transparent",
                    borderBottomColor: "transparent",
                    borderLeftColor: "currentColor",
                  }}
                />
              </span>
            );
          if (at === w.from)
            return (
              <span
                key={w.lane}
                className={cn(line, "rounded-bl-md")}
                style={{ left, right: 0, top: 0, height: MID, borderBottomWidth: thick, borderLeftWidth: thick }}
              />
            );
          return <span key={w.lane} className={cn(line, "inset-y-0")} style={{ left, borderLeftWidth: thick }} />;
        })}
    </span>
  );
}

/* ---------- what happened in a step ---------- */

/* each time the work was in a step: a second one is a new attempt, and says why */
type Visit = { step: FlowStep; attempt: number; why: string; events: FlowEvent[] };
function visitsOf(events: FlowEvent[]): Visit[] {
  const all: Visit[] = [];
  let why = "";
  for (const e of events) {
    const now = all.at(-1);
    if (e.kind === "step" && e.step) {
      /* the same one again, with nothing that sent it back, is a stop that went on */
      if (now?.step !== e.step || why) all.push({ step: e.step, attempt: e.attempt ?? 1, why, events: [] });
      why = "";
    } else if (now && e.kind !== "end" && e.kind !== "begin" && e.kind !== "state") now.events.push(e);
    if (e.kind === "back") why = e.text;
  }
  return all;
}

/* what one of them did in a row; the three of a review work at once, and each has its own */
type Turn = { role: BuildRole; events: FlowEvent[] };
function turnsOf(v: Visit, active: FlowActor[]): Turn[] {
  const all: Turn[] = [];
  for (const e of v.events) {
    const mine = v.step === "review" ? all.find((x) => x.role === e.role) : all.at(-1);
    if (mine?.role === e.role) mine.events.push(e);
    else all.push({ role: e.role, events: [e] });
  }
  for (const a of active)
    if (all.findLast((x) => x.role === a.role) === undefined) all.push({ role: a.role, events: [] });
  return all;
}

const KNOWN = ["read", "search", "write"];
const kindOf = (tool = "") => (KNOWN.includes(tool) ? tool : tool === "run" ? "run" : "other");
const TOOL_ICON: Record<string, LucideIcon> = {
  read: Eye,
  search: Search,
  write: FilePen,
  run: Terminal,
  other: Wrench,
};
const TOOL_CLS: Record<string, string> = { write: "text-success", run: "text-warning" };

/* the same thing many times in a row is one line, with the last of them; all are there for who opens it */
function Tools({ events }: { events: FlowEvent[] }) {
  const [open, setOpen] = useState(false);
  const kind = kindOf(events[0]!.tool);
  const Icon = TOOL_ICON[kind]!;
  const last = events.at(-1)!;
  const many = events.length > 1;
  const name = <span className="font-mono text-[11px] [overflow-wrap:anywhere]">{last.text}</span>;
  const head = (
    <>
      <Icon className={cn("mt-0.5 size-3.5 shrink-0", TOOL_CLS[kind] ?? "text-info")} />
      <span className={cn("min-w-0 text-left", many && !open && "truncate")}>
        <span className="text-foreground/80">
          {many ? t(`bd.many.${kind}`, { n: events.length }) : kind === "run" ? t("bd.act.run") : t(`bd.act.${kind}`)}
        </span>{" "}
        {!open && name}
      </span>
    </>
  );
  if (!many) return <p className="text-muted-foreground flex gap-2 text-xs">{head}</p>;
  return (
    <div className="text-muted-foreground text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="hover:text-foreground focus-visible:ring-ring/40 flex w-full min-w-0 cursor-pointer gap-2 rounded outline-none focus-visible:ring-2"
      >
        {head}
        <ChevronDown className={cn("mt-0.5 ml-auto size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="mt-1.5 ml-5.5 space-y-0.5 font-mono text-[11px]">
          {events.map((e) => (
            <li key={e.n} className="[overflow-wrap:anywhere]">
              {e.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const LONG = 420;
function Said({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > LONG;
  return (
    <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
      {long && !all ? `${text.slice(0, LONG)}… ` : text}
      {long && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="text-primary ml-1 cursor-pointer text-xs underline-offset-2 hover:underline"
        >
          {t(all ? "fl.less" : "fl.more")}
        </button>
      )}
    </p>
  );
}

function Line({ e }: { e: FlowEvent }) {
  const quiet = "text-muted-foreground text-xs";
  switch (e.kind) {
    case "text":
      return <Said text={e.text} />;
    case "back":
      return (
        <p className="text-destructive flex gap-2 text-xs">
          <Undo2 className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {t("fl.wentBack")} {locked(e.text)}
          </span>
        </p>
      );
    case "check":
      return (
        <p className="flex items-center gap-2 text-xs">
          {e.ok === false ? <X className="text-destructive size-3.5" /> : <Check className="text-success size-3.5" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {e.text === "locked"
              ? t(e.ok === false ? "bd.unlocked" : "bd.locked")
              : `${e.text === "test" ? t("fl.tests") : e.text}${e.repo ? ` · ${e.repo}` : ""}`}
          </span>
        </p>
      );
    case "finding":
      return (
        <p className="text-sm leading-relaxed">
          <span className={e.ok === false ? "text-warning" : "text-muted-foreground"}>
            {t(e.ok === false ? "rv.serious" : "fl.remark")} ·{" "}
          </span>
          {e.text}
        </p>
      );
    case "commit":
    case "merge":
      return (
        <p className={quiet}>
          {t(`fl.${e.kind}`)}{" "}
          <span className="font-mono">{/^[0-9a-f]{12,}$/.test(e.text) ? e.text.slice(0, 9) : e.text}</span>
          {e.repo ? ` · ${e.repo}` : ""}
        </p>
      );
    case "decision":
      return <p className="text-warning text-xs">{t(`fl.decision.${e.text}`)}</p>;
    case "note":
      return <p className={quiet}>{t(`bd.note.${e.text}`)}</p>;
    default:
      return null;
  }
}

function TurnView({ turn, actor, flow, locale }: { turn: Turn; actor?: FlowActor; flow: Flow; locale: string }) {
  const first = turn.events[0];
  const parts: FlowEvent[][] = [];
  for (const e of turn.events) {
    const last = parts.at(-1);
    if (e.kind === "tool" && last?.[0]?.kind === "tool" && kindOf(last[0].tool) === kindOf(e.tool)) last.push(e);
    else parts.push([e]);
  }
  const forge = turn.role === "forge";
  return (
    <div className="flex gap-3">
      <span
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-md [&>svg]:size-3.5",
          forge ? "bg-muted text-muted-foreground" : "bg-info/10 text-info",
        )}
      >
        {forge ? <Terminal /> : <Bot />}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="flex min-h-6 items-center gap-2 text-xs">
          <span className="font-medium">{t(`bd.role.${turn.role}`)}</span>
          {actor ? (
            <span className="text-info ml-auto tabular-nums">
              {seconds(Math.max(0, (flow.now - actor.since) / 1000))}
            </span>
          ) : (
            first && (
              <button
                type="button"
                onClick={() => flow.seekTo(first)}
                title={t("fl.goTo")}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 ml-auto cursor-pointer rounded text-[11px] tabular-nums outline-none focus-visible:ring-2"
              >
                {new Date(first.at).toLocaleTimeString(locale)}
              </button>
            )
          )}
        </p>
        {parts.map((p) => (
          <div key={p[0]!.n} className="motion-safe:animate-in motion-safe:fade-in">
            {p[0]!.kind === "tool" ? <Tools events={p} /> : <Line e={p[0]!} />}
          </div>
        ))}
        {actor && (
          <p className="text-info flex items-center gap-2 text-xs">
            <Loader2 className="size-3.5 shrink-0 motion-safe:animate-spin" />
            {forge && actor.doing ? (
              <span className="min-w-0 truncate font-mono">{actor.doing}</span>
            ) : (
              t(forge ? "bd.working" : "bd.thinking")
            )}
          </p>
        )}
      </div>
    </div>
  );
}

/* It stays at the end while things happen, unless the user is reading above. */
function Activity({
  visits,
  active,
  flow,
  locale,
}: {
  visits: Visit[];
  active: FlowActor[];
  flow: Flow;
  locale: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const count = visits.reduce((n, v) => n + v.events.length, 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new line is what moves it
  useEffect(() => {
    const el = box.current;
    if (el && stuck.current && (active.length || flow.at !== null)) el.scrollTop = el.scrollHeight;
  }, [count, active.length]);
  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-112 space-y-4 overflow-y-auto"
    >
      {visits.map((v, i) => {
        const at = i === visits.length - 1 ? active : [];
        const turns = turnsOf(v, at);
        return (
          <div key={`${v.attempt} ${v.events[0]?.n ?? "now"}`} className="space-y-4">
            {v.why && (
              <p className="text-warning flex items-center gap-2 text-xs">
                <Undo2 className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate" title={locked(v.why)}>
                  {t("fw.again", { n: v.attempt, why: locked(v.why) })}
                </span>
                <span className="bg-warning/30 h-px min-w-6 flex-1" />
              </p>
            )}
            {turns.map((turn, k) => (
              <TurnView
                key={`${turn.role} ${turn.events[0]?.n ?? "now"}`}
                turn={turn}
                /* the last thing of who is at work now */
                actor={
                  turns.findLastIndex((x) => x.role === turn.role) === k
                    ? at.find((a) => a.role === turn.role)
                    : undefined
                }
                flow={flow}
                locale={locale}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/* ---------- the path ---------- */

/* `here`: what waits for the user in the step where it is. `inside`: what a step has to show besides its log, and the
   kind of line that would only say it again. */
export function Steps({
  trail,
  steps,
  state,
  flow,
  locale,
  here,
  inside,
}: {
  trail: FlowTrail;
  steps: FlowStep[];
  state: State;
  flow: Flow;
  locale: string;
  here?: ReactNode;
  inside?: Partial<Record<FlowStep, { body: ReactNode; instead: FlowKind }>>;
}) {
  const events = useMemo(() => flow.shown.filter((e) => e.unit === trail.key), [flow.shown, trail.key]);
  const visits = useMemo(() => visitsOf(events), [events]);
  const ways = waysBack(trail, steps, state, events);
  const at = state === "done" ? steps.length : trail.step ? steps.indexOf(trail.step) : -1;
  const [picked, setPicked] = useState<Partial<Record<FlowStep, boolean>>>({});
  /* the one at work opens by itself, whatever was closed before */
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new step is what resets it
  useEffect(() => setPicked({}), [trail.step, trail.attempt]);
  const width = ways.length ? 14 + ways.length * LANE : 0;
  return (
    <ol aria-label={t("fw.path")}>
      {steps.map((s, i) => {
        const x = trail.steps[s];
        const look: Look =
          i < at
            ? "done"
            : i > at
              ? x?.failed
                ? "failed"
                : "todo"
              : state === "running"
                ? "now"
                : state === "waiting" || state === "changes"
                  ? "waiting"
                  : state === "blocked"
                    ? "failed"
                    : "todo";
        const Icon = look === "done" ? Check : STEP_ICON[s];
        const mine = visits.filter((v) => v.step === s);
        const current = i === at;
        const active = current && state === "running" ? Object.values(trail.actors).filter((a) => a.active) : [];
        const extra = inside?.[s];
        /* the last visit says it in full in `inside` */
        const told = mine
          .map((v, k) =>
            extra && k === mine.length - 1 ? { ...v, events: v.events.filter((e) => e.kind !== extra.instead) } : v,
          )
          .filter((v) => v.events.length || v.why || active.length);
        const some = told.length > 0 || !!extra || (current && !!here);
        const open = some && (picked[s] ?? current);
        const time = x ? (x.ms + (x.since && state === "running" ? Math.max(0, flow.now - x.since) : 0)) / 1000 : 0;
        const way = ways.find((w) => w.from === i);
        const all = mine.flatMap((v) => v.events);
        const acts = all.filter((e) => e.kind === "tool").length;
        const last = all.findLast((e) => e.kind === "text")?.text;
        const redone = s === "tests" ? Math.max(0, (trail.actors.tests?.turns ?? 0) - 1) : 0;
        return (
          <li
            key={s}
            aria-current={current ? "step" : undefined}
            className="relative flex gap-3"
            style={{ paddingLeft: width }}
          >
            <Lanes ways={ways} at={i} width={width} />
            <span className="relative flex shrink-0 flex-col items-center">
              <span
                className={cn(
                  "relative z-1 grid size-7 place-items-center rounded-full border transition-colors duration-300 [&>svg]:size-3.5",
                  LOOK[look],
                )}
              >
                <Icon />
              </span>
              {i < steps.length - 1 && (
                <span
                  aria-hidden
                  className={cn("w-0.5 flex-1 transition-colors duration-500", i < at ? "bg-success/50" : "bg-border")}
                />
              )}
            </span>
            <div className={cn("min-w-0 flex-1", i < steps.length - 1 && (open ? "pb-6" : "pb-4"))}>
              <button
                type="button"
                disabled={!some}
                aria-expanded={some ? open : undefined}
                onClick={() => setPicked({ ...picked, [s]: !open })}
                className="group focus-visible:ring-ring/40 flex min-h-7 w-full cursor-pointer items-center gap-2 rounded text-left outline-none focus-visible:ring-2 disabled:cursor-default"
              >
                <span className={cn("text-sm", look === "todo" ? "text-muted-foreground" : "font-medium")}>
                  {t(`bd.step.${s}`)}
                </span>
                <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                  {[
                    !open && acts ? t(acts === 1 ? "fl.act" : "fl.acts", { n: acts }) : null,
                    time >= 1 ? seconds(time) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {some && (
                  <ChevronDown
                    className={cn(
                      "text-muted-foreground group-hover:text-foreground size-4 shrink-0 transition-transform",
                      open && "rotate-180",
                    )}
                  />
                )}
              </button>
              {!open && last && <p className="text-muted-foreground truncate text-xs">{last}</p>}
              {way && (way.times > 0 || look !== "done") && (
                <p
                  className={cn(
                    "text-xs",
                    way.times
                      ? cn("font-medium", way.live ? "text-destructive" : "text-warning")
                      : "text-muted-foreground",
                  )}
                >
                  {way.text}
                </p>
              )}
              {redone > 0 && <p className="text-warning text-xs font-medium">{t("fw.redone")}</p>}
              {open && (
                <div className="mt-3 space-y-4">
                  {current && here}
                  {extra?.body}
                  {told.length > 0 && <Activity visits={told} active={active} flow={flow} locale={locale} />}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
