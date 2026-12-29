"use client";
import {
  Check,
  ChevronRight,
  FileDiff,
  Flag,
  FolderGit2,
  GitBranch,
  GitMerge,
  Hammer,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { call } from "@/lib/engine";
import { cn } from "@/lib/utils";
import type { FlowStep, FlowTrail } from "@/model/flow-state";
/* The construction of an intent: what the user confirms before it starts, each work unit with what it went through and
   who is on it now, and the decisions that are theirs. */
import { t } from "@/model/i18n";
import {
  ATTEMPTS,
  BUILD_MODES,
  BUILD_STEPS,
  type BuildMode,
  type BuildStep,
  type BuildView,
  CLOSE_STEPS,
  CLOSING,
  type ClosingRecord,
  type Commands,
  type Criterion,
  type IntentView,
  isShort,
  type PlanRepo,
  type PlanUnit,
  type Profile,
  type State,
  type UnitCheck,
  type UnitFinding,
  type UnitRecord,
  which,
} from "@/model/intents";
import { Ask, Output } from "./intent-build-parts";
import { ClosingCard } from "./intent-close";
import { type Flow, MadeRepos, MiniTrail, Replay, ReplayButton, seconds, Took, useFlow } from "./intent-flow";
import { HostSelect, WhereField, withHost } from "./intent-plan";
import { type Changed, field, useWrite } from "./intent-split";
import { Steps } from "./intent-steps";
import { ago, Card, PANEL, STATE_CLS, STATE_ICON } from "./intents";
import { stageName } from "./stage-name";
import { MissingTool, useMissing } from "./tools";

const LABEL = "mb-1.5 block text-sm font-medium";
const FAST_MS = 1_500;

/* follows it closely while agents work; the rest of the time, with every change of the intent */
function useBuild(intent: IntentView, tick: unknown) {
  const [view, setView] = useState<BuildView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { project, ref } = intent;
  const load = useCallback(
    () =>
      call("construction.get", which({ project, ref })).then(
        (v) => {
          setView(v);
          setFailed(null);
        },
        (e) => setFailed((e as Error).message),
      ),
    [project, ref],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` and the state say that something changed
  useEffect(() => void load(), [load, tick, intent.last.at, intent.stage.state]);
  /* what it needs may have been installed meanwhile (tools.tsx) */
  useEffect(() => {
    const again = () => void load();
    window.addEventListener("forge:config", again);
    return () => window.removeEventListener("forge:config", again);
  }, [load]);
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
  criteria,
  tick,
  locale,
  onChanged,
}: {
  intent: IntentView;
  criteria: Criterion[];
  tick: unknown;
  locale: string;
  onChanged: Changed;
}) {
  const { view, failed, load } = useBuild(intent, tick);
  const flow = useFlow(intent, !!view?.running, tick);
  const changed = async () => {
    await Promise.all([load(), onChanged()]);
  };
  if (failed) return <p className="text-muted-foreground text-sm">{failed}</p>;
  if (!view) return null;
  if (!intent.construction) return <Start intent={intent} view={view} onChanged={changed} />;
  const items = itemsOf(intent, view, flow, locale);
  const active = activeOf(items, flow);
  return (
    <div className="space-y-4">
      <Status intent={intent} view={view} flow={flow} active={active} onChanged={changed} />
      <Replay flow={flow} locale={locale} running={view.running} />
      <Parts
        intent={intent}
        view={view}
        flow={flow}
        items={items}
        active={active}
        criteria={criteria}
        locale={locale}
        onChanged={changed}
      />
    </div>
  );
}

/* ---------- before it starts ---------- */

const TOOL_PROBLEMS = ["no-git", "no-builder"];
function Problem({ problem }: { problem: NonNullable<BuildView["problem"]> }) {
  const key = `bd.problem.${problem.code}`;
  const known = t(key);
  const tool = useMissing(problem.code === "no-git" ? "git" : "claude-code");
  if (tool && TOOL_PROBLEMS.includes(problem.code)) return <MissingTool tool={tool} text={known} />;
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

const commandText = (view: BuildView) =>
  Object.fromEntries(
    view.repos.filter((r) => view.commandsFor.includes(r.name)).map((r) => [r.name, textOf(r.commands)]),
  );
type Texts = Record<string, ReturnType<typeof textOf>>;
const commandsFrom = (all: Texts, names: string[]) =>
  Object.fromEntries(names.flatMap((n) => (all[n] ? [[n, asCommands(all[n])]] : [])));

/* the commands of each repo the user has to confirm; the name only when there is more than one */
function CommandsOf({ view, value, onChange }: { view: BuildView; value: Texts; onChange: (v: Texts) => void }) {
  return (
    <>
      {view.commandsFor.map((name) => {
        const own = view.repos.find((r) => r.name === name)!;
        return (
          <div key={name} className="space-y-3">
            {view.repos.length > 1 && (
              <h3 className="text-sm font-semibold">
                {t("bd.commands")} · {name}
              </h3>
            )}
            <CommandFields
              value={value[name] ?? textOf(own.commands)}
              onChange={(v) => onChange({ ...value, [name]: v })}
            />
          </div>
        );
      })}
    </>
  );
}

/* where it is built: what is there, and what Forge makes first */
function Repos({
  view,
  repos,
  wrong,
  looking,
  onChange,
}: {
  view: BuildView;
  repos: PlanRepo[];
  wrong: string;
  looking: boolean;
  onChange: (r: PlanRepo[]) => void;
}) {
  const making = view.repos.filter((r) => r.folder !== null).length;
  const put = (at: number, r: PlanRepo) => onChange(repos.map((x, i) => (i === at ? r : x)));
  return (
    <div>
      <h3 className={cn(LABEL, making > 0 && "mb-0.5")}>{t(making ? "pl.where" : "pl.repos")}</h3>
      {making > 0 && <p className="text-muted-foreground mb-2.5 text-xs leading-relaxed">{t("bd.whereHint")}</p>}
      <ul className="bg-background divide-y rounded-xl border text-sm">
        {view.repos.map((r) => {
          const at = repos.findIndex((x) => x.name === r.name);
          const makes = r.state !== "ready" && r.state !== "link" && r.state !== "missing";
          return (
            <li key={r.name} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <FolderGit2 className="text-muted-foreground size-4 shrink-0" />
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block font-medium">{r.name}</span>
                  {at < 0 && (
                    <span className="text-muted-foreground block truncate font-mono text-xs" title={r.path}>
                      {r.path}
                    </span>
                  )}
                </span>
                {makes && at >= 0 && (
                  <HostSelect value={repos[at]!.host} onChange={(h) => put(at, withHost(repos[at]!, h))} />
                )}
              </div>
              {at >= 0 && (
                <WhereField
                  name={r.name}
                  value={wrong || looking ? repos[at]!.folder : r.path}
                  onChange={(v) => put(at, { ...repos[at]!, folder: v })}
                />
              )}
              <p
                className={cn(
                  "text-xs leading-relaxed",
                  r.state === "inside" || r.state === "nowhere" || r.state === "cannot"
                    ? "text-warning"
                    : "text-muted-foreground",
                )}
              >
                {looking ? t("bd.repo.looking") : !wrong && t(`bd.repo.${r.state}`)}
              </p>
              {r.state === "files" && (
                <div className="text-xs">
                  <FileNames label={t("bd.repo.goesIn")} files={r.files} />
                  {r.out.length > 0 && <FileNames label={t("bd.repo.staysOut")} files={r.out} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {wrong && <p className="text-destructive mt-2 text-xs [overflow-wrap:anywhere]">{wrong}</p>}
    </div>
  );
}
const NAMES = 12;
function FileNames({ label, files }: { label: string; files: string[] }) {
  return (
    <p className="text-muted-foreground leading-relaxed">
      {label}{" "}
      <span className="text-foreground font-mono [overflow-wrap:anywhere]">{files.slice(0, NAMES).join(", ")}</span>
      {files.length > NAMES && ` ${t("bd.repo.more", { n: files.length - NAMES })}`}
    </p>
  );
}

const PLACE = ["no-folder", "inside", "cannot"];
const LOOK_MS = 400;

function Start({ intent, view: first, onChanged }: { intent: IntentView; view: BuildView; onChanged: Changed }) {
  const short = isShort(intent.profile);
  /* how it would be with the folders the user is choosing */
  const [looked, setLooked] = useState<BuildView | null>(null);
  const [wrong, setWrong] = useState("");
  const [looking, setLooking] = useState(false);
  const asked = useRef(0);
  const view = looked ?? first;
  const [mode, setMode] = useState<BuildMode>("auto");
  const [commands, setCommands] = useState<Texts>(() => commandText(view));
  const [repos, setRepos] = useState<PlanRepo[]>(() =>
    view.repos.flatMap((r) =>
      r.folder ? [{ name: r.name, folder: r.folder, ...(r.host ? { host: r.host } : {}) }] : [],
    ),
  );
  const [seen, setSeen] = useState(false);
  const { busy, run } = useWrite(onChanged);
  useEffect(() => () => void ++asked.current, []);
  const choose = (next: PlanRepo[]) => {
    setRepos(next);
    setSeen(false);
    const mine = ++asked.current;
    const empty = next.some((r) => !r.folder);
    setWrong(empty ? t("bd.repo.nowhere") : "");
    setLooking(!empty);
    if (empty) return;
    setTimeout(async () => {
      if (asked.current !== mine) return;
      try {
        const now = await call("construction.look", { ...which(intent), repos: next });
        if (asked.current !== mine) return;
        setLooked(now);
      } catch {
        if (asked.current === mine) setWrong(t("bd.repo.cannot"));
      }
      if (asked.current === mine) setLooking(false);
    }, LOOK_MS);
  };
  const makes = view.repos.filter((r) => r.state === "new" || r.state === "files").length;
  /* what is asked, and answered, where the repos are */
  const place = PLACE.includes(view.problem?.code ?? "");
  const files = view.repos.some((r) => r.state === "files");
  const fresh = view.repos.some((r) => r.empty && !r.confirmed);
  const go = () =>
    run(() =>
      call("construction.start", {
        ...which(intent),
        mode,
        ...(view.commandsFor.length
          ? { commands: commandsFrom({ ...commandText(view), ...commands }, view.commandsFor) }
          : {}),
        ...(repos.length ? { repos } : {}),
        ...(files ? { files: seen } : {}),
      }),
    );
  return (
    <Card>
      <div id="start" className="scroll-mt-6">
        <h2 className="text-base font-semibold">{t(short ? `bd.start.${intent.profile}` : "bd.start")}</h2>
        <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
          {short
            ? `${t(`bd.startHint.${intent.profile}`)} ${t(view.review ? "bd.goesReview" : "bd.goesOn")}`
            : t(view.review ? "bd.startHint" : "bd.startHintNoReview")}
        </p>
      </div>
      {view.problem && !place && <Problem problem={view.problem} />}
      {view.repos.length > 0 && <Repos view={view} repos={repos} wrong={wrong} looking={looking} onChange={choose} />}
      {(!view.problem || place) && (
        <>
          {fresh && <p className="text-muted-foreground -mt-2 text-xs leading-relaxed">{t("bd.repo.commandsLater")}</p>}
          <CommandsOf view={view} value={commands} onChange={setCommands} />
          {/* with a single work unit there is nothing to stop between: the closing shows it all */}
          {!short && <Modes value={mode} onChange={setMode} />}
          {files && (
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={seen}
                onChange={(e) => setSeen(e.target.checked)}
                className="accent-primary mt-0.5 size-4 shrink-0"
              />
              {t("bd.repo.filesOk")}
            </label>
          )}
          <p className="text-muted-foreground flex items-start gap-2 text-xs leading-relaxed">
            <GitBranch className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {t("bd.branchHint")} <span className="font-mono [overflow-wrap:anywhere]">{view.branch}</span>
            </span>
          </p>
          <Button disabled={busy || looking || !!wrong || !!view.problem || (files && !seen)} onClick={go}>
            {busy ? <Loader2 className="animate-spin" /> : <Hammer />}
            {t(
              makes === 0
                ? short
                  ? `bd.start.${intent.profile}`
                  : "bd.startButton"
                : makes === 1
                  ? "bd.startMakes"
                  : "bd.startMakesMany",
            )}
          </Button>
        </>
      )}
    </Card>
  );
}

/* ---------- where it stands ---------- */

function Status({
  intent,
  view,
  flow,
  active: now,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  flow: Flow;
  active: Item;
  onChanged: Changed;
}) {
  const { busy, run } = useWrite(onChanged);
  const [diff, setDiff] = useState(false);
  const [editing, setEditing] = useState(false);
  const { mode, done, total } = intent.construction!;
  const { stage } = intent;
  const over = stage.id === "closing" && stage.state === "done";
  const waits =
    stage.state === "waiting" ||
    !!view.closing.record?.block ||
    view.units.some((u) => u.record?.state === "waiting" || u.record?.state === "blocked");
  const title = over
    ? "bd.over"
    : view.stopping
      ? "bd.stopping"
      : view.running
        ? stage.id === "closing"
          ? "cl.running"
          : "bd.running"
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
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ReplayButton flow={flow} />
          {done > 0 && (
            <Button size="sm" variant="ghost" aria-expanded={diff} onClick={() => setDiff(!diff)}>
              <FileDiff />
              {t(diff ? "bd.hideDiff" : "bd.allDiff")}
            </Button>
          )}
          {!over && active && !isShort(intent.profile) && (
            <Select
              value={mode}
              ariaLabel={t("bd.mode")}
              menuWidth={300}
              onChange={(m) => run(() => call("construction.mode", { ...which(intent), mode: m as BuildMode }))}
              options={BUILD_MODES.map((m) => ({ value: m, label: t(`bd.mode.${m}`) }))}
              triggerClassName="h-8"
            />
          )}
          {view.running ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || view.stopping}
              onClick={() => run(() => call("construction.stop", { ...which(intent) }))}
            >
              <Square />
              {t("bd.stop")}
            </Button>
          ) : (
            !over &&
            active &&
            !waits && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => run(() => call("construction.start", { ...which(intent) }))}
              >
                <Play />
                {t("bd.goOn")}
              </Button>
            )
          )}
        </div>
      </div>
      {!over && <Where item={now} total={total} done={done} />}
      <div role="presentation" className="bg-muted h-1.5 overflow-hidden rounded-full">
        <div className="bg-success h-full rounded-full" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      {stage.state === "blocked" && !waits && stage.reason && (
        <p className="border-destructive/40 bg-destructive/5 rounded-lg border px-3 py-2 text-sm">{stage.reason}</p>
      )}
      {view.problem && !over && <Problem problem={view.problem} />}
      {over && view.closing.record && <Closed c={view.closing.record} />}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        <Took flow={flow} intent={intent} />
        <MadeRepos flow={flow} />
        {!over && stage.waitingFor !== "merge" && (
          <p title={t("bd.branchHint")} className="text-muted-foreground flex items-start gap-2 text-xs">
            <GitBranch className="mt-0.5 size-3.5 shrink-0" />
            <span className="font-mono [overflow-wrap:anywhere]">
              <span className="sr-only">{t("bd.branchHint")} </span>
              {view.branch}
            </span>
          </p>
        )}
      </div>
      {!over && !view.running && active && (
        <EditCommands intent={intent} view={view} open={editing} onOpen={setEditing} onChanged={onChanged} />
      )}
      {diff && <Diff intent={intent} of={done} />}
    </section>
  );
}

/* where it is, from the outside in: the unit, the step of it and who is at work */
function Where({ item, total, done }: { item: Item; total: number; done: number }) {
  const live = LIVE.includes(item.state);
  const who = Object.values(item.trail?.actors ?? {}).filter((a) => a.active);
  const path = live
    ? [
        item.title,
        item.trail?.step ? t(`bd.step.${item.trail.step}`) : null,
        who.length ? who.map((a) => t(`bd.role.${a.role}`)).join(", ") : null,
      ].filter(Boolean)
    : [];
  return (
    <p className="text-muted-foreground -mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
      {path.map((x, i) => (
        <span key={x} className={cn("inline-flex items-center gap-1.5", i === path.length - 1 && "text-foreground")}>
          {i > 0 && <ChevronRight aria-hidden className="text-muted-foreground size-3.5" />}
          {x}
        </span>
      ))}
      {total > 1 && (
        <span>
          {path.length > 0 && "· "}
          {t("bd.progress", { n: done, total })}
        </span>
      )}
    </p>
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
  const [commands, setCommands] = useState<Texts>({});
  const { busy, run } = useWrite(onChanged);
  const set = view.repos.filter((r) => r.confirmed).map((r) => r.name);
  if (intent.stage.state === "waiting" || (!set.length && !view.commandsFor.length)) return null;
  /* those of this machine: another one may not have them yet */
  const missing = view.commandsFor.length > 0;
  if (!open && !missing)
    return (
      <Button size="sm" variant="ghost" className="text-muted-foreground -ml-2.5" onClick={() => onOpen(true)}>
        <Terminal />
        {t("bd.commands.edit")}
      </Button>
    );
  const shown = missing ? view : { ...view, commandsFor: set };
  return (
    <div className="space-y-4 border-t pt-4">
      <CommandsOf view={shown} value={commands} onChange={setCommands} />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            run(() =>
              call("construction.start", {
                ...which(intent),
                commands: commandsFrom({ ...commandText(shown), ...commands }, shown.commandsFor),
              }),
            ).then(() => onOpen(false))
          }
        >
          <Play />
          {t("bd.commands.save")}
        </Button>
        {!missing && (
          <Button size="sm" variant="ghost" onClick={() => onOpen(false)}>
            {t("bd.cancel")}
          </Button>
        )}
      </div>
    </div>
  );
}

/* the first unit of a repo left it with what checks it: from here on Forge runs that */
function Founded({
  intent,
  view,
  r,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  r: UnitRecord;
  onChanged: Changed;
}) {
  const [commands, setCommands] = useState<Texts>(() => commandText(view));
  const { busy, run } = useWrite(onChanged);
  return (
    <div className="border-warning/50 space-y-4 rounded-xl border p-4">
      <div className="text-sm">
        <p className="font-medium">{t("bd.founded")}</p>
        <p className="text-muted-foreground mt-0.5 leading-relaxed">{t("bd.foundedHint")}</p>
      </div>
      <CommandsOf view={view} value={commands} onChange={setCommands} />
      <Button
        size="sm"
        disabled={busy}
        onClick={() =>
          run(() =>
            call("construction.start", { ...which(intent), commands: commandsFrom(commands, view.commandsFor) }),
          )
        }
      >
        {busy ? <Loader2 className="animate-spin" /> : <Play />}
        {t("bd.foundedGo")}
      </Button>
      <Diff intent={intent} unit={r.key} of={r.head} />
    </div>
  );
}

/* ---------- a work unit ---------- */

/* the steps it has, and any other it went through: what does not apply to a unit is not there */
function stepsFor(
  unit: PlanUnit,
  r: UnitRecord | null,
  review: boolean,
  trail: FlowTrail | null,
  profile: Profile | null,
): BuildStep[] {
  /* a refactor is held by the tests there already are */
  const tests = profile !== "refactor" && unit.criteria.length > 0 && !r?.untested && !r?.founding;
  const has = (s: BuildStep) => trail?.seen.includes(s) || ((s !== "tests" || tests) && (s !== "review" || review));
  return BUILD_STEPS.filter(has);
}
/* what the log does not have: written before there was one, or on another machine */
function trailOf(flow: Flow, key: string, r: UnitRecord | ClosingRecord | null): FlowTrail | null {
  const had = flow.state.trails.get(key);
  if (had?.step || flow.at !== null) return had ?? null;
  if (!r) return null;
  const state = "state" in r ? r.state : "running";
  const none = { seen: [], backs: [], steps: {}, actors: {}, checks: [], findings: 0, started: 0, last: 0 };
  return { ...none, key, title: "", state, step: r.step, attempt: "attempt" in r ? r.attempt : 1 };
}

type UnitOf = BuildView["units"][number];
/* A work unit, or the closing, as the list and its own panel show it: now, or at the moment of the replay */
type Item = {
  key: string;
  title: string;
  layer: string; // what it is, for who reads the panel
  number: number | null;
  state: State;
  trail: FlowTrail | null;
  steps: FlowStep[];
  about: string;
  unit: UnitOf | null; // null for the closing
};
const EMPTY = { title: "", state: "pending" as State, step: null, seen: [], attempt: 1, backs: [], steps: {} };
const noTrail = (key: string): FlowTrail => ({
  ...EMPTY,
  key,
  actors: {},
  checks: [],
  findings: 0,
  started: 0,
  last: 0,
});

function itemsOf(intent: IntentView, view: BuildView, flow: Flow, locale: string): Item[] {
  const replaying = flow.at !== null;
  const planned = view.units.filter((u) => !u.fix).length;
  let n = 0;
  const units = view.units.map((u): Item => {
    const { unit, record: r } = u;
    const trail = trailOf(flow, unit.key, r);
    /* the file says running, and nothing runs: Forge ended in the middle */
    const kept = r ? (r.state === "running" && !view.running ? "pending" : r.state) : "pending";
    const state: State = replaying ? (trail?.state ?? "pending") : kept;
    const live = state !== "done" && state !== "pending";
    const attempt = replaying ? (trail?.attempt ?? 1) : (r?.attempt ?? 1);
    const after = unit.depends_on.map((k) => view.units.find((x) => x.unit.key === k)?.unit.title ?? k);
    if (!u.fix) n++;
    const about = [
      t(trail ? `bd.state.${state}` : "bd.notStarted"),
      trail?.step && live ? t(`bd.step.${trail.step}`) : null,
      live && attempt > 1 ? t("bd.attempt", { n: attempt, of: ATTEMPTS }) : null,
      !trail && after.length ? t("bd.after", { list: after.join(", ") }) : null,
      view.repos.length > 1 && unit.repos.length ? unit.repos.join(", ") : null,
      !replaying && r?.size && state === "done"
        ? t(r.size.files === 1 ? "bd.sizeOne" : "bd.size", { ...r.size })
        : null,
      !replaying && r?.ended ? ago(r.ended, locale) : null,
    ];
    return {
      key: unit.key,
      title: unit.title,
      layer: u.fix ? t("cl.fix") : planned > 1 ? t("bd.unitOf", { n, total: planned }) : t("bd.unit"),
      number: u.fix ? null : n,
      state,
      trail,
      steps: stepsFor(unit, r, view.review, trail, intent.profile),
      about: about.filter(Boolean).join(" · "),
      unit: u,
    };
  });
  const c = view.closing.record;
  const trail = trailOf(flow, CLOSING, c);
  const { stage } = intent;
  const state: State = replaying ? (trail?.state ?? "pending") : stage.id !== "closing" ? "pending" : stage.state;
  const live = state !== "done" && state !== "pending";
  return [
    ...units,
    {
      key: CLOSING,
      title: t("in.stage.closing"),
      layer: t("bd.lastPart"),
      number: null,
      state,
      trail,
      steps: CLOSE_STEPS.filter((s) => s !== "review" || view.review || trail?.seen.includes(s)),
      about: [
        t(trail ? `bd.state.${state}` : "bd.notStarted"),
        trail?.step && live ? t(`bd.step.${trail.step}`) : null,
        trail ? null : t("cl.after"),
      ]
        .filter(Boolean)
        .join(" · "),
      unit: null,
    },
  ];
}
/* where the work is: what the page shows until the user picks another one */
const LIVE: State[] = ["running", "waiting", "changes", "blocked"];
const activeOf = (items: Item[], flow: Flow) =>
  (flow.at !== null ? items.find((x) => x.key === flow.state.now) : undefined) ??
  items.find((x) => LIVE.includes(x.state)) ??
  items.find((x) => x.trail && x.state === "pending") ??
  (items.every((x) => x.state === "done") ? items.at(-1)! : (items.find((x) => x.state !== "done") ?? items[0]!));

/* The list on one side, and what is inside the chosen one on the other: a unit is part of the construction, and has a
   path of its own */
function Parts({
  intent,
  view,
  flow,
  items,
  active,
  criteria,
  locale,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  flow: Flow;
  items: Item[];
  active: Item;
  criteria: Criterion[];
  locale: string;
  onChanged: Changed;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const shown = items.find((x) => x.key === picked) ?? active;
  return (
    <div className="@container">
      <div className={cn(PANEL, "@3xl:grid @3xl:grid-cols-[18rem_minmax(0,1fr)]")}>
        <nav aria-label={t("bd.units")} className="border-b p-3 @3xl:border-r @3xl:border-b-0">
          <h3 className="text-muted-foreground px-2 pt-1 pb-3 text-xs font-medium">{t("bd.units")}</h3>
          <ol>
            {items.map((x, i) => {
              const Icon = x.key === CLOSING && x.state === "pending" ? Flag : STATE_ICON[x.state];
              const on = x.key === shown.key;
              return (
                <li key={x.key} className="relative">
                  {i < items.length - 1 && (
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-9 -bottom-2 left-[21px] w-0.5",
                        x.state === "done" ? "bg-success/50" : "bg-border",
                      )}
                    />
                  )}
                  <button
                    type="button"
                    aria-current={on ? "true" : undefined}
                    /* back on the one at work, it follows it again */
                    onClick={() => setPicked(x.key === active.key ? null : x.key)}
                    className={cn(
                      "focus-visible:ring-ring/40 relative flex w-full cursor-pointer gap-3 rounded-lg p-2 text-left transition-colors outline-none focus-visible:ring-2",
                      on ? "bg-muted" : "hover:bg-muted/50",
                    )}
                  >
                    <span className="bg-card relative h-fit rounded-full">
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-full border text-xs tabular-nums [&>svg]:size-3.5",
                          STATE_CLS[x.state],
                        )}
                      >
                        {x.state === "pending" && x.number ? (
                          x.number
                        ) : (
                          <Icon className={cn(x.state === "running" && "motion-safe:animate-spin")} />
                        )}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1 space-y-1">
                      <span
                        className={cn("block text-sm leading-snug", (on || x.state !== "pending") && "font-medium")}
                      >
                        {x.title}
                      </span>
                      <span
                        className={cn(
                          "block text-xs",
                          x.state === "waiting"
                            ? "text-warning"
                            : x.state === "blocked"
                              ? "text-destructive"
                              : x.state === "running"
                                ? "text-info"
                                : "text-muted-foreground",
                        )}
                      >
                        {x.about}
                      </span>
                      {x.trail && x.state !== "done" && <MiniTrail steps={x.steps} trail={x.trail} state={x.state} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
        <section aria-label={shown.title} className="min-w-0 p-5">
          <Part
            key={`${shown.key} ${flow.at !== null}`}
            item={shown}
            intent={intent}
            view={view}
            flow={flow}
            criteria={criteria}
            locale={locale}
            onChanged={onChanged}
          />
        </section>
      </div>
    </div>
  );
}

function Part({
  item,
  intent,
  view,
  flow,
  criteria,
  locale,
  onChanged,
}: {
  item: Item;
  intent: IntentView;
  view: BuildView;
  flow: Flow;
  criteria: Criterion[];
  locale: string;
  onChanged: Changed;
}) {
  const [diff, setDiff] = useState(false);
  const replaying = flow.at !== null;
  const r = replaying ? null : (item.unit?.record ?? null);
  const c = replaying || item.unit ? null : view.closing.record;
  const checks = r?.checks ?? c?.checks ?? [];
  const findings = r?.findings ?? (c?.block ? [] : c?.findings) ?? [];
  const blocked = item.state === "blocked" || !!c?.block;
  const here = c ? (
    <ClosingCard intent={intent} view={view} criteria={criteria} onChanged={onChanged} />
  ) : r && item.state === "waiting" ? (
    intent.stage.waitingFor === "commands" ? (
      <Founded intent={intent} view={view} r={r} onChanged={onChanged} />
    ) : (
      <Decision intent={intent} r={r} onChanged={onChanged} />
    )
  ) : r && item.state === "blocked" ? (
    <Blocked intent={intent} r={r} onChanged={onChanged} />
  ) : null;
  const head = r && r.head && item.state !== "waiting" ? r.head : null;
  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <p className="text-muted-foreground text-xs font-medium">{item.layer}</p>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <h3 className="min-w-0 flex-1 basis-60 text-base font-semibold text-balance">{item.title}</h3>
          {head && (
            <Button size="sm" variant="ghost" className="-my-1" aria-expanded={diff} onClick={() => setDiff(!diff)}>
              <FileDiff />
              {t(diff ? "bd.hideDiff" : "bd.diff")}
            </Button>
          )}
        </div>
        {item.unit && !item.unit.fix && (
          <p className="text-muted-foreground max-w-prose text-sm leading-relaxed">{item.unit.unit.description}</p>
        )}
        {!item.unit && <p className="text-muted-foreground max-w-prose text-sm leading-relaxed">{t("bd.closingIs")}</p>}
      </header>
      {diff && head && <Diff intent={intent} unit={item.key} of={head} />}
      <Steps
        trail={item.trail ?? noTrail(item.key)}
        steps={item.steps}
        state={item.state}
        flow={flow}
        locale={locale}
        here={here}
        inside={{
          ...(checks.length
            ? { checks: { body: <Checks checks={checks} open={blocked} view={view} />, instead: "check" } }
            : {}),
          ...(findings.length ? { review: { body: <Findings findings={findings} />, instead: "finding" } } : {}),
        }}
      />
      {item.trail?.step && flow.events && !flow.shown.some((e) => e.unit === item.key) && (
        <p className="text-muted-foreground text-xs">{t("bd.noActs")}</p>
      )}
    </div>
  );
}

/* it is done: where what was built is */
function Closed({ c }: { c: ClosingRecord }) {
  return (
    <ul className="space-y-1 text-sm">
      {c.merges.map((m) => (
        <li key={m.repo} className="flex flex-wrap items-center gap-x-2">
          <GitMerge className="text-success size-4 shrink-0" />
          <span>{t("cl.doneIn", { repo: m.name, branch: m.into })}</span>
          {m.url && (
            <a
              href={m.url}
              target="_blank"
              rel="noreferrer"
              className="text-primary text-xs underline-offset-2 hover:underline"
            >
              {t("cl.request")}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/* the unit is ready and waits for the user to read it */
function Decision({ intent, r, onChanged }: { intent: IntentView; r: UnitRecord; onChanged: Changed }) {
  const [asking, setAsking] = useState(false);
  const { busy, run } = useWrite(onChanged);
  const decide = (more: object) =>
    run(() => call("construction.decide", { ...which(intent), unit: r.key, head: r.head, ...more }));
  return (
    <div className="border-warning/50 space-y-4 rounded-xl border p-4">
      <div className="text-sm">
        <p className="font-medium">{t("bd.read")}</p>
        <p className="text-muted-foreground mt-0.5">
          {r.risk
            ? t("bd.readRisk", { risk: r.risk })
            : t(
                r.untested
                  ? "bd.readUntested"
                  : r.failing
                    ? "bd.readFailing"
                    : r.partly
                      ? "bd.readPartly"
                      : "bd.readHint",
              )}
        </p>
      </div>
      <Diff intent={intent} unit={r.key} of={r.head} />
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
        <p className="text-muted-foreground mt-0.5 leading-relaxed">
          {t(`bd.whyHint.${why}`, { stage: stageName(intent, "spec") })}
        </p>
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
          onSend={(text) => run(() => call("construction.start", { ...which(intent), text }))}
          onClose={() => setAsking(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => run(() => call("construction.start", { ...which(intent) }))}>
            <RotateCcw />
            {t("bd.again")}
          </Button>
          {!output && why !== "conflict" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
              <MessageSquare />
              {t("bd.tell")}
            </Button>
          )}
          {why === "nothing" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => run(() => call("construction.start", { ...which(intent), accept: true }))}
            >
              {t("bd.goOnSame")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const Title = ({ children }: { children: ReactNode }) => (
  <h3 className="text-muted-foreground mb-2 text-xs font-medium">{children}</h3>
);

function Checks({ checks, open, view }: { checks: UnitCheck[]; open: boolean; view: BuildView }) {
  const commandOf = (c: UnitCheck) =>
    (view.repos.find((r) => r.name === c.repo) ?? view.repos[0])?.commands.test || t("fl.tests");
  return (
    <div>
      <Title>{t("bd.checks")}</Title>
      <ul className="space-y-1.5 text-sm">
        {checks.map((c) => (
          <li key={`${c.repo} ${c.name}`}>
            <span className="flex items-center gap-2">
              {c.ok ? (
                <Check className="text-success size-4 shrink-0" />
              ) : (
                <X className="text-destructive size-4 shrink-0" />
              )}
              {c.name === "locked" ? (
                <span className="min-w-0">{t(c.ok ? "bd.locked" : "bd.unlocked")}</span>
              ) : (
                <span className="min-w-0 truncate font-mono text-xs">
                  {c.name === "test" ? commandOf(c) : c.name}
                  {c.repo && <span className="text-muted-foreground"> · {c.repo}</span>}
                </span>
              )}
              {c.seconds >= 1 && (
                <span className="text-muted-foreground ml-auto shrink-0 text-xs">{seconds(c.seconds)}</span>
              )}
            </span>
            {!c.ok && c.output && (
              <details open={open} className="mt-1.5 ml-6">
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

function Findings({ findings }: { findings: UnitFinding[] }) {
  return (
    <div>
      <Title>{t("bd.findings")}</Title>
      <ul className="space-y-3 text-sm">
        {findings.map((f) => (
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

export function Diff({ intent, unit, of }: { intent: IntentView; unit?: string; of: unknown }) {
  const { project, ref } = intent;
  const [data, setData] = useState<{ text: string; cut: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `of` says that the change is another one
  useEffect(() => {
    call("construction.diff", { ...which({ project, ref }), ...(unit ? { unit } : {}) }).then(setData, (e) =>
      setFailed((e as Error).message),
    );
  }, [project, ref, unit, of]);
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
