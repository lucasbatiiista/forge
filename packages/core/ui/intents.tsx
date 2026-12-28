"use client";
/* The software factory's intents on screen (src/flow/): a project's Intents tab, the intent's page, the area's list
   (/intents), the dialog that starts one and what a task shows of its own. Live with the Home's updates. */
import { t } from "@forge/shared";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Bot,
  Bug,
  Check,
  ChevronDown,
  CircleDashed,
  CircleDot,
  Compass,
  Copy,
  FolderCog,
  Hourglass,
  Lightbulb,
  ListChecks,
  Loader2,
  type LucideIcon,
  MessageSquareWarning,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Split as SplitIcon,
  Trash2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { issueLink } from "../src/flow/issue-link.ts";
import {
  type Criterion,
  type Fact,
  type IntentView,
  type IssueRepo,
  isClosed,
  isShort,
  isStalled,
  PROFILES,
  type Profile,
  type Round,
  reviewing,
  type StageId,
  type State,
  stageKey,
  TYPES,
  unmet,
  type WorkType,
  waitsBeforeSpec,
} from "../src/flow/types.ts";
import { type ActivityEvent, describe } from "./activity";
import { navTo, RootCrumbs, Sep } from "./crumbs";
import { AgentPanel, InTerminal, type Live, LiveAgent, Paused, useLiveAgent, Working } from "./intent-agent";
import { Construction } from "./intent-build";
import { docKey, IntentDocument, MissingText } from "./intent-document";
import { Answers, Facts, Questions } from "./intent-interview";
import { LevelQuestion, LevelValue, WaitsForOthers, WorkPlan } from "./intent-plan";
import { Deliveries, Family, IntentLink, KeepAsOne, Phases, Progress, Relations, SplitEditor } from "./intent-split";
import { ofStage, StageRecord, Stages, useStage } from "./intent-stage";
import { MadeBy, type Maker, MakerSelect, madeByIs, viaName } from "./made-by";
import { FolderForm } from "./project-settings";
import { type Project, ProjectImage, useProjects } from "./projects";
import { RichEditor } from "./rich-editor";
import { stageName } from "./stage-name";
import { applyFilter, NO_FILTER, NO_STATUS } from "./task-filter";
import {
  api,
  type Board,
  CATEGORY_DOT,
  colName,
  dueLabel,
  isDone,
  openTask,
  type Task,
  taskName,
  taskPath,
} from "./tasks";
import { openTerminal } from "./terminal";
import { MissingTool, useMissing } from "./tools";

export const intentPath = (project: string, ref: string) => `/projects/${project}/intents/${ref}`;

export const STATE_ICON: Record<State, LucideIcon> = {
  pending: CircleDashed,
  running: Loader2,
  waiting: Hourglass,
  changes: MessageSquareWarning,
  blocked: AlertTriangle,
  done: Check,
  skipped: Minus,
};
export const STATE_CLS: Record<State, string> = {
  pending: "border-border text-muted-foreground",
  running: "border-info/40 text-info bg-info/10",
  waiting: "border-warning/40 text-warning bg-warning/10",
  changes: "border-warning/40 text-warning bg-warning/10",
  blocked: "border-destructive/40 text-destructive bg-destructive/10",
  done: "border-success/40 text-success bg-success/10",
  skipped: "border-border text-muted-foreground",
};

export function ago(iso: string, locale: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (s < 60) return rtf.format(0, "second");
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < 86_400) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / 86_400), "day");
}

/* "ui", "cli" or an agent's own name, as the user knows it */
/* ---------- data ---------- */

/* an address read now and on every live update; undefined while loading, null when it answered an error */
export function useLive<T>(
  url: string | null,
  tick: unknown,
): { data: T | null | undefined; load: () => Promise<void> } {
  const [state, setState] = useState<{ url: string | null; data: T | null } | null>(null);
  const load = useCallback(async () => {
    if (!url) return;
    try {
      const data = (await api(url)) as T;
      setState({ url, data });
    } catch {
      setState({ url, data: null });
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load, tick]);
  /* another address: its predecessor's data is not shown for it */
  return { data: state?.url === url ? state.data : undefined, load };
}

/* ---------- pieces ---------- */

/* quiet: what asks for nothing is plain text, so that in a long list only what matters stands out */
export function StateBadge({ intent, quiet }: { intent: IntentView; quiet?: boolean }) {
  if (intent.invalid) return <Badge variant="destructive">{t("in.invalid")}</Badge>;
  if (intent.status === "canceled") return <Badge variant="secondary">{t("in.canceled")}</Badge>;
  const { id, available } = intent.stage;
  const inReview = reviewing(intent);
  const state = inReview ? "running" : intent.stage.state;
  if (intent.children)
    return (
      <Badge variant="outline" className="shrink-0">
        {t("sp.progress", intent.children)}
      </Badge>
    );
  const Icon = STATE_ICON[state];
  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap [&>svg]:size-3",
        STATE_CLS[state],
        quiet && (state === "pending" || !available) && "border-transparent px-0 font-normal",
      )}
    >
      <Icon />
      {stageName(intent)} ·{" "}
      {available ? t(inReview ? "in.state.reviewing" : `in.state.${state}`) : t("in.notAvailable")}
    </span>
  );
}

const profileText = (i: IntentView) =>
  i.stages.some((s) => s.id === "split")
    ? t(i.children ? "sp.divided" : "sp.dividing")
    : i.profile
      ? t(`in.profile.${i.profile}`)
      : t("in.noProfile");

const ORIGIN_ICON = { idea: Lightbulb, task: ListChecks, github: CircleDot, gitlab: CircleDot } as const;

function OriginText({ intent }: { intent: IntentView }) {
  const o = intent.origin;
  const Icon = intent.parent ? SplitIcon : ORIGIN_ICON[o.kind];
  return (
    <span className="inline-flex min-w-0 items-center gap-1 [&>svg]:size-3 [&>svg]:shrink-0">
      <Icon />
      <span className="truncate">
        {intent.parent ? t("sp.partOfN", { id: intent.parent.id }) : t(`in.origin.${o.kind}`)}
      </span>
    </span>
  );
}

/* a link that the app follows without a reload, and the browser opens elsewhere when asked to */
export function RowLink({
  intent,
  className,
  children,
}: {
  intent: IntentView;
  className?: string;
  children: ReactNode;
}) {
  const path = intentPath(intent.project, intent.ref);
  return (
    <a
      href={path}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navTo(path);
      }}
      className={cn(
        "group/row hover:bg-muted/50 focus-visible:ring-ring/40 flex min-w-0 cursor-pointer items-center outline-none transition-colors focus-visible:ring-3 focus-visible:ring-inset",
        className,
      )}
    >
      {children}
    </a>
  );
}

export function RowTitle({ intent, className }: { intent: IntentView; className?: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums">{intent.id}</span>
      <span
        title={intent.title}
        className={cn(
          "group-hover/row:text-primary truncate text-sm transition-colors",
          className,
          intent.status === "canceled" && "text-muted-foreground line-through",
        )}
      >
        {intent.title}
      </span>
      <MadeBy by={intent.madeBy} className="self-center" />
    </span>
  );
}

const CLOSED_KEY = "forge-intents-closed";
const readClosed = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/* one intent, or a divided one with its own inside it, which can be folded away */
function IntentCard({ intent, under, locale }: { intent: IntentView; under: IntentView[]; locale: string }) {
  const key = `${intent.project}/${intent.ref}`;
  const [open, setOpen] = useState(() => !readClosed().includes(key));
  const toggle = () => {
    const others = readClosed().filter((k) => k !== key);
    localStorage.setItem(CLOSED_KEY, JSON.stringify(open ? [...others, key] : others));
    setOpen(!open);
  };
  const gone = under.filter((c) => c.status !== "active");
  const waits = intent.status === "active" ? unmet(intent) : [];
  const parts = intent.status === "active" && intent.children ? under.filter((c) => c.status === "active") : [];
  return (
    <li className="bg-card overflow-hidden rounded-2xl border shadow-xs">
      <div className="flex items-stretch">
        <RowLink intent={intent} className="flex-1 flex-wrap gap-x-4 gap-y-2 px-4 py-3">
          <span className="min-w-0 flex-1 basis-60">
            <RowTitle intent={intent} className="font-semibold" />
            <span className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-2 text-xs">
              {intent.invalid ? (
                <span className="text-destructive truncate">{intent.invalid}</span>
              ) : (
                <>
                  <span className="shrink-0">{profileText(intent)}</span>
                  <span aria-hidden>·</span>
                  <OriginText intent={intent} />
                  <span aria-hidden>·</span>
                  <span className="shrink-0">{ago(intent.last.at, locale)}</span>
                  {waits.length > 0 && (
                    <>
                      <span aria-hidden>·</span>
                      <span className="text-foreground truncate">
                        {t("sp.after", {
                          list:
                            waits.length === 1
                              ? `${waits[0]!.id} ${waits[0]!.title}`
                              : waits.map((d) => d.id).join(", "),
                        })}
                      </span>
                    </>
                  )}
                </>
              )}
            </span>
          </span>
          {parts.length > 0 && !intent.invalid ? <Progress of={parts} /> : <StateBadge intent={intent} />}
        </RowLink>
        {intent.status === "canceled" && <DeleteCanceled intent={intent} />}
        {under.length > 0 && (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-label={t(open ? "in.fold" : "in.unfold", { id: intent.id })}
            title={t(open ? "in.fold" : "in.unfold", { id: intent.id })}
            className="text-muted-foreground hover:text-foreground hover:bg-muted/50 focus-visible:ring-ring/40 grid w-11 shrink-0 cursor-pointer place-items-center border-l outline-none transition-colors focus-visible:ring-3 focus-visible:ring-inset"
          >
            <ChevronDown className={cn("size-4 transition-transform", !open && "-rotate-90")} />
          </button>
        )}
      </div>
      {open && under.length > 0 && (
        <div className="border-t px-4 pt-4 pb-1">
          <Phases of={under.filter((c) => c.status === "active")} />
          {gone.length > 0 && (
            <ul className="pb-3 pl-10">
              {gone.map((c) => (
                <li key={c.ref} className="flex">
                  <RowLink intent={c} className="flex-1 gap-4 rounded-lg px-3 py-1.5">
                    <span className="min-w-0 flex-1">
                      <RowTitle intent={c} />
                    </span>
                    <StateBadge intent={c} quiet />
                  </RowLink>
                  <DeleteCanceled intent={c} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/* each intent with the ones it was divided into; the group goes where its most urgent one would */
export function grouped(list: IntentView[]): { intent: IntentView; under: IntentView[] }[] {
  const parentOf = (i: IntentView) => i.parent && list.find((p) => p.project === i.project && p.ref === i.parent?.ref);
  const seen = new Set<IntentView>();
  return list.flatMap((i) => {
    const top = parentOf(i) ?? i;
    if (seen.has(top)) return [];
    seen.add(top);
    const under = list
      .filter((c) => c.project === top.project && c.parent?.ref === top.ref)
      .sort((a, b) => a.phase - b.phase || (a.order ?? 1e9) - (b.order ?? 1e9));
    return [{ intent: top, under }];
  });
}

function IntentList({
  list,
  locale,
  projectOf,
  onNew,
}: {
  list: IntentView[];
  locale: string;
  projectOf?: (id: string) => Project | undefined;
  onNew: () => void;
}) {
  const [canceled, setCanceled] = useState(false);
  const gone = list.filter((i) => i.status === "canceled").length;
  const [maker, setMaker] = useState<Maker | null>(null);
  const shown = list.filter((i) => (canceled || i.status === "active") && madeByIs(maker, i.madeBy));
  const projects = [...new Set(shown.map((i) => i.project))];
  return (
    <div className="space-y-4">
      <div className="flex min-h-8 flex-wrap items-center gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">{t("in.lead")}</p>
        <div className="ml-auto flex items-center gap-2">
          {list.some((i) => i.madeBy) && <MakerSelect value={maker} onChange={setMaker} />}
          {gone > 0 && (
            <Button size="sm" variant="ghost" aria-pressed={canceled} onClick={() => setCanceled((v) => !v)}>
              <Ban />
              {t(canceled ? "in.hideCanceled" : "in.showCanceled", { n: gone })}
            </Button>
          )}
          <Button size="sm" onClick={onNew}>
            <Plus />
            {t("in.new")}
          </Button>
        </div>
      </div>
      {shown.length ? (
        <div className="space-y-8">
          {projects.map((id) => {
            const project = projectOf?.(id);
            const groups = grouped(shown.filter((i) => i.project === id));
            return (
              <section key={id} className="space-y-3">
                {project && (
                  <h2 className="flex min-w-0 items-center gap-2.5 text-sm font-semibold">
                    <ProjectImage p={project} className="size-6 shrink-0 rounded-md text-[10px]" />
                    <span className="truncate">{project.name}</span>
                  </h2>
                )}
                <ul className="space-y-2.5">
                  {groups.map(({ intent: i, under }) => (
                    <IntentCard key={`${i.project}/${i.ref}`} intent={i} under={under} locale={locale} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-14 text-center text-sm [&>svg]:size-6">
          <Zap />
          <p className="max-w-md">{t(maker && list.length ? "iw.noMatch" : "in.empty")}</p>
        </div>
      )}
    </div>
  );
}

/* ---------- a project's Intents tab ---------- */

export function IntentsView({ projectId, tick, locale }: { projectId: string; tick: unknown; locale: string }) {
  const { data } = useLive<IntentView[]>(`/api/projects/${projectId}/intents`, tick);
  const [creating, setCreating] = useState(false);
  return (
    <>
      {data && <IntentList list={data} locale={locale} onNew={() => setCreating(true)} />}
      <NewIntent open={creating} locale={locale} projectId={projectId} onClose={() => setCreating(false)} />
    </>
  );
}

/* ---------- every intent of the area (/intents) ---------- */

export function AreaIntentsPage({ tick, locale }: { tick: unknown; locale: string }) {
  const { data: projects } = useProjects(tick);
  const { data } = useLive<IntentView[]>("/api/home/intents", tick);
  const [creating, setCreating] = useState(false);
  const open = projects?.projects.filter((p) => p.status !== "archived") ?? [];
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight">{t("nav.intents")}</h1>
      {data && projects && (
        <IntentList
          list={data}
          locale={locale}
          projectOf={(id) => projects.all.find((p) => p.id === id)}
          onNew={() => setCreating(true)}
        />
      )}
      <NewIntent open={creating} locale={locale} projects={open} onClose={() => setCreating(false)} />
    </div>
  );
}

/* ---------- an intent's page ---------- */

export function IntentPage({
  projectId,
  projectName,
  intentRef,
  tick,
  locale,
  onProject,
  onIntents,
}: {
  projectId: string;
  projectName: string;
  intentRef: string;
  tick: unknown;
  locale: string;
  onProject: () => void;
  onIntents: () => void;
}) {
  const { data, load } = useLive<{
    intent: IntentView;
    history: ActivityEvent[];
    issue: string | null;
    rounds: Round[];
    criteria: Criterion[];
    facts: Fact[];
    children: IntentView[];
  }>(`/api/projects/${projectId}/intents/${intentRef}`, tick);
  const intent = data?.intent;
  const [shown, pick] = useStage(intent);
  useEffect(() => {
    if (intent) document.title = `${intent.id} ${intent.title} · ${projectName} · Forge`;
  }, [intent?.id, intent?.title, projectName]);
  if (data === undefined) return null;
  if (!intent)
    return (
      <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-2xl border border-dashed py-16 text-center text-sm">
        {t("in.notFound")}
        <Button size="sm" variant="outline" onClick={onIntents}>
          {t("in.backToList")}
        </Button>
      </div>
    );
  /* a divided intent has no line of stages: everything of it is on one page */
  const other = !intent.invalid && !intent.children && shown && shown.id !== intent.stage.id ? shown : null;
  /* the construction has a list and a panel of its own: what is beside the rest goes under it */
  const wide =
    !intent.invalid && !!intent.construction && ["construction", "closing"].includes((other ?? intent.stage).id);
  const own = intent.children ? data : ofStage(intent, intent.stage.id, data.rounds, data.facts);
  return (
    <LiveAgent key={`${intent.project}/${intent.ref}`} intent={intent}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <nav className="text-muted-foreground flex min-w-0 flex-1 basis-80 items-center gap-1.5 text-sm">
            <RootCrumbs />
            <button type="button" onClick={onProject} className="hover:text-foreground truncate">
              {projectName}
            </button>
            <Sep />
            <button type="button" onClick={onIntents} className="hover:text-foreground shrink-0">
              {t("in.tab")}
            </button>
            <Sep />
            {/* the divided one it is part of is one more step of the path */}
            {intent.parent && (
              <>
                <IntentLink
                  project={intent.project}
                  to={intent.parent.ref}
                  className="hover:text-foreground min-w-0 truncate"
                >
                  {intent.parent.title}
                </IntentLink>
                <Sep />
              </>
            )}
            <span className="text-foreground min-w-0 truncate">{intent.title}</span>
          </nav>
          {intent.parent && <Family intent={intent} tick={tick} />}
        </div>

        <header className="space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <h1 className="min-w-0 flex-1 basis-72 text-2xl leading-snug font-bold tracking-tight text-balance">
              <span className="text-muted-foreground mr-2 font-mono text-lg font-medium tabular-nums">{intent.id}</span>
              {intent.title}
            </h1>
            <div className="flex min-h-9 items-center gap-2">
              {(intent.invalid || intent.status === "canceled") && <StateBadge intent={intent} />}
              {!intent.invalid && <CancelOrReopen intent={intent} onChanged={load} />}
            </div>
          </div>
          {!intent.invalid && !intent.children && (
            <Stages intent={intent} shown={shown ?? intent.stage} onPick={pick} />
          )}
        </header>

        <div
          className={cn(
            "grid items-start gap-6",
            !wide && "lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_24rem]",
          )}
        >
          {other && (
            <div className="min-w-0 space-y-6">
              <StageRecord
                intent={intent}
                stage={other}
                rounds={data.rounds}
                facts={data.facts}
                criteria={data.criteria}
                tick={tick}
                locale={locale}
                onChanged={load}
                onCurrent={() => pick(intent.stage.id)}
              />
            </div>
          )}
          {/* stays while another stage is on screen: what is half written in it is not lost */}
          <div hidden={!!other} className="min-w-0 space-y-8">
            {intent.invalid ? (
              <div className="border-destructive/40 bg-destructive/5 text-destructive rounded-xl border px-4 py-3 text-sm">
                {t("in.invalidWhy", { reason: intent.invalid })}
              </div>
            ) : (
              <>
                <NextAction
                  key={intent.ref}
                  intent={intent}
                  rounds={data.rounds}
                  locale={locale}
                  onChanged={load}
                  onStage={pick}
                />
                {(["prd", "spec"] as const).map(
                  (kind) =>
                    intent.stage.id === kind &&
                    (kind === "prd" ? intent.requirements : ownSpec(intent)) && (
                      <IntentDocument
                        key={`${kind}-${intent.ref}`}
                        kind={kind}
                        title
                        intent={intent}
                        criteria={data.criteria}
                        tick={tick}
                        locale={locale}
                        onChanged={load}
                      />
                    ),
                )}
                {/* nobody was asked to approve it: it is read here, before starting the correction */}
                {intent.profile === "bugfix" &&
                  intent.stage.id === "construction" &&
                  !intent.construction &&
                  intent.spec && (
                    <IntentDocument
                      key={`diagnosis-${intent.ref}`}
                      kind="spec"
                      title
                      intent={intent}
                      criteria={data.criteria}
                      tick={tick}
                      locale={locale}
                      onChanged={load}
                    />
                  )}
                {built(intent) && (
                  <Construction intent={intent} criteria={data.criteria} tick={tick} locale={locale} onChanged={load} />
                )}
                {intent.stage.id === "plan" && intent.plan && (
                  <WorkPlan
                    key={`plan-${intent.ref}`}
                    title
                    intent={intent}
                    criteria={data.criteria}
                    locale={locale}
                    onChanged={load}
                  />
                )}
                {intent.children && <Deliveries intent={intent} all={data.children} locale={locale} />}
                <Answers intent={intent} rounds={own.rounds} onChanged={load} />
                <Facts facts={own.facts} />
              </>
            )}
            <Block title={t("in.history")}>
              <HistoryList events={data.history} locale={locale} />
            </Block>
          </div>
          {!intent.invalid && (
            <aside
              className={cn("min-w-0", wide ? "grid items-start gap-4 md:grid-cols-2" : "space-y-4 lg:sticky lg:top-6")}
            >
              {/* the construction has agents of its own, shown on each work unit */}
              {!built(intent) && <AgentPanel intent={intent} />}
              <OriginCard intent={intent} issue={data.issue} locale={locale} />
              <Details intent={intent} tick={tick} locale={locale} onChanged={load} />
            </aside>
          )}
        </div>
      </div>
    </LiveAgent>
  );
}

/* at the construction or the closing, which are one page */
const built = (i: IntentView) => (i.stage.id === "construction" || i.stage.id === "closing") && i.stage.available;

/* the surface of everything on an intent's page */
export const PANEL = "bg-card rounded-xl border shadow-xs";

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/* a property of the intent: its name, and its value beside it */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/* what the intent is, beside what is being done with it */
function Details({
  intent,
  tick,
  locale,
  onChanged,
}: {
  intent: IntentView;
  tick: unknown;
  locale: string;
  onChanged: () => Promise<void>;
}) {
  return (
    <section aria-label={t("in.details")} className={cn(PANEL, "p-5 text-sm")}>
      <h2 className="mb-4 font-semibold">{t("in.details")}</h2>
      <dl className="space-y-3">
        <Row label={t("in.row.type")}>
          {intent.profile || intent.stages.some((s) => s.id === "split") ? (
            profileText(intent)
          ) : (
            <span className="text-muted-foreground">{t("in.row.noType")}</span>
          )}
        </Row>
        {intent.type && (
          <Row label={t("in.row.label")}>
            <span className="font-mono text-xs">{intent.type}</span>
          </Row>
        )}
        <Relations key={`relations-${intent.ref}`} intent={intent} tick={tick} onChanged={onChanged} />
        {intent.participation && (
          <Row label={t("in.row.level")}>
            <LevelValue intent={intent} onChanged={onChanged} />
          </Row>
        )}
        {intent.requirements?.location && (
          <Row label={t("in.row.docs")}>
            {intent.requirements.location.name}
            <span className="text-muted-foreground block font-mono text-xs [overflow-wrap:anywhere]">
              {intent.requirements.location.branch}
            </span>
          </Row>
        )}
        {intent.madeBy && (
          <Row label={t("mb.title")}>
            <MadeBy by={intent.madeBy} named />
          </Row>
        )}
        <Row label={t("in.row.last")}>
          {ago(intent.last.at, locale)}
          <span className="text-muted-foreground block text-xs">
            {viaName(intent.last.via)} · {intent.last.machine}
          </span>
        </Row>
      </dl>
    </section>
  );
}

/* where it came from: the task (while it exists) or the idea as it was written. Beside every stage, for it belongs to
   the whole intent. */
function OriginCard({ intent, issue, locale }: { intent: IntentView; issue: string | null; locale: string }) {
  const o = intent.origin;
  const board = useLive<Board>(o.kind === "task" ? `/api/projects/${intent.project}/tasks` : null, intent.ref).data;
  const task = o.kind === "task" ? board?.tasks.find((x) => x.id === o.task) : undefined;
  return (
    <section aria-label={t("in.startedFrom")} className={cn(PANEL, "p-5 text-sm")}>
      <h2 className="mb-3 font-semibold">{t("in.startedFrom")}</h2>
      <div className="[overflow-wrap:anywhere]">
        {o.kind === "task" ? (
          <>
            {task ? (
              <a
                href={taskPath(intent.project, o.task)}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) return;
                  e.preventDefault();
                  openTask(intent.project, o.task);
                }}
                className="hover:text-primary font-medium underline-offset-2 hover:underline"
              >
                {taskName(task)}
              </a>
            ) : (
              <span className="font-medium">{o.title}</span>
            )}
            <p className="text-muted-foreground mt-0.5 text-xs">{t(board && !task ? "in.taskGone" : "in.fromTask")}</p>
          </>
        ) : o.kind === "idea" ? (
          o.text ? (
            <LongText key={o.text} text={o.text} />
          ) : (
            <p className="text-muted-foreground">{t("in.ideaEmpty")}</p>
          )
        ) : (
          <>
            <a
              href={o.url}
              target="_blank"
              rel="noreferrer"
              className="hover:text-primary font-medium underline-offset-2 hover:underline"
            >
              #{o.number} {o.title}
            </a>
            <p className="text-muted-foreground mt-0.5 text-xs">
              {t(`in.origin.${o.kind}`)} · {t("in.importedAt", { when: ago(o.imported, locale) })}
            </p>
            {issue && (
              <div className="mt-3 border-t pt-3">
                <LongText text={issue} imagesAsLinks />
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/* a text in the side column; a long one opens on demand */
function LongText({ text, imagesAsLinks }: { text: string; imagesAsLinks?: boolean }) {
  const long = text.length > 500 || text.split("\n").length > 12;
  const [open, setOpen] = useState(!long);
  return (
    <div>
      <div className={cn("relative", !open && "max-h-60 overflow-hidden")}>
        <RichEditor readOnly compact imagesAsLinks={imagesAsLinks} value={text} onChange={() => {}} />
        {!open && <div className="from-card absolute inset-x-0 bottom-0 h-16 bg-linear-to-t to-transparent" />}
      </div>
      {long && (
        <Button size="sm" variant="ghost" className="mt-2 -ml-2" onClick={() => setOpen(!open)}>
          {t(open ? "in.showLess" : "in.showAll")}
        </Button>
      )}
    </div>
  );
}

function HistoryList({ events, locale }: { events: ActivityEvent[]; locale: string }) {
  if (!events.length) return <p className="text-muted-foreground text-sm">{t("in.noHistory")}</p>;
  return (
    <ol className={cn(PANEL, "p-5")}>
      {events.map((e, i) => {
        const d = describe(e, { plain: true, own: true });
        return (
          <li key={`${e.at}${e.kind}`} className="relative flex items-start gap-3 pb-5 last:pb-0">
            {i < events.length - 1 && (
              <span aria-hidden className="bg-border absolute top-7 bottom-1 left-3 w-px -translate-x-1/2" />
            )}
            <span className="bg-card text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full border [&>svg]:size-3">
              {d.icon}
            </span>
            <span className="min-w-0 flex-1 pt-0.5 text-sm">
              {d.text}
              <span className="text-muted-foreground block text-xs">
                {ago(e.at, locale)} · {e.ref?.via ? `${viaName(e.ref.via)} · ` : ""}
                {e.machine}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* a canceled intent out of the lists and the activity, with an Undo */
async function removeIntent(intent: IntentView, done: () => void) {
  try {
    const r = (await api(`/api/projects/${intent.project}/intents/${intent.ref}/delete`, "POST")) as { trash: string };
    done();
    toast.success(t("in.deletedToast", { id: intent.id }), {
      action: {
        label: t("toast.undo"),
        onClick: () => {
          api(`/api/projects/${intent.project}/deleted-intents/${r.trash}/restore`, "POST").catch((e) =>
            toast.error((e as Error).message),
          );
        },
      },
    });
  } catch (e) {
    toast.error((e as Error).message);
  }
}
const DeleteCanceled = ({ intent }: { intent: IntentView }) => (
  <button
    type="button"
    onClick={() => void removeIntent(intent, () => {})}
    aria-label={t("in.deleteN", { id: intent.id })}
    title={t("in.delete")}
    className="text-muted-foreground hover:text-destructive hover:bg-muted/50 focus-visible:ring-ring/40 grid w-11 shrink-0 cursor-pointer place-items-center self-stretch outline-none transition-colors focus-visible:ring-3 focus-visible:ring-inset"
  >
    <Trash2 className="size-4" />
  </button>
);

/* canceling asks once more on the same button; reopening is one click */
function CancelOrReopen({ intent, onChanged }: { intent: IntentView; onChanged: () => Promise<void> }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(id);
  }, [armed]);
  const base = `/api/projects/${intent.project}/intents/${intent.ref}`;
  const run = async (what: "cancel" | "reopen") => {
    setBusy(true);
    try {
      await api(`${base}/${what}`, "POST");
      await onChanged();
      toast.success(t(what === "cancel" ? "in.canceledToast" : "in.reopenedToast", { id: intent.id }), {
        ...(what === "cancel" && {
          action: {
            label: t("toast.undo"),
            onClick: () => {
              api(`${base}/reopen`, "POST").then(onChanged, (e) => toast.error((e as Error).message));
            },
          },
        }),
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };
  if (intent.status === "canceled" || isClosed(intent))
    return (
      <>
        {intent.status === "canceled" && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run("reopen")}>
            <RotateCcw />
            {t("in.reopen")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground hover:text-destructive -mr-2.5"
          disabled={busy}
          onClick={() => void removeIntent(intent, () => navTo(`/projects/${intent.project}/intents`))}
        >
          <Trash2 />
          {t("in.delete")}
        </Button>
      </>
    );
  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "ghost"}
      className={cn(!armed && "text-muted-foreground -mr-2.5")}
      disabled={busy}
      onClick={() => (armed ? run("cancel") : setArmed(true))}
    >
      <Ban />
      {t(armed ? "in.cancelSure" : "in.cancel")}
    </Button>
  );
}

/* ---------- the agent ---------- */

type Agent = { id: string; name: string; registered: boolean | null; inside: boolean; installed: boolean };
/* how the choice of an intent says that the agent works in a terminal, and not in the page */
export const TERMINAL = ":terminal";
/* the ones not installed here stay in view, in gray */
export const agentOptions = (known: Agent[]) =>
  known.map((a) => ({
    value: a.id,
    label: a.name,
    disabled: !a.installed,
    hint: a.installed ? undefined : t("ag.notInstalled"),
  }));
export type Opened = { opened: boolean; command: string; agent: string };

/* with `live`, the agent of that intent: choosing one is kept in it */
export function useAgents(project: string | null, live?: Live | null) {
  /* installing an agent or its server changes nothing in the Forge home: look again when the user comes back */
  const [focus, setFocus] = useState(0);
  useEffect(() => {
    const again = () => setFocus((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  const { data } = useLive<{ agents: Agent[]; last: string | null }>(
    project ? `/api/projects/${project}/agents` : null,
    focus,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const known = data?.agents ?? [];
  const agents = known.filter((a) => a.installed);
  /* the last one used here, or the only one; with several and no history the user says which */
  const chosen = live?.view.chosen?.replace(TERMINAL, "");
  const id =
    picked ??
    (agents.some((a) => a.id === chosen) ? chosen : null) ??
    data?.last ??
    (agents.length === 1 ? agents[0]!.id : "");
  return {
    known,
    agents,
    agent: agents.find((a) => a.id === id) ?? null,
    pick: live ? live.choose : setPicked,
    loaded: data !== undefined,
  };
}

/* whether it can work with what is installed: inside the page, Forge gives it the server itself */
const usableAgent = (a: Agent) => a.inside || a.registered !== false;

export const openOn = (i: { project: string; ref: string }, agent: string): Promise<Opened> =>
  api(`/api/projects/${i.project}/intents/${i.ref}/open`, "POST", { agent });

/* what the last "open" answered, kept for the intent's page the user lands on after creating one */
let lastOpened: { of: string; answer: Opened; at: number } | null = null;

export function CommandLine({ command }: { command: string }) {
  return (
    <div className="bg-muted/50 flex items-center gap-2 rounded-lg border py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 overflow-x-auto py-1 font-mono text-xs whitespace-nowrap">{command}</code>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("in.copy")}
        title={t("in.copy")}
        onClick={() =>
          navigator.clipboard.writeText(command).then(
            () => toast.success(t("in.copied")),
            () => toast.error(t("in.copyFail")),
          )
        }
      >
        <Copy />
      </Button>
    </div>
  );
}

function NoServer({ agent }: { agent: Agent }) {
  return (
    <div className="space-y-2">
      <p className="text-warning text-xs">
        {t(agent.registered === false ? "in.noServer" : "in.serverUnknown", { agent: agent.name })}
      </p>
      <CommandLine command="forge mcp install" />
    </div>
  );
}

function NoAgents() {
  const claude = useMissing("claude-code");
  return claude ? <MissingTool tool={claude} text={t("in.noAgents")} /> : null;
}

/* opens the agent on the intent, with the other installed ones a click away. The command to copy stays in view until
   the agent answers: a terminal that opened does not mean the agent started. */
export function OpenAgent({ intent, label, quiet }: { intent: IntentView; label: string; quiet?: boolean }) {
  const live = useLiveAgent();
  const { known, agents, agent, pick, loaded } = useAgents(intent.project, live);
  const [folder, readFolder] = useFolder(intent.project);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<{ answer: Opened; at: number } | null>(() =>
    lastOpened?.of === `${intent.project}/${intent.ref}` ? lastOpened : null,
  );
  if (!loaded || folder === null) return <div className="h-9" />;
  if (!folder) return <NoFolder project={intent.project} onSaved={readFolder} />;
  if (!agents.length) return <NoAgents />;
  const open = async () => {
    if (!agent) return;
    setBusy(true);
    if (agent.inside && live) {
      await live.start({ agent: agent.id });
      setBusy(false);
      return;
    }
    try {
      const answer = await openTerminal(intent, agent.id);
      setOpened(answer && { at: Date.now(), answer });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const answered =
    opened && Date.parse(intent.last.at) >= Math.floor(opened.at / 1000) * 1000 && intent.last.via !== "ui";
  return (
    <div className="space-y-3">
      <div className="flex">
        <Button
          onClick={open}
          variant={quiet ? "outline" : "default"}
          disabled={busy || !agent || !usableAgent(agent) || (agent.inside && !live)}
          className="rounded-r-none"
        >
          {busy ? <Loader2 className="animate-spin" /> : <Bot />}
          {agent ? `${label} · ${agent.name}` : label}
        </Button>
        <Select
          value={agent?.id ?? ""}
          onChange={pick}
          ariaLabel={t("in.pickAgent")}
          options={agentOptions(known)}
          trigger={<ChevronDown className="size-4" />}
          triggerClassName={cn(
            "grid h-9 w-9 place-items-center rounded-r-md",
            quiet
              ? "bg-background hover:bg-muted border border-l-0"
              : "bg-primary text-primary-foreground hover:bg-primary/90 border-primary-foreground/20 border-l",
          )}
        />
      </div>
      {!agent && <p className="text-muted-foreground text-xs">{t("in.pickAgentHint")}</p>}
      {agent && !agent.inside && agent.registered !== true && <NoServer agent={agent} />}
      {opened && !answered && (
        <div className="space-y-2">
          <p className={cn("text-xs", opened.answer.opened ? "text-muted-foreground" : "text-warning")}>
            {t(opened.answer.opened ? "in.opened" : "in.notOpened")}
          </p>
          <CommandLine command={opened.answer.command} />
        </div>
      )}
    </div>
  );
}

/* a clock for what depends on time alone: no file changes when an agent goes quiet */
function useNow(every = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(id);
  }, [every]);
  return now;
}

/* the first thing on the page: what the intent waits for, with its action */
function NextAction({
  intent,
  rounds,
  locale,
  onChanged,
  onStage,
}: {
  intent: IntentView;
  rounds: Round[];
  locale: string;
  onChanged: () => Promise<void>;
  onStage: (id: StageId) => void;
}) {
  const now = useNow();
  const live = useLiveAgent();
  const { stage } = intent;
  if (intent.status === "canceled" || intent.children) return null;
  if (!stage.available)
    return (
      <div className="flex gap-3 rounded-xl border border-dashed px-5 py-4">
        <Check className="text-success mt-0.5 size-4 shrink-0" />
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("in.upToHere")}</p>
          <p className="text-muted-foreground text-sm">
            {t(intent.profile === "exploration" ? "in.profileLater" : "in.stageLater", {
              profile: profileText(intent),
              stage: stageName(intent),
            })}
          </p>
          {intent.planApproved && (
            <Button size="sm" variant="outline" className="mt-2" onClick={() => onStage("plan")}>
              {t("pl.seeApproved")}
              <ArrowRight />
            </Button>
          )}
        </div>
      </div>
    );
  if (built(intent)) return null; // below
  if (waitsBeforeSpec(intent)) return <WaitsForOthers intent={intent} onChanged={onChanged} />;
  if (stage.waitingFor === "level") return <LevelQuestion intent={intent} onChanged={onChanged} />;
  if (live?.running && (!stage.waitingFor || live.view.review)) return <Working live={live} />;
  if (stage.waitingFor === "answers")
    return <Questions key={rounds.length} intent={intent} rounds={rounds} onChanged={onChanged} />;
  if (stage.waitingFor === "prd" || stage.waitingFor === "spec" || stage.waitingFor === "plan") return null; // below
  /* the text this stage is made from is on another machine, and no agent can go on here */
  const lost = stage.id !== "prd" && [intent.requirements, intent.spec].find((d) => d?.missing);
  if (lost && !(stage.id === "spec" && lost === intent.spec))
    return (
      <Card tone="warning">
        <MissingText intent={intent} doc={lost} />
      </Card>
    );
  if (stage.waitingFor === "split" && intent.split) return <SplitEditor intent={intent} onChanged={onChanged} />;
  /* a delivery of a divided intent comes with its suggestion: it can be confirmed without opening an agent */
  if (stage.id === "triage" && (stage.state === "waiting" || stage.state === "pending") && intent.proposal)
    return <Triage key={intent.proposal.at} intent={intent} onChanged={onChanged} />;
  if (live?.view.terminal) return <InTerminal intent={intent} live={live} />;
  if (live && stage.state === "running" && live.view.state !== "none" && !live.view.busyElsewhere)
    return (
      <Paused live={live}>
        {live.view.chosen?.replace(TERMINAL, "") !== live.view.agent && (
          <OpenAgent intent={intent} label={t("ag.goOn")} />
        )}
      </Paused>
    );
  if (stage.state === "running" && !isStalled(intent, now))
    return (
      <Card>
        <p className="flex items-center gap-2 text-sm font-medium">
          <Loader2 className="text-info size-4 animate-spin" />
          {t("in.working", { agent: viaName(intent.last.via) })}
        </p>
        <p className="text-muted-foreground text-sm">{t("in.workingHint", { when: ago(intent.last.at, locale) })}</p>
        <OpenAgent intent={intent} label={t("in.continue")} />
      </Card>
    );
  const stalled = stage.state === "running";
  const changes = stage.state === "changes";
  return (
    <Card tone={stalled ? "warning" : undefined}>
      <p className="text-sm font-medium">{t(stalled ? "in.stalled" : changes ? "rq.toChange" : "in.ready")}</p>
      <p className="text-muted-foreground text-sm">
        {stalled
          ? t("in.stalledHint", { when: ago(intent.last.at, locale) })
          : changes
            ? t("rq.toChangeHint")
            : rounds.some((r) => r.stage === stage.id)
              ? t(stage.id === "spec" ? docKey(intent, "spec", "readyAnswered") : "sp.readyAnswered")
              : stage.id === "split"
                ? t("sp.ready")
                : t(`in.about.${stageKey(intent.profile, stage.id)}`)}
      </p>
      <OpenAgent intent={intent} label={t(stalled ? "in.continue" : "in.openAgent")} />
      {stage.id === "split" && (
        <div className="border-t pt-3">
          <KeepAsOne intent={intent} onChanged={onChanged} />
        </div>
      )}
    </Card>
  );
}

export function Card({ tone, children }: { tone?: "warning"; children: ReactNode }) {
  return (
    <section
      className={cn(PANEL, "flex flex-col gap-4 p-5 [&>button]:self-start", tone === "warning" && "border-warning/50")}
    >
      {children}
    </section>
  );
}

function typeFor(profile: Profile, p: { profile: Profile; type: WorkType }): WorkType {
  if (profile === p.profile) return p.type;
  if (profile === "bugfix") return "fix";
  if (profile === "refactor") return "refactor";
  return p.type === "fix" || p.type === "refactor" ? "feat" : p.type;
}

export const PROFILE_ICON: Record<Profile, LucideIcon> = {
  bugfix: Bug,
  express: Zap,
  refactor: Wrench,
  feature: Sparkles,
  exploration: Compass,
};

/* the chosen type, and the others behind "Change". Once open it stays open, so the arrow keys can go through them. */
function ProfilePicker({
  value,
  suggested,
  onChange,
}: {
  value: Profile;
  suggested?: Profile;
  onChange: (p: Profile) => void;
}) {
  const [open, setOpen] = useState(!suggested); // with no suggestion, one came to change it
  return (
    <fieldset>
      <legend className="sr-only">{t("in.profileLabel")}</legend>
      <div className="space-y-2">
        {PROFILES.filter((x) => open || x === value).map((x) => {
          const Icon = PROFILE_ICON[x];
          const on = x === value;
          return (
            <div
              key={x}
              className={cn(
                "has-focus-visible:ring-ring/40 flex items-center gap-3 rounded-xl border p-3 has-focus-visible:ring-3",
                on ? "border-primary/50 bg-primary/5" : "hover:bg-accent/50",
              )}
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input
                  type="radio"
                  name="intent-type"
                  value={x}
                  checked={on}
                  onChange={() => onChange(x)}
                  className="sr-only"
                />
                <span
                  className={cn(
                    "grid size-9 shrink-0 place-items-center rounded-lg [&>svg]:size-4",
                    on ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
                  )}
                >
                  <Icon aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {t(`in.profile.${x}`)}
                    {x === suggested && (
                      <span className="text-muted-foreground text-xs font-normal">{t("in.isSuggested")}</span>
                    )}
                  </span>
                  <span className="text-muted-foreground block text-xs leading-relaxed">
                    {t(`in.profileHelp.${x}`)}
                  </span>
                </span>
              </label>
              {!open && (
                <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
                  {t("in.change")}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      {/* Feature's stages are the ones at the top of the page */}
      {value !== "feature" && (
        <p className="mt-2 text-xs leading-relaxed">
          <span className="text-muted-foreground">{t("in.profilePath")}</span> {t(`in.profilePath.${value}`)}
        </p>
      )}
    </fieldset>
  );
}

/* the agent's suggestion, to confirm as it is or changed (C23). What is sent is what is on screen. */
/* the Spec, but not the diagnosis or the mini-spec of when the intent was of a smaller type */
const ownSpec = (i: IntentView) => (isShort(i.profile) || i.spec?.versions.at(-1)?.requirements ? i.spec : undefined);

/* another type fits better: what was asked, found and written stays */
export function ChangeType({ intent, onChanged }: { intent: IntentView; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState<Profile>(intent.profile!);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/projects/${intent.project}/intents/${intent.ref}/decisions`, "POST", {
        what: "triage",
        profile,
        /* one that grows is still what it was: a problem corrected as a Feature stays a "fix" (FL-TRACK-01) */
        type: isShort(profile) ? typeFor(profile, { profile: intent.profile!, type: intent.type! }) : intent.type,
      });
      toast.success(t("in.confirmedToast", { profile: t(`in.profile.${profile}`) }));
      setOpen(false);
      await onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  };
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t("in.retype")}
      </Button>
    );
  return (
    <Card>
      <div>
        <h3 className="text-sm font-semibold">{t("in.retype")}</h3>
        <p className="text-muted-foreground mt-1 text-sm">{t("in.retypeHint")}</p>
      </div>
      <ProfilePicker value={profile} onChange={setProfile} />
      {profile === "exploration" && <p className="text-muted-foreground text-xs">{t("in.notYet")}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || profile === intent.profile} onClick={save}>
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
          {t("in.retypeSave")}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          {t("rq.cancel")}
        </Button>
      </div>
    </Card>
  );
}

function Triage({ intent, onChanged }: { intent: IntentView; onChanged: () => Promise<void> }) {
  const p = intent.proposal!;
  const [title, setTitle] = useState(p.title);
  const [profile, setProfile] = useState<Profile>(p.profile);
  /* out of sight, the type follows the profile until the user picks one */
  const [picked, setPicked] = useState<WorkType | null>(null);
  const type = picked ?? typeFor(profile, p);
  const [busy, setBusy] = useState(false);
  const large = !!p.large && !intent.parent;
  const divide = async () => {
    setBusy(true);
    try {
      await api(`/api/projects/${intent.project}/intents/${intent.ref}/decisions`, "POST", {
        what: "triage",
        verdict: "split",
        title: title.trim() || undefined,
      });
      toast.success(t("sp.dividedToast"));
      await onChanged();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await api(`/api/projects/${intent.project}/intents/${intent.ref}/decisions`, "POST", {
        what: "triage",
        verdict: "approved",
        profile,
        type,
        title: title.trim(),
      });
      await onChanged();
      toast.success(t("in.confirmedToast", { profile: t(`in.profile.${profile}`) }));
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  const label = "mb-1.5 block text-sm font-medium";
  const next = profile !== "exploration";
  const go = isShort(profile) ? `in.go.${stageKey(profile, "spec")}` : "in.goInterview";
  return (
    <Card tone={intent.needsYou ? "warning" : undefined}>
      <div className="flex flex-col gap-5">
        <div>
          <h2 className="text-base font-semibold">{t(large ? "sp.large" : "in.confirmProfile")}</h2>
          <p className="first-letter:uppercase text-muted-foreground mt-1 text-sm leading-relaxed">
            {t("in.suggested", { agent: viaName(p.via) })} {p.reason}
          </p>
        </div>
        {large && (
          <div className="space-y-2 border-b pb-4">
            <Button onClick={divide} disabled={busy}>
              <SplitIcon />
              {t("sp.divide")}
            </Button>
            <p className="text-muted-foreground text-xs">{t("sp.divideHint")}</p>
            <p className="pt-2 text-sm font-medium">{t("sp.orOne")}</p>
          </div>
        )}
        <ProfilePicker value={profile} suggested={p.profile} onChange={setProfile} />
        <label className="block">
          <span className={label}>{t("in.titleLabel")}</span>
          <input
            value={title}
            maxLength={160}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && title.trim() && !busy) void confirm();
            }}
            className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3"
          />
        </label>
        {/* the agent nearly always gets it right, and it changes nothing in how the work goes */}
        <details className="group">
          <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 flex w-fit cursor-pointer list-none items-center gap-1.5 rounded text-xs outline-none focus-visible:ring-2 [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3.5 -rotate-90 transition-transform group-open:rotate-0" />
            {t("in.typeLabel")} · <span className="font-mono">{type}</span>
          </summary>
          <div className="mt-3">
            <Select
              value={type}
              onChange={(v) => setPicked(v as WorkType)}
              ariaLabel={t("in.typeLabel")}
              className="max-w-60"
              options={TYPES.map((x) => ({ value: x, hint: x === p.type ? t("in.isSuggested") : undefined }))}
            />
            <p className="text-muted-foreground mt-2 text-xs">{t("in.typeHelp")}</p>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Button onClick={confirm} variant={large ? "outline" : "default"} disabled={busy || !title.trim()}>
            {next ? <ArrowRight /> : <Check />}
            {t(
              large
                ? next
                  ? isShort(profile)
                    ? "sp.oneAndOn"
                    : "sp.oneAndGo"
                  : "sp.confirmOne"
                : next
                  ? go
                  : "in.finishTriage",
            )}
          </Button>
          {!large && !intent.parent && (
            <Button onClick={divide} variant="ghost" disabled={busy} title={t("sp.divideHint")}>
              <SplitIcon />
              {t("sp.divide")}
            </Button>
          )}
        </div>
        {!next && <p className="text-muted-foreground text-xs">{t("in.notYet")}</p>}
        <InChat intent={intent} />
      </div>
    </Card>
  );
}

/* the other way to decide. When the conversation is beside the page, it needs no words here. */
export function InChat({ intent }: { intent: IntentView }) {
  const review = intent.stage.state === "pending";
  const live = useLiveAgent();
  const { agent } = useAgents(intent.project, live);
  if (live && agent?.inside)
    /* the conversation is beside it, or further down in one column */
    return (
      <Button
        variant="outline"
        className="lg:hidden"
        onClick={() => document.getElementById("agent")?.scrollIntoView({ behavior: "smooth", block: "center" })}
      >
        <Bot />
        {t("ag.talk")}
      </Button>
    );
  return (
    <div className={cn("space-y-3 border-t pt-4", intent.needsYou && "border-warning/30")}>
      <p className="text-muted-foreground text-xs">{t(review ? "sp.orReview" : "in.orChat")}</p>
      <OpenAgent intent={intent} label={t(review ? "in.openAgent" : "in.continue")} quiet />
    </div>
  );
}

/* ---------- starting one ---------- */

/* what follows creating: the page of the intent and, when an agent was chosen, its terminal. If it does not open, the
   intent stays and its page shows the command. */
async function createAndOpen(project: string, body: Record<string, unknown>, agent: Agent | null) {
  const r = (await api(`/api/projects/${project}/intents`, "POST", body)) as { intent: IntentView; existing: boolean };
  if (agent && r.intent.stage.available)
    try {
      const at = Date.now();
      if (agent.inside)
        await api(`/api/projects/${r.intent.project}/intents/${r.intent.ref}/agent`, "POST", { agent: agent.id });
      else {
        const answer = await openTerminal(r.intent, agent.id);
        if (answer) lastOpened = { of: `${r.intent.project}/${r.intent.ref}`, at, answer };
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  return r;
}
const ONLY_CREATE = "none";
const NO_PROFILE = "none";

/* opens the new or existing intent, saying which it was */
function arrive(r: { intent: IntentView; existing: boolean }) {
  toast.success(t(r.existing ? "in.existingToast" : "in.createdToast", { id: r.intent.id }));
  navTo(intentPath(r.intent.project, r.intent.ref));
}

/* whether the project has a folder on this machine, where the agent works (null while loading), and how to look again */
function useFolder(project: string | null): [boolean | null, () => Promise<void>] {
  const { data, load } = useLive<{ folder: { exists: boolean } | null }>(
    project ? `/api/projects/${project}/settings` : null,
    project,
  );
  return [data === undefined ? null : !!data?.folder?.exists, load];
}

/* set right here, so nothing already written is lost on a trip to the settings */
function NoFolder({
  project,
  onSaved,
  onCancel,
}: {
  project: string;
  onSaved: () => void | Promise<void>;
  onCancel?: () => void; // in a narrow column: no frame, and a way back
}) {
  return (
    <div
      className={cn(
        "space-y-3 text-sm",
        onCancel ? "pt-1" : "border-warning/40 bg-warning/10 rounded-xl border px-4 py-3",
      )}
    >
      <p className="flex items-start gap-3">
        <FolderCog className="text-warning mt-0.5 size-4 shrink-0" />
        {t("in.noFolder")}
      </p>
      <FolderForm project={project} onSaved={onSaved} />
      {onCancel && (
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("tc.cancel")}
        </Button>
      )}
    </div>
  );
}

type NewIntentProps = {
  projectId?: string;
  projects?: Project[];
  locale: string;
  onClose: () => void;
  parent?: IntentView;
  task?: { id: string; title: string }; // started from this one: nothing else to choose
};

export function NewIntent({ open, ...props }: NewIntentProps & { open: boolean }) {
  if (typeof document === "undefined") return null;
  /* outside whatever it was opened from, which may be moving or clipped */
  return createPortal(
    <AnimatePresence>{open && <NewIntentModal key="new" {...props} />}</AnimatePresence>,
    document.body,
  );
}

/* the chosen project's open tasks, in view and grouped by status like its board; one that already has an intent says so */
function TaskPicker({
  board,
  project,
  value,
  onChange,
  locale,
}: {
  board: Board | null | undefined;
  project: string;
  value: string;
  onChange: (id: string) => void;
  locale: string;
}) {
  const [text, setText] = useState("");
  const intents = useLive<IntentView[]>(`/api/projects/${project}/intents`, project).data;
  if (!board) return <div className="h-40" />;
  const intentOf = new Map(
    intents?.flatMap((i) =>
      i.status === "active" && !i.invalid && i.origin?.kind === "task" ? [[i.origin.task, i.id] as const] : [],
    ),
  );
  const known = new Set(board.columns.map((c) => c.id));
  const groups = [
    ...board.columns
      .filter((c) => !isDone(c))
      .map((c) => ({ id: c.id, name: colName(c), dot: CATEGORY_DOT[c.category] })),
    { id: NO_STATUS, name: t("tk.noStatus"), dot: "bg-muted-foreground/40" },
  ];
  /* a task in a column that no longer exists shows in the first one, as on the board */
  const columnOf = (x: Task) => (x.column === NO_STATUS || known.has(x.column) ? x.column : board.columns[0]?.id);
  const open = board.tasks.filter((x) => groups.some((g) => g.id === columnOf(x)));
  const shown = applyFilter(open, { ...NO_FILTER, text });
  if (!open.length)
    return (
      <p className="text-muted-foreground rounded-xl border border-dashed px-4 py-8 text-center text-sm">
        {t("in.noTasks")}
      </p>
    );
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium">{t("in.task")}</span>
      <div className="overflow-hidden rounded-xl border">
        {open.length > 6 && (
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="text-muted-foreground size-4 shrink-0" />
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("in.searchTasks")}
              aria-label={t("in.searchTasks")}
              spellCheck={false}
              className="placeholder:text-muted-foreground h-10 w-full bg-transparent text-sm outline-none"
            />
          </div>
        )}
        <div role="radiogroup" aria-label={t("in.task")} className="max-h-72 overflow-y-auto p-1.5">
          {!shown.length && <p className="text-muted-foreground px-2.5 py-3 text-sm">{t("in.noMatch")}</p>}
          {groups.map((g) => {
            const list = shown.filter((x) => columnOf(x) === g.id);
            if (!list.length) return null;
            return (
              <div key={g.id} className="not-first:mt-2">
                <p className="text-muted-foreground flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium">
                  <span className={cn("size-2 rounded-full", g.dot)} />
                  {g.name}
                  <span className="tabular-nums opacity-70">{list.length}</span>
                </p>
                {list.map((x) => {
                  const due = x.due ? dueLabel(x.due, locale) : null;
                  const has = intentOf.get(x.id);
                  return (
                    <label
                      key={x.id}
                      className={cn(
                        "has-focus-visible:ring-ring/40 flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-sm transition-colors has-focus-visible:ring-2",
                        value === x.id ? "bg-primary/10" : "hover:bg-muted/60",
                      )}
                    >
                      <input
                        type="radio"
                        name="intent-task"
                        checked={value === x.id}
                        onChange={() => onChange(x.id)}
                        className="accent-primary size-4 shrink-0 cursor-pointer outline-none"
                      />
                      <span className="min-w-0 flex-1 truncate">{taskName(x)}</span>
                      {has && <span className="text-info shrink-0 text-xs">{t("in.intentN", { id: has })}</span>}
                      {due && (
                        <span
                          className={cn("shrink-0 text-xs", due.late ? "text-destructive" : "text-muted-foreground")}
                        >
                          {due.text}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

type Refusal = { code?: string; message: string; hint?: string | null };

/* why gh or glab could not read, in the page's language, with what to run (C8) */
function Refused({ why, host }: { why: Refusal; host?: string }) {
  const known = ["tool-missing", "not-logged-in", "no-access", "unavailable", "invalid"].includes(why.code ?? "");
  const tool = /^glab |gitlab\.com\/gitlab-org\/cli/.test(why.hint ?? "") ? "glab" : "gh";
  return (
    <div className="border-warning/40 bg-warning/10 space-y-2 rounded-xl border px-4 py-3">
      <p className="text-sm">{known ? t(`in.issue.${why.code}`, { tool, host: host ?? "" }) : why.message}</p>
      {known &&
        why.hint &&
        (why.code === "tool-missing" ? (
          <a
            href={why.hint}
            target="_blank"
            rel="noreferrer"
            className="text-primary text-sm underline-offset-2 hover:underline"
          >
            {why.hint}
          </a>
        ) : (
          <CommandLine command={why.hint} />
        ))}
    </div>
  );
}

const isLink = (s: string) => /^https:\/\/\S+$/.test(s.trim());

/* a pasted link, or one of the open issues of the project's repos; typing filters in GitHub and GitLab themselves */
function IssuePicker({
  project,
  value,
  onChange,
  locale,
}: {
  project: string;
  value: string;
  onChange: (url: string) => void;
  locale: string;
}) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const link = isLink(text);
  useEffect(() => {
    if (link) return;
    const id = setTimeout(() => setQuery(text.trim()), 350);
    return () => clearTimeout(id);
  }, [text, link]);
  const url = `/api/projects/${project}/issues?q=${encodeURIComponent(query)}`;
  const [answer, setAnswer] = useState<{ url: string; repos: IssueRepo[] | null; why?: Refusal } | null>(null);
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` reads the same address once more
  useEffect(() => {
    let live = true;
    api(url).then(
      (repos) => live && setAnswer({ url, repos }),
      (e) => live && setAnswer({ url, repos: null, why: e as Refusal }),
    );
    return () => {
      live = false;
    };
  }, [url, again]);
  const busy = !link && answer?.url !== url;
  const repos = answer?.repos ?? [];
  const failed = repos.filter((r) => r.error);
  const some = repos.some((r) => r.issues.length);
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium">{t("in.issue")}</span>
      <div className="overflow-hidden rounded-xl border">
        <div className="flex items-center gap-2 border-b px-3">
          {busy ? (
            <Loader2 className="text-muted-foreground size-4 shrink-0 animate-spin" />
          ) : (
            <Search className="text-muted-foreground size-4 shrink-0" />
          )}
          <input
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              onChange(issueLink(e.target.value)?.url ?? "");
            }}
            placeholder={t("in.searchIssues")}
            aria-label={t("in.searchIssues")}
            spellCheck={false}
            className="placeholder:text-muted-foreground h-10 w-full bg-transparent text-sm outline-none"
          />
        </div>
        <div role="radiogroup" aria-label={t("in.issue")} className="max-h-72 min-h-24 overflow-y-auto p-1.5">
          {link ? (
            <p className={cn("px-2.5 py-3 text-sm", issueLink(text) ? "text-muted-foreground" : "text-warning")}>
              {t(issueLink(text) ? "in.issueLink" : "in.issue.invalid")}
            </p>
          ) : !answer ? (
            <p className="text-muted-foreground px-2.5 py-3 text-sm">{t("in.loadingIssues")}</p>
          ) : (
            <>
              {answer.why && <Refused why={answer.why} />}
              {!answer.why && !repos.length && (
                <p className="text-muted-foreground px-2.5 py-3 text-sm">{t("in.noIssueRepos")}</p>
              )}
              {repos.length > failed.length && !some && (
                <p className="text-muted-foreground px-2.5 py-3 text-sm">
                  {t(query ? "in.noIssueMatch" : "in.noIssues")}
                </p>
              )}
              {repos.map(
                (r) =>
                  r.issues.length > 0 && (
                    <div key={r.repo} className="not-first:mt-2">
                      <p className="text-muted-foreground px-2.5 py-1.5 text-xs font-medium">{r.repo}</p>
                      {r.issues.map((x) => (
                        <label
                          key={x.url}
                          className={cn(
                            "has-focus-visible:ring-ring/40 flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-sm transition-colors has-focus-visible:ring-2",
                            value === x.url ? "bg-primary/10" : "hover:bg-muted/60",
                          )}
                        >
                          <input
                            type="radio"
                            name="intent-issue"
                            checked={value === x.url}
                            onChange={() => onChange(x.url)}
                            className="accent-primary size-4 shrink-0 cursor-pointer outline-none"
                          />
                          <span className="text-muted-foreground shrink-0 tabular-nums">#{x.number}</span>
                          <span className="min-w-0 flex-1 truncate" title={x.title}>
                            {x.title}
                          </span>
                          {x.intent && (
                            <span className="text-info shrink-0 text-xs">{t("in.intentN", { id: x.intent })}</span>
                          )}
                          <span className="text-muted-foreground shrink-0 text-xs">{ago(x.updated, locale)}</span>
                        </label>
                      ))}
                    </div>
                  ),
              )}
              {failed.map((r) => (
                <div key={r.repo} className="p-1.5">
                  <p className="text-muted-foreground mb-1.5 text-xs font-medium">{r.repo}</p>
                  <Refused why={r.error!} host={r.repo.split("/")[0]} />
                  <Button size="sm" variant="ghost" className="mt-1" onClick={() => setAgain(again + 1)}>
                    <RotateCcw />
                    {t("in.tryAgain")}
                  </Button>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
      <p className="text-muted-foreground mt-2 text-xs">{t("in.issueNote")}</p>
    </div>
  );
}

function NewIntentModal({ projectId, projects, locale, onClose, parent, task: preset }: NewIntentProps) {
  const [project, setProject] = useState(projectId ?? (projects?.length === 1 ? projects[0]!.id : ""));
  const [from, setFrom] = useState<"idea" | "task" | "issue">(preset ? "task" : "idea");
  const [task, setTask] = useState(preset?.id ?? "");
  const [issue, setIssue] = useState("");
  const [why, setWhy] = useState<Refusal | null>(null);
  const [idea, setIdea] = useState("");
  const [profile, setProfile] = useState<Profile | null>(null); // null: decided in the triage
  const [busy, setBusy] = useState(false);
  const [folder, readFolder] = useFolder(project || null);
  const board = useLive<Board>(project ? `/api/projects/${project}/tasks` : null, project).data;
  const { known, agents, agent, pick, loaded } = useAgents(project || null);
  const [only, setOnly] = useState(false);
  const noHost = useMissing("gh", "glab");
  const askAgent = loaded && agents.length > 0;
  const ready =
    !!project &&
    loaded &&
    folder === true &&
    (from === "task" ? !!task : from === "issue" ? !!issue : !!idea.trim()) &&
    (!askAgent || only || !!agent);

  const create = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setWhy(null);
    try {
      const usable = !only && agent && usableAgent(agent) ? agent : null;
      const r = await createAndOpen(
        project,
        {
          ...(from === "task" ? { task } : from === "issue" ? { issue } : { idea }),
          ...(parent ? { parent: parent.ref } : {}),
          ...(profile ? { profile, type: typeFor(profile, { profile: "feature", type: "feat" }) } : {}),
        },
        usable,
      );
      onClose();
      arrive(r);
    } catch (e) {
      if (from === "issue") setWhy(e as Refusal);
      else toast.error((e as Error).message);
      setBusy(false);
    }
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void create();
    } else if (e.key === "Escape" && !document.querySelector("[data-popover]")) {
      e.preventDefault();
      e.stopImmediatePropagation(); // a task open under it stays
      onClose();
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);

  const label = "mb-1.5 block text-sm font-medium";
  return (
    <motion.div
      className="fixed inset-0 z-50 grid place-items-center p-4 sm:p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" onMouseDown={onClose} />
      <motion.div
        role="dialog"
        aria-modal
        aria-label={t(preset ? "in.startIntent" : "in.new")}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 4 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="bg-background relative flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b px-5 py-3">
          <h2 className="text-sm font-semibold">
            {preset ? t("in.startIntent") : parent ? t("sp.newDelivery", { id: parent.id }) : t("in.new")}
          </h2>
          <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label={t("tc.cancel")} onClick={onClose}>
            <X />
          </Button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
          {projects && (
            <div>
              <span className={label}>{t("in.project")}</span>
              <Select
                value={project}
                onChange={(v) => {
                  setProject(v);
                  setTask("");
                  setIssue("");
                  setWhy(null);
                }}
                ariaLabel={t("in.project")}
                placeholder={t("in.pickProject")}
                search
                options={projects.map((p) => ({
                  value: p.id,
                  text: p.name,
                  label: (
                    <span className="flex min-w-0 items-center gap-2">
                      <ProjectImage p={p} className="size-5 rounded text-[0.5rem]" />
                      <span className="truncate">{p.name}</span>
                    </span>
                  ),
                }))}
              />
              {!project && <p className="text-muted-foreground mt-2 text-xs">{t("in.projectFirst")}</p>}
            </div>
          )}
          {project && folder === false && <NoFolder key={project} project={project} onSaved={readFolder} />}
          {project && (
            <>
              {preset ? (
                <div>
                  <span className={label}>{t("in.startFrom")}</span>
                  <div className="flex items-start gap-3 rounded-xl border p-3">
                    <ListChecks className="text-primary mt-0.5 size-4 shrink-0" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{preset.title}</span>
                      <span className="text-muted-foreground block text-xs">{t("in.originHint.task")}</span>
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <span className={label}>{t("in.startFrom")}</span>
                    <div role="radiogroup" aria-label={t("in.startFrom")} className="grid gap-3 sm:grid-cols-3">
                      {(["idea", "task", "issue"] as const).map((k) => {
                        const Icon = k === "issue" ? CircleDot : ORIGIN_ICON[k];
                        const off = k === "issue" && !!noHost;
                        return (
                          <button
                            key={k}
                            type="button"
                            role="radio"
                            aria-checked={from === k}
                            disabled={off}
                            onClick={() => {
                              setFrom(k);
                              setWhy(null);
                            }}
                            className={cn(
                              "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-left transition-colors [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
                              from === k ? "border-primary bg-primary/5" : "enabled:hover:bg-muted/50",
                              "disabled:cursor-not-allowed disabled:opacity-60",
                            )}
                          >
                            <Icon className={from === k ? "text-primary" : "text-muted-foreground"} />
                            <span>
                              <span className="block text-sm font-medium">{t(`in.origin.${k}`)}</span>
                              <span className="text-muted-foreground block text-xs">
                                {t(off ? "in.noHost" : `in.originHint.${k}`)}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {from === "task" ? (
                    <TaskPicker
                      key={project}
                      board={board}
                      project={project}
                      value={task}
                      onChange={setTask}
                      locale={locale}
                    />
                  ) : from === "issue" ? (
                    <IssuePicker
                      key={project}
                      project={project}
                      value={issue}
                      onChange={(v) => {
                        setIssue(v);
                        setWhy(null);
                      }}
                      locale={locale}
                    />
                  ) : (
                    <div>
                      <span className={label}>{t("in.idea")}</span>
                      <RichEditor plain autoFocus value={idea} onChange={setIdea} placeholder={t("in.ideaPh")} />
                    </div>
                  )}
                </>
              )}
              {why && <Refused why={why} host={issueLink(issue)?.host} />}
              <div>
                <span className={label}>{t("in.profileLabel")}</span>
                <Select
                  value={profile ?? NO_PROFILE}
                  onChange={(v) => setProfile(PROFILES.find((p) => p === v) ?? null)}
                  ariaLabel={t("in.profileLabel")}
                  options={[
                    { value: NO_PROFILE, label: t("in.profileByAgent") },
                    ...PROFILES.map((p) => {
                      const Icon = PROFILE_ICON[p];
                      return {
                        value: p,
                        label: (
                          <span className="flex items-center gap-2">
                            <Icon className="text-muted-foreground size-4 shrink-0" />
                            {t(`in.profile.${p}`)}
                          </span>
                        ),
                      };
                    }),
                  ]}
                />
                <p className="text-muted-foreground mt-2 text-xs">
                  {t(profile ? `in.profileHelp.${profile}` : "in.profileByAgentHint")}
                </p>
                {profile === "exploration" && <p className="text-warning mt-1 text-xs">{t("in.notYet")}</p>}
              </div>
              {loaded && !agents.length && <NoAgents />}
              {askAgent && (
                <div>
                  <span className={label}>{t("in.agent")}</span>
                  <Select
                    value={only ? ONLY_CREATE : (agent?.id ?? "")}
                    onChange={(v) => {
                      setOnly(v === ONLY_CREATE);
                      if (v !== ONLY_CREATE) pick(v);
                    }}
                    ariaLabel={t("in.agent")}
                    placeholder={t("in.pickAgent")}
                    options={[...agentOptions(known), { value: ONLY_CREATE, label: t("in.dontOpen") }]}
                  />
                  {!only && agent && !agent.inside && agent.registered !== true && (
                    <div className="mt-2">
                      <NoServer agent={agent} />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <footer className="bg-muted/30 flex shrink-0 items-center gap-3 border-t px-5 py-3">
          <span className="text-muted-foreground ml-auto hidden text-xs sm:inline">{t("in.ctrlEnter")}</span>
          <Button variant="ghost" onClick={onClose}>
            {t("tc.cancel")}
          </Button>
          <Button onClick={create} disabled={busy || !ready}>
            {busy ? <Loader2 className="animate-spin" /> : <Zap />}
            {t(
              !askAgent || only || (agent && !usableAgent(agent))
                ? "in.start"
                : agent?.inside
                  ? "ag.createAndStart"
                  : "in.startAndOpen",
            )}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  );
}
