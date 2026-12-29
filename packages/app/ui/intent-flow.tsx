"use client";
import { Download, FolderGit2, History, Pause, Play, Radio, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { call, save } from "@/lib/engine";
import { cn } from "@/lib/utils";
import {
  type Clock,
  clockOf,
  type FlowState,
  type FlowStep,
  type FlowTrail,
  flowAt,
  flowSummary,
  realAt,
  shownAt,
  steady,
} from "@/model/flow-state";
/* The construction as it happens, and again afterwards: the path of each work unit, who is on it and what each one does.
   All of it comes from the log (src/flow/flow-state.ts): nothing moves on the page that did not happen. */
import { t } from "@/model/i18n";
import type { FlowEvent, IntentView, State } from "@/model/intents";
import { which } from "@/model/intents";

const POLL_MS = 1_500;
const TICK_MS = 100;
const SPEEDS = [1, 5, 20, 60];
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
  const { project, ref } = intent;
  const [events, setEvents] = useState<FlowEvent[] | null>(null);
  const next = useRef(0);
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(async () => {
    const from = next.current;
    try {
      const more = await call("construction.log", { ...which({ project, ref }), after: from });
      if (next.current !== from) return; // another one brought them
      if (more.length) next.current = more.at(-1)!.n + 1;
      setEvents((all) => (more.length || !all ? steady([...(all ?? []), ...more]) : all));
    } catch {
      setEvents((all) => all ?? []);
    }
  }, [project, ref]);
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
      <button
        type="button"
        onClick={() =>
          save(`${intent.ref}-log.json`, "construction.record", which(intent)).catch((e) =>
            toast.error((e as Error).message),
          )
        }
        className="hover:text-foreground focus-visible:ring-ring/40 inline-flex items-center gap-1 rounded underline-offset-2 outline-none hover:underline focus-visible:ring-2"
      >
        <Download className="size-3" />
        {t("fl.downloadLog")}
      </button>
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
    <div className="text-muted-foreground flex items-start gap-2 text-xs">
      <FolderGit2 className="mt-0.5 size-3.5 shrink-0" />
      <p>
        {t("fl.repos")}:{" "}
        {[...made].map(([name, what], i) => (
          <span key={name}>
            {i > 0 && ", "}
            <span className="text-foreground font-mono">{name}</span> ({what.map((w) => t(`fl.repo.${w}`)).join(", ")})
          </span>
        ))}
      </p>
    </div>
  );
}

/* the path of a unit, small, for the list of them */
export function MiniTrail({ steps, trail, state }: { steps: FlowStep[]; trail: FlowTrail | null; state: State }) {
  const at = state === "done" ? steps.length : trail?.step ? steps.indexOf(trail.step) : -1;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {!!trail?.backs.length && (
        <span
          className="text-warning order-last ml-1 inline-flex items-center gap-1 text-xs tabular-nums"
          title={t(trail.backs.length > 1 ? "fl.backs" : "fl.back", { n: trail.backs.length })}
        >
          <Undo2 aria-hidden className="size-3" />
          {trail.backs.length}×
        </span>
      )}
      {steps.map((s, i) => (
        <span
          key={s}
          className={cn(
            "h-1 max-w-5 flex-1 rounded-full transition-colors duration-300",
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
