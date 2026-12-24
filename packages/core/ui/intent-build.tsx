"use client";
/* The construction of an intent: what the user confirms before it starts, each work unit with what it went through and
   who is on it now, and the decisions that are theirs. */
import { t } from "@forge/shared";
import {
  Bot,
  Check,
  ChevronDown,
  FileDiff,
  GitBranch,
  Hammer,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  ATTEMPTS,
  BUILD_MODES,
  type BuildItem,
  type BuildMode,
  type BuildStep,
  type BuildView,
  type Commands,
  type IntentView,
  type PlanUnit,
  type UnitRecord,
} from "../src/flow/types.ts";
import { base, type Changed, field, useWrite } from "./intent-split";
import { ago, Card, PANEL, STATE_CLS, STATE_ICON } from "./intents";
import { viaName } from "./made-by";
import { api } from "./tasks";

const LABEL = "mb-1.5 block text-sm font-medium";
const FAST_MS = 1_500;
const seconds = (n: number) =>
  n < 60 ? t("rv.seconds", { n: Math.round(n) }) : t("rv.minutes", { n: Math.round(n / 60) });

/* follows it closely while agents work; the rest of the time, with every change of the intent */
function useBuild(intent: IntentView, tick: unknown) {
  const [view, setView] = useState<BuildView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const url = `${base(intent)}/construction`;
  const load = useCallback(
    () =>
      api(url).then(
        (v) => {
          setView(v as BuildView);
          setFailed(null);
        },
        (e) => setFailed((e as Error).message),
      ),
    [url],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` and the state say that something changed
  useEffect(() => void load(), [load, tick, intent.last.at, intent.stage.state]);
  const running = !!view?.running;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(load, FAST_MS);
    return () => clearInterval(id);
  }, [running, load]);
  return { view, failed, load };
}

export function Construction({
  intent,
  tick,
  locale,
  onChanged,
}: {
  intent: IntentView;
  tick: unknown;
  locale: string;
  onChanged: Changed;
}) {
  const { view, failed, load } = useBuild(intent, tick);
  const changed = async () => {
    await Promise.all([load(), onChanged()]);
  };
  if (failed) return <p className="text-muted-foreground text-sm">{failed}</p>;
  if (!view) return null;
  if (!intent.construction) return <Start intent={intent} view={view} onChanged={changed} />;
  return (
    <div className="space-y-4">
      <Status intent={intent} view={view} onChanged={changed} />
      <ol aria-label={t("bd.units")} className={cn(PANEL, "divide-y")}>
        {view.units.map(({ unit, record }) => (
          <Unit
            key={unit.key}
            intent={intent}
            view={view}
            unit={unit}
            record={record}
            locale={locale}
            onChanged={changed}
          />
        ))}
      </ol>
    </div>
  );
}

const post = (intent: IntentView, body: object) => api(`${base(intent)}/construction`, "POST", body);

/* ---------- before it starts ---------- */

function Problem({ problem }: { problem: NonNullable<BuildView["problem"]> }) {
  const key = `bd.problem.${problem.code}`;
  const known = t(key);
  return (
    <p className="border-warning/50 bg-warning/5 rounded-lg border px-3 py-2 text-sm">
      {known === key ? problem.message : known}
    </p>
  );
}

function Modes({ value, onChange }: { value: BuildMode; onChange: (m: BuildMode) => void }) {
  return (
    <fieldset>
      <legend className={LABEL}>{t("bd.mode")}</legend>
      <div className="bg-background divide-y overflow-hidden rounded-xl border">
        {BUILD_MODES.map((m) => (
          <label
            key={m}
            className={cn(
              "has-[:focus-visible]:ring-ring/40 flex cursor-pointer items-start gap-3 px-4 py-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset",
              value === m ? "bg-primary/10" : "hover:bg-muted/60",
            )}
          >
            <input
              type="radio"
              name="build-mode"
              checked={value === m}
              onChange={() => onChange(m)}
              className="accent-primary mt-0.5 size-4 shrink-0 cursor-pointer outline-none"
            />
            <span className="min-w-0">
              <span className="block font-medium">{t(`bd.mode.${m}`)}</span>
              <span className="text-muted-foreground block text-xs leading-relaxed">{t(`bd.mode.${m}Hint`)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const asCommands = (c: { prepare: string; test: string; checks: string }): Commands => ({
  prepare: c.prepare.trim(),
  test: c.test.trim(),
  checks: c.checks
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean),
});

function CommandFields({
  value,
  onChange,
}: {
  value: { prepare: string; test: string; checks: string };
  onChange: (v: { prepare: string; test: string; checks: string }) => void;
}) {
  const line = "font-mono text-xs";
  return (
    <fieldset className="space-y-4">
      <legend className="sr-only">{t("bd.commands")}</legend>
      {(["prepare", "test"] as const).map((k) => (
        <label key={k} className="block">
          <span className={LABEL}>{t(`bd.commands.${k}`)}</span>
          <input
            value={value[k]}
            onChange={(e) => onChange({ ...value, [k]: e.target.value })}
            spellCheck={false}
            className={cn(field, line, "h-10")}
          />
          <span className="text-muted-foreground mt-1.5 block text-xs">{t(`bd.commands.${k}Hint`)}</span>
        </label>
      ))}
      <label className="block">
        <span className={LABEL}>{t("bd.commands.checks")}</span>
        <textarea
          value={value.checks}
          onChange={(e) => onChange({ ...value, checks: e.target.value })}
          rows={2}
          spellCheck={false}
          className={cn(field, line, "py-2.5")}
        />
        <span className="text-muted-foreground mt-1.5 block text-xs">{t("bd.commands.checksHint")}</span>
      </label>
      <p className="text-muted-foreground flex items-start gap-2 text-xs leading-relaxed">
        <Terminal className="mt-0.5 size-3.5 shrink-0" />
        {t("bd.commands.warning")}
      </p>
    </fieldset>
  );
}
const textOf = (c: Commands) => ({ prepare: c.prepare, test: c.test, checks: c.checks.join("\n") });

function Start({ intent, view, onChanged }: { intent: IntentView; view: BuildView; onChanged: Changed }) {
  const [mode, setMode] = useState<BuildMode>("auto");
  const [commands, setCommands] = useState(() => textOf(view.commands));
  const { busy, run } = useWrite(onChanged);
  return (
    <Card>
      <div>
        <h2 className="text-base font-semibold">{t("bd.start")}</h2>
        <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
          {t(view.review ? "bd.startHint" : "bd.startHintNoReview")}
        </p>
      </div>
      {view.problem ? (
        <Problem problem={view.problem} />
      ) : (
        <>
          <Modes value={mode} onChange={setMode} />
          <CommandFields value={commands} onChange={setCommands} />
          <p className="text-muted-foreground flex items-start gap-2 text-xs leading-relaxed">
            <GitBranch className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {t("bd.branchHint", { repo: view.repo ?? "" })}{" "}
              <span className="font-mono [overflow-wrap:anywhere]">{view.branch}</span>
            </span>
          </p>
          <Button
            disabled={busy}
            onClick={() => run(() => post(intent, { action: "start", mode, commands: asCommands(commands) }))}
          >
            {busy ? <Loader2 className="animate-spin" /> : <Hammer />}
            {t("bd.startButton")}
          </Button>
        </>
      )}
    </Card>
  );
}

/* ---------- where it stands ---------- */

function Status({ intent, view, onChanged }: { intent: IntentView; view: BuildView; onChanged: Changed }) {
  const { busy, run } = useWrite(onChanged);
  const [diff, setDiff] = useState(false);
  const [editing, setEditing] = useState(false);
  const { mode, done, total } = intent.construction!;
  const stage = intent.stages.find((s) => s.id === "construction")!;
  const over = stage.state === "done";
  const waits = view.units.some((u) => u.record?.state === "waiting" || u.record?.state === "blocked");
  const title = over
    ? "bd.over"
    : view.stopping
      ? "bd.stopping"
      : view.running
        ? "bd.running"
        : waits || stage.state === "blocked"
          ? "bd.needsYou"
          : "bd.paused";
  const active = intent.status === "active";
  return (
    <section className={cn(PANEL, "space-y-4 p-5")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {view.running && <Loader2 className="text-info size-4 animate-spin" />}
            {over && <Check className="text-success size-4" />}
            {t(title)}
          </h2>
          <p className="text-muted-foreground mt-0.5 text-sm">{t("bd.progress", { n: done, total })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {done > 0 && (
            <Button size="sm" variant="ghost" aria-expanded={diff} onClick={() => setDiff(!diff)}>
              <FileDiff />
              {t(diff ? "bd.hideDiff" : "bd.allDiff")}
            </Button>
          )}
          {!over && active && (
            <Select
              value={mode}
              ariaLabel={t("bd.mode")}
              menuWidth={300}
              onChange={(m) => run(() => post(intent, { action: "mode", mode: m }))}
              options={BUILD_MODES.map((m) => ({ value: m, label: t(`bd.mode.${m}`) }))}
              triggerClassName="h-8"
            />
          )}
          {view.running ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || view.stopping}
              onClick={() => run(() => post(intent, { action: "stop" }))}
            >
              <Square />
              {t("bd.stop")}
            </Button>
          ) : (
            !over &&
            active &&
            !waits && (
              <Button size="sm" disabled={busy} onClick={() => run(() => post(intent, { action: "start" }))}>
                <Play />
                {t("bd.goOn")}
              </Button>
            )
          )}
        </div>
      </div>
      <div role="presentation" className="bg-muted h-1.5 overflow-hidden rounded-full">
        <div className="bg-success h-full rounded-full" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      {stage.state === "blocked" && !waits && stage.reason && (
        <p className="border-destructive/40 bg-destructive/5 rounded-lg border px-3 py-2 text-sm">{stage.reason}</p>
      )}
      {view.problem && !over && <Problem problem={view.problem} />}
      <p className="text-muted-foreground flex items-start gap-2 text-xs leading-relaxed">
        <GitBranch className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {t(over ? "bd.overHint" : "bd.branchHint", { repo: view.repo ?? "" })}{" "}
          <span className="font-mono [overflow-wrap:anywhere]">{view.branch}</span>
        </span>
      </p>
      {!over && !view.running && active && (
        <EditCommands intent={intent} view={view} open={editing} onOpen={setEditing} onChanged={onChanged} />
      )}
      {diff && <Diff url={`${base(intent)}/construction/diff`} of={done} />}
    </section>
  );
}

/* the commands can be what is wrong: a new list goes with the next start */
function EditCommands({
  intent,
  view,
  open,
  onOpen,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  open: boolean;
  onOpen: (v: boolean) => void;
  onChanged: Changed;
}) {
  const [commands, setCommands] = useState(() => textOf(view.commands));
  const { busy, run } = useWrite(onChanged);
  const waiting = view.units.some((u) => u.record?.state === "waiting");
  if (waiting) return null;
  if (!open && view.confirmed)
    return (
      <Button size="sm" variant="ghost" className="text-muted-foreground -ml-2.5" onClick={() => onOpen(true)}>
        <Terminal />
        {t("bd.commands.edit")}
      </Button>
    );
  return (
    <div className="space-y-4 border-t pt-4">
      <CommandFields value={commands} onChange={setCommands} />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            run(() => post(intent, { action: "start", commands: asCommands(commands) })).then(() => onOpen(false))
          }
        >
          <Play />
          {t("bd.commands.save")}
        </Button>
        {view.confirmed && (
          <Button size="sm" variant="ghost" onClick={() => onOpen(false)}>
            {t("bd.cancel")}
          </Button>
        )}
      </div>
    </div>
  );
}

/* ---------- a work unit ---------- */

const STEPS: BuildStep[] = ["prepare", "tests", "code", "checks", "review", "merge"];

function Unit({
  intent,
  view,
  unit,
  record: r,
  locale,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  unit: PlanUnit;
  record: UnitRecord | null;
  locale: string;
  onChanged: Changed;
}) {
  const now = view.now.filter((n) => n.unit === unit.key);
  /* the file says running, and nothing runs: Forge ended in the middle */
  const state = r ? (r.state === "running" && !view.running ? "pending" : r.state) : "pending";
  const live = state !== "done" && state !== "pending";
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = !!r && (open ?? live);
  const Icon = STATE_ICON[state];
  const after = unit.depends_on.map((k) => view.units.find((u) => u.unit.key === k)?.unit.title ?? k);
  return (
    <li>
      <button
        type="button"
        disabled={!r}
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
        className="focus-visible:ring-ring/40 flex w-full cursor-pointer items-center gap-3 px-5 py-4 text-left outline-none focus-visible:ring-3 focus-visible:ring-inset disabled:cursor-default"
      >
        <span
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-full border [&>svg]:size-3.5",
            STATE_CLS[state],
          )}
        >
          <Icon className={cn(state === "running" && "animate-spin")} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{unit.title}</span>
          <span className="text-muted-foreground block text-xs">
            {[
              t(r ? `bd.state.${state}` : "bd.notStarted"),
              r && live && state !== "waiting" ? t(`bd.step.${r.step}`) : null,
              r && live && r.attempt > 1 ? t("bd.attempt", { n: r.attempt, of: ATTEMPTS }) : null,
              !r && after.length ? t("bd.after", { list: after.join(", ") }) : null,
              r?.size && state === "done" ? t("bd.size", { ...r.size }) : null,
              r?.ended ? ago(r.ended, locale) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {r && (
          <ChevronDown className={cn("text-muted-foreground size-4 transition-transform", shown && "rotate-180")} />
        )}
      </button>
      {shown && r && (
        <div className="space-y-5 px-5 pb-5 sm:pl-15">
          <p className="text-sm leading-relaxed">{unit.description}</p>
          <Steps unit={unit} r={r} review={view.review} />
          {now.length > 0 && <Now now={now} />}
          {state === "waiting" && <Decision intent={intent} r={r} onChanged={onChanged} />}
          {state === "blocked" && <Blocked intent={intent} r={r} onChanged={onChanged} />}
          {r.checks.length > 0 && <Checks r={r} commands={view.commands} />}
          {r.findings.length > 0 && <Findings r={r} />}
          <More intent={intent} r={r} running={view.running} />
        </div>
      )}
    </li>
  );
}

/* the path of the unit; the steps it does not have are not there */
function Steps({ unit, r, review }: { unit: PlanUnit; r: UnitRecord; review: boolean }) {
  const has = STEPS.filter(
    (s) => (s !== "tests" || (unit.criteria.length > 0 && !r.untested)) && (s !== "review" || review),
  );
  const at = r.state === "done" ? has.length : has.indexOf(r.step);
  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      {has.map((s, i) => (
        <li
          key={s}
          aria-current={i === at ? "step" : undefined}
          className={cn(
            "flex items-center gap-1.5 [&>svg]:size-3.5",
            i < at ? "text-success" : i === at ? "text-foreground font-medium" : "text-muted-foreground",
          )}
        >
          {i < at ? <Check /> : <span className={cn("size-1.5 rounded-full", i === at ? "bg-primary" : "bg-border")} />}
          {t(`bd.step.${s}`)}
        </li>
      ))}
    </ol>
  );
}

function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
/* who is at work, and on what */
function Now({ now }: { now: BuildView["now"] }) {
  const clock = useClock();
  return (
    <ul className="space-y-2.5" aria-live="polite">
      {now.map((n) => (
        <li key={n.role} className="flex items-start gap-3 text-sm">
          <span className="bg-info/10 text-info grid size-7 shrink-0 place-items-center rounded-lg [&>svg]:size-4">
            {n.role === "forge" ? <Terminal /> : <Bot />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">
              {t(`bd.role.${n.role}`)}
              {n.agent && <span className="text-muted-foreground font-normal"> · {viaName(n.agent)}</span>}
            </span>
            <span className="text-muted-foreground block truncate text-xs">
              {n.tool === "run" ? (
                <span className="font-mono">{n.doing}</span>
              ) : n.tool ? (
                `${t(`bd.act.${["read", "search", "write"].includes(n.tool) ? n.tool : "other"}`)} ${n.doing}`
              ) : (
                t("bd.thinking")
              )}
            </span>
          </span>
          <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
            {seconds(Math.max(0, (clock - Date.parse(n.since)) / 1000))}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Ask({
  label,
  placeholder,
  busy,
  onSend,
  onClose,
}: {
  label: string;
  placeholder: string;
  busy: boolean;
  onSend: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <div className="space-y-3">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: the user has just asked to write
        autoFocus
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cn(field, "py-2.5")}
      />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => onSend(text.trim())}>
          {label}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t("bd.cancel")}
        </Button>
      </div>
    </div>
  );
}

/* the unit is ready and waits for the user to read it */
function Decision({ intent, r, onChanged }: { intent: IntentView; r: UnitRecord; onChanged: Changed }) {
  const [asking, setAsking] = useState(false);
  const { busy, run } = useWrite(onChanged);
  const decide = (more: object) => run(() => post(intent, { action: "decide", unit: r.key, head: r.head, ...more }));
  return (
    <div className="border-warning/50 space-y-4 rounded-xl border p-4">
      <div className="text-sm">
        <p className="font-medium">{t("bd.read")}</p>
        <p className="text-muted-foreground mt-0.5">
          {r.risk ? t("bd.readRisk", { risk: r.risk }) : t(r.untested ? "bd.readUntested" : "bd.readHint")}
        </p>
      </div>
      <Diff url={`${base(intent)}/construction/diff?unit=${r.key}`} of={r.head} />
      {asking ? (
        <Ask
          label={t("bd.send")}
          placeholder={t("bd.changesPh")}
          busy={busy}
          onSend={(comment) => decide({ verdict: "changes", comment })}
          onClose={() => setAsking(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => decide({ verdict: "approved" })}>
            <Check />
            {t("bd.approve")}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
            <MessageSquare />
            {t("bd.changes")}
          </Button>
        </div>
      )}
    </div>
  );
}

function Blocked({ intent, r, onChanged }: { intent: IntentView; r: UnitRecord; onChanged: Changed }) {
  const [asking, setAsking] = useState(false);
  const { busy, run } = useWrite(onChanged);
  if (!r.block) return null;
  const { why, detail } = r.block;
  const output = why === "baseline" || why === "prepare" || why === "agent";
  const known = detail === "not-signed-in" || /\/login|not logged in/i.test(detail);
  return (
    <div className="border-destructive/40 space-y-3 rounded-xl border p-4 text-sm">
      <div>
        <p className="font-medium">{t(`bd.why.${why}`)}</p>
        <p className="text-muted-foreground mt-0.5 leading-relaxed">{t(`bd.whyHint.${why}`)}</p>
      </div>
      {why !== "attempts" &&
        detail &&
        (known ? (
          <p>{t("rv.why.not-signed-in", { agent: "Claude Code" })}</p>
        ) : output ? (
          <Output text={detail} />
        ) : (
          <p className="leading-relaxed whitespace-pre-wrap">{detail}</p>
        ))}
      {asking ? (
        <Ask
          label={t("bd.sendGo")}
          placeholder={t("bd.tellPh")}
          busy={busy}
          onSend={(text) => run(() => post(intent, { action: "start", text }))}
          onClose={() => setAsking(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => run(() => post(intent, { action: "start" }))}>
            <RotateCcw />
            {t("bd.again")}
          </Button>
          {!output && why !== "conflict" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
              <MessageSquare />
              {t("bd.tell")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const Output = ({ text }: { text: string }) => (
  <pre className="bg-muted/60 max-h-64 overflow-auto rounded-lg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
    {text}
  </pre>
);

const Title = ({ children }: { children: ReactNode }) => (
  <h3 className="text-muted-foreground mb-2 text-xs font-medium">{children}</h3>
);

function Checks({ r, commands }: { r: UnitRecord; commands: Commands }) {
  return (
    <div>
      <Title>{t("bd.checks")}</Title>
      <ul className="space-y-1.5 text-sm">
        {r.checks.map((c) => (
          <li key={c.name}>
            <span className="flex items-center gap-2">
              {c.ok ? (
                <Check className="text-success size-4 shrink-0" />
              ) : (
                <X className="text-destructive size-4 shrink-0" />
              )}
              {c.name === "locked" ? (
                <span className="min-w-0">{t(c.ok ? "bd.locked" : "bd.unlocked")}</span>
              ) : (
                <span className="min-w-0 truncate font-mono text-xs">{c.name === "test" ? commands.test : c.name}</span>
              )}
              {c.seconds >= 1 && <span className="text-muted-foreground ml-auto text-xs">{seconds(c.seconds)}</span>}
            </span>
            {!c.ok && c.output && (
              <details open={r.state === "blocked"} className="mt-1.5 ml-6">
                <summary className="text-muted-foreground cursor-pointer text-xs">{t("bd.output")}</summary>
                <div className="mt-2">
                  <Output text={c.output} />
                </div>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Findings({ r }: { r: UnitRecord }) {
  return (
    <div>
      <Title>{t("bd.findings")}</Title>
      <ul className="space-y-3 text-sm">
        {r.findings.map((f) => (
          <li key={`${f.lens} ${f.problem}`}>
            <p className="text-muted-foreground text-xs">
              {f.serious && <span className="text-warning font-medium">{t("rv.serious")} · </span>}
              {t(`bd.lens.${f.lens}`)}
            </p>
            <p className="leading-relaxed">{f.problem}</p>
            <p className="text-muted-foreground font-mono text-xs [overflow-wrap:anywhere]">{f.evidence}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* the rest, for who wants it: the change, and what each agent did */
function More({ intent, r, running }: { intent: IntentView; r: UnitRecord; running: boolean }) {
  const [open, setOpen] = useState<"diff" | "acts" | null>(null);
  const toggle = (what: "diff" | "acts") => setOpen(open === what ? null : what);
  return (
    <div className="space-y-3">
      <div className="-ml-2.5 flex flex-wrap gap-1">
        {r.head && r.state !== "waiting" && (
          <Button size="sm" variant="ghost" aria-expanded={open === "diff"} onClick={() => toggle("diff")}>
            <FileDiff />
            {t(open === "diff" ? "bd.hideDiff" : "bd.diff")}
          </Button>
        )}
        <Button size="sm" variant="ghost" aria-expanded={open === "acts"} onClick={() => toggle("acts")}>
          <Bot />
          {t(open === "acts" ? "bd.hideActs" : "bd.acts")}
        </Button>
      </div>
      {open === "diff" && <Diff url={`${base(intent)}/construction/diff?unit=${r.key}`} of={r.head} />}
      {open === "acts" && <Acts intent={intent} r={r} running={running} />}
    </div>
  );
}

function Acts({ intent, r, running }: { intent: IntentView; r: UnitRecord; running: boolean }) {
  const [items, setItems] = useState<BuildItem[] | null>(null);
  const url = `${base(intent)}/construction/acts?unit=${r.key}`;
  useEffect(() => {
    const load = () =>
      api(url).then(
        (x) => setItems(x as BuildItem[]),
        () => setItems([]),
      );
    void load();
    if (!running) return;
    const id = setInterval(load, FAST_MS * 2);
    return () => clearInterval(id);
  }, [url, running]);
  /* what each one did in a row is one block */
  const blocks: { role: BuildItem["role"]; items: BuildItem[] }[] = [];
  for (const x of items ?? []) {
    const last = blocks.at(-1);
    if (last?.role === x.role) last.items.push(x);
    else blocks.push({ role: x.role, items: [x] });
  }
  return (
    <div className="space-y-4">
      {r.runs.length > 0 && (
        <ul className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          {r.runs.map((x) => (
            <li key={`${x.at} ${x.role}`} className="flex items-center gap-2">
              {x.ok ? <Check className="text-success size-3.5" /> : <X className="text-muted-foreground size-3.5" />}
              <span className="min-w-0 truncate">{t(`bd.role.${x.role}`)}</span>
              <span className="text-muted-foreground ml-auto shrink-0">
                {x.attempt > 1 && `${t("bd.attempt", { n: x.attempt, of: ATTEMPTS })} · `}
                {seconds(x.seconds)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {items?.length === 0 && <p className="text-muted-foreground text-sm">{t("bd.noActs")}</p>}
      <ol className="max-h-112 space-y-4 overflow-y-auto border-t pt-4 text-sm">
        {blocks.map((b) => (
          <li key={`${b.items[0]!.at} ${b.role}`}>
            <p className="text-muted-foreground mb-1 text-xs font-medium">{t(`bd.role.${b.role}`)}</p>
            <ul className="space-y-1">
              {b.items.map((x, i) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows, and equal acts repeat
                  key={`${x.at} ${i}`}
                  className={cn("[overflow-wrap:anywhere]", x.kind !== "text" && "text-muted-foreground text-xs")}
                >
                  {x.kind === "text" ? (
                    <span className="leading-relaxed whitespace-pre-wrap">{x.text}</span>
                  ) : x.kind === "note" ? (
                    t(`bd.note.${x.text}`)
                  ) : x.tool === "run" ? (
                    <span className="font-mono">$ {x.text}</span>
                  ) : (
                    `${t(`bd.act.${["read", "search", "write"].includes(x.tool ?? "") ? x.tool : "other"}`)} ${x.text}`
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ---------- a change, file by file ---------- */

type DiffFile = { name: string; lines: string[]; added: number; removed: number };
function filesOf(text: string): DiffFile[] {
  return text
    .split(/^(?=diff --git )/m)
    .filter((x) => x.startsWith("diff --git "))
    .map((part) => {
      const all = part.split("\n");
      const at = all.findIndex((l) => l.startsWith("@@"));
      const path = (mark: string) => all.find((l) => l.startsWith(`${mark} `) && !l.endsWith("/dev/null"))?.slice(6);
      const lines = at < 0 ? [] : all.slice(at).filter((l, i, a) => l || i < a.length - 1);
      return {
        name: path("+++") ?? path("---") ?? / b\/(.+)$/.exec(all[0]!)?.[1] ?? "",
        lines,
        added: lines.filter((l) => l.startsWith("+")).length,
        removed: lines.filter((l) => l.startsWith("-")).length,
      };
    });
}

export function Diff({ url, of }: { url: string; of: unknown }) {
  const [data, setData] = useState<{ text: string; cut: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `of` says that the change is another one
  useEffect(() => {
    api(url).then(
      (d) => setData(d as { text: string; cut: boolean }),
      (e) => setFailed((e as Error).message),
    );
  }, [url, of]);
  if (failed) return <p className="text-muted-foreground text-sm">{failed}</p>;
  if (!data) return <Loader2 className="text-muted-foreground size-4 animate-spin" />;
  const files = filesOf(data.text);
  if (!files.length) return <p className="text-muted-foreground text-sm">{t("bd.noDiff")}</p>;
  return (
    <div className="divide-y overflow-hidden rounded-lg border text-xs">
      {files.map((f) => (
        <details key={f.name} open={files.length <= 4}>
          <summary className="bg-muted/40 hover:bg-muted flex cursor-pointer items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-mono">{f.name}</span>
            <span className="text-success tabular-nums">+{f.added}</span>
            <span className="text-destructive tabular-nums">-{f.removed}</span>
          </summary>
          <div className="max-h-112 overflow-auto">
            <pre className="w-max min-w-full py-1 font-mono leading-relaxed">
              {f.lines.map((l, i) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a text, in order
                  key={i}
                  className={cn(
                    "block px-3",
                    l.startsWith("+") && "bg-success/10",
                    l.startsWith("-") && "bg-destructive/10",
                    l.startsWith("@@") && "text-muted-foreground bg-muted/40",
                  )}
                >
                  {l || " "}
                </span>
              ))}
            </pre>
          </div>
        </details>
      ))}
      {data.cut && <p className="text-muted-foreground px-3 py-2">{t("bd.cut")}</p>}
    </div>
  );
}
