"use client";
/* The software factory's intents on screen (src/flow/): a project's Intents tab, the intent's page, the area's list
   (/intents), the dialog that starts one and what a task shows of its own. Live with the Home's updates. */
import { t } from "@forge/shared";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  CircleDashed,
  FolderCog,
  History,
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
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { IntentView, StageView, State } from "../src/flow/types.ts";
import { type ActivityEvent, describe } from "./activity";
import { navTo, RootCrumbs, Sep } from "./crumbs";
import { type Project, ProjectImage, useProjects } from "./projects";
import { RichEditor } from "./rich-editor";
import { applyFilter, NO_FILTER, NO_STATUS } from "./task-filter";
import { api, type Board, CATEGORY_DOT, colName, dueLabel, isDone, openTask, type Task, taskPath } from "./tasks";

export const intentPath = (project: string, ref: string) => `/projects/${project}/intents/${ref}`;

const STATE_ICON: Record<State, LucideIcon> = {
  pending: CircleDashed,
  running: Loader2,
  waiting: Hourglass,
  changes: MessageSquareWarning,
  blocked: AlertTriangle,
  done: Check,
  skipped: Minus,
};
const STATE_CLS: Record<State, string> = {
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
export function viaName(via: string): string {
  if (via === "ui" || via === "cli") return t(`in.via.${via}`);
  const known: Record<string, string> = { "claude-code": "Claude Code", opencode: "OpenCode", codex: "Codex" };
  return known[via] ?? via;
}

/* ---------- data ---------- */

/* an address read now and on every live update; undefined while loading, null when it answered an error */
function useLive<T>(url: string | null, tick: unknown): { data: T | null | undefined; load: () => Promise<void> } {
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

function StateBadge({ intent }: { intent: IntentView }) {
  if (intent.invalid) return <Badge variant="destructive">{t("in.invalid")}</Badge>;
  if (intent.status === "canceled") return <Badge variant="secondary">{t("in.canceled")}</Badge>;
  const { state, id, available } = intent.stage;
  const Icon = STATE_ICON[state];
  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap [&>svg]:size-3",
        STATE_CLS[state],
      )}
    >
      <Icon />
      {t(`in.stage.${id}`)} · {available ? t(`in.state.${state}`) : t("in.notAvailable")}
    </span>
  );
}

const profileText = (i: IntentView) => (i.profile ? t(`in.profile.${i.profile}`) : t("in.noProfile"));

function OriginText({ intent }: { intent: IntentView }) {
  const o = intent.origin;
  const Icon = o.kind === "task" ? ListChecks : Lightbulb;
  return (
    <span className="inline-flex min-w-0 items-center gap-1 [&>svg]:size-3 [&>svg]:shrink-0">
      <Icon />
      <span className="truncate">{t(`in.origin.${o.kind}`)}</span>
    </span>
  );
}

function IntentRow({ intent, project, locale }: { intent: IntentView; project?: Project; locale: string }) {
  const path = intentPath(intent.project, intent.ref);
  return (
    <li>
      <a
        href={path}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          navTo(path);
        }}
        className="group hover:bg-muted/50 flex cursor-pointer items-center gap-4 px-4 py-3 transition-colors"
      >
        {project && <ProjectImage p={project} className="size-8 shrink-0 rounded-lg text-xs" />}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums">{intent.id}</span>
            <span
              className={cn(
                "group-hover:text-primary truncate text-sm font-medium transition-colors",
                intent.status === "canceled" && "text-muted-foreground line-through",
              )}
            >
              {intent.title}
            </span>
          </span>
          <span className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-2 text-xs">
            {project && <span className="truncate">{project.name}</span>}
            {project && <span aria-hidden>·</span>}
            {intent.invalid ? (
              <span className="text-destructive truncate">{intent.invalid}</span>
            ) : (
              <>
                <span className="shrink-0">{profileText(intent)}</span>
                <span aria-hidden>·</span>
                <OriginText intent={intent} />
                <span aria-hidden>·</span>
                <span className="shrink-0">{ago(intent.last.at, locale)}</span>
              </>
            )}
          </span>
        </span>
        <StateBadge intent={intent} />
      </a>
    </li>
  );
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
  const shown = list.filter((i) => canceled || i.status === "active");
  return (
    <div className="space-y-4">
      <div className="flex min-h-8 flex-wrap items-center gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">{t("in.lead")}</p>
        <div className="ml-auto flex items-center gap-2">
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
        <ul className="bg-card divide-y overflow-hidden rounded-2xl border shadow-xs">
          {shown.map((i) => (
            <IntentRow key={`${i.project}/${i.ref}`} intent={i} project={projectOf?.(i.project)} locale={locale} />
          ))}
        </ul>
      ) : (
        <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-14 text-center text-sm [&>svg]:size-6">
          <Zap />
          <p className="max-w-md">{t("in.empty")}</p>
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
  const { data, load } = useLive<{ intent: IntentView; history: ActivityEvent[] }>(
    `/api/projects/${projectId}/intents/${intentRef}`,
    tick,
  );
  const intent = data?.intent;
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
  return (
    <div className="space-y-6">
      <nav className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-sm">
        <RootCrumbs />
        <button type="button" onClick={onProject} className="hover:text-foreground truncate">
          {projectName}
        </button>
        <Sep />
        <button type="button" onClick={onIntents} className="hover:text-foreground shrink-0">
          {t("in.tab")}
        </button>
        <Sep />
        <span className="text-foreground truncate">{intent.title}</span>
      </nav>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <header className="space-y-3">
            <h1 className="text-2xl leading-snug font-bold tracking-tight text-balance">
              <span className="text-muted-foreground mr-2 font-mono text-lg font-medium tabular-nums">{intent.id}</span>
              {intent.title}
            </h1>
            <div className="flex min-h-8 flex-wrap items-center gap-2">
              <StateBadge intent={intent} />
              {!intent.invalid && (
                <>
                  <Badge variant="outline">{profileText(intent)}</Badge>
                  {intent.type && <Badge variant="outline">{intent.type}</Badge>}
                  <span className="text-muted-foreground text-xs">
                    {t("in.lastActivity", {
                      when: ago(intent.last.at, locale),
                      via: viaName(intent.last.via),
                      machine: intent.last.machine,
                    })}
                  </span>
                  <span className="ml-auto">
                    <CancelOrReopen intent={intent} onChanged={load} />
                  </span>
                </>
              )}
            </div>
          </header>
          {intent.invalid ? (
            <div className="border-destructive/40 bg-destructive/5 text-destructive rounded-xl border px-4 py-3 text-sm">
              {t("in.invalidWhy", { reason: intent.invalid })}
            </div>
          ) : (
            <OriginCard intent={intent} />
          )}
          <Block title={t("in.history")} icon={<History />}>
            <HistoryList events={data.history} locale={locale} />
          </Block>
        </div>
        {!intent.invalid && <Stages intent={intent} locale={locale} />}
      </div>
    </div>
  );
}

function Block({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h2 className="text-muted-foreground flex items-center gap-2 text-xs font-semibold tracking-wide uppercase [&>svg]:size-3.5">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

/* where it came from: the task (while it exists) or the idea as it was written */
function OriginCard({ intent }: { intent: IntentView }) {
  const o = intent.origin;
  const board = useLive<Board>(o.kind === "task" ? `/api/projects/${intent.project}/tasks` : null, intent.ref).data;
  const task = o.kind === "task" ? board?.tasks.find((x) => x.id === o.task) : undefined;
  return (
    <Block title={t("in.startedFrom")} icon={o.kind === "task" ? <ListChecks /> : <Lightbulb />}>
      <div className="bg-card rounded-xl border px-4 py-3.5 text-sm shadow-xs">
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
                {task.title}
              </a>
            ) : (
              <span className="font-medium">{o.title}</span>
            )}
            <p className="text-muted-foreground mt-0.5 text-xs">{t(board && !task ? "in.taskGone" : "in.fromTask")}</p>
          </>
        ) : o.kind === "idea" ? (
          o.text ? (
            <RichEditor key={o.text} readOnly value={o.text} onChange={() => {}} />
          ) : (
            <p className="text-muted-foreground">{t("in.ideaEmpty")}</p>
          )
        ) : (
          <a href={o.url} target="_blank" rel="noreferrer" className="hover:text-primary font-medium">
            #{o.number} {o.title}
          </a>
        )}
      </div>
    </Block>
  );
}

function HistoryList({ events, locale }: { events: ActivityEvent[]; locale: string }) {
  if (!events.length) return <p className="text-muted-foreground text-sm">{t("in.noHistory")}</p>;
  return (
    <ol className="space-y-3">
      {events.map((e) => {
        const d = describe(e, { plain: true });
        return (
          <li key={`${e.at}${e.kind}`} className="flex items-start gap-3">
            <span className="bg-card text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full border [&>svg]:size-3">
              {d.icon}
            </span>
            <span className="min-w-0 flex-1 text-sm">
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

function Stages({ intent, locale }: { intent: IntentView; locale: string }) {
  return (
    <aside className="bg-card rounded-2xl border p-5 shadow-xs lg:sticky lg:top-6">
      <h2 className="text-muted-foreground mb-4 text-xs font-semibold tracking-wide uppercase">{t("in.stages")}</h2>
      <ol>
        {intent.stages.map((s, i) => (
          <StageItem
            key={s.id}
            stage={s}
            current={intent.status === "active" && s.id === intent.stage.id}
            last={i === intent.stages.length - 1}
            locale={locale}
          />
        ))}
      </ol>
    </aside>
  );
}

function StageItem({
  stage,
  current,
  last,
  locale,
}: {
  stage: StageView;
  current: boolean;
  last: boolean;
  locale: string;
}) {
  const Icon = STATE_ICON[stage.state];
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0" aria-current={current ? "step" : undefined}>
      {!last && <span className="bg-border absolute top-7 bottom-1 left-3 w-px -translate-x-1/2" aria-hidden />}
      <span
        className={cn(
          "bg-card grid size-6 shrink-0 place-items-center rounded-full border [&>svg]:size-3.5",
          STATE_CLS[stage.state],
          !stage.available && "border-dashed opacity-60",
          current && stage.available && stage.state === "pending" && "border-primary text-primary",
        )}
      >
        <Icon />
      </span>
      <div className={cn("min-w-0 pt-0.5", !stage.available && "opacity-60")}>
        <div className={cn("text-sm", current ? "font-semibold" : "font-medium")}>{t(`in.stage.${stage.id}`)}</div>
        <div className="text-muted-foreground text-xs">
          {!stage.available
            ? t("in.notAvailable")
            : `${t(`in.state.${stage.state}`)}${stage.state === "done" && stage.at ? ` · ${ago(stage.at, locale)}` : ""}`}
        </div>
        {current && stage.available && (
          <p className="text-muted-foreground mt-1.5 text-xs leading-relaxed">{t(`in.about.${stage.id}`)}</p>
        )}
      </div>
    </li>
  );
}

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
  if (intent.status === "canceled")
    return (
      <Button size="sm" variant="outline" disabled={busy} onClick={() => run("reopen")}>
        <RotateCcw />
        {t("in.reopen")}
      </Button>
    );
  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "ghost"}
      disabled={busy}
      onClick={() => (armed ? run("cancel") : setArmed(true))}
    >
      <Ban />
      {t(armed ? "in.cancelSure" : "in.cancel")}
    </Button>
  );
}

/* ---------- starting one ---------- */

/* opens the new or existing intent, saying which it was */
function arrive(r: { intent: IntentView; existing: boolean }) {
  toast.success(t(r.existing ? "in.existingToast" : "in.createdToast", { id: r.intent.id }));
  navTo(intentPath(r.intent.project, r.intent.ref));
}

/* the project's folder on this machine, where the agent works: null while loading */
function useFolder(project: string | null): boolean | null {
  const { data } = useLive<{ folder: { exists: boolean } | null }>(
    project ? `/api/projects/${project}/settings` : null,
    project,
  );
  return data === undefined ? null : !!data?.folder?.exists;
}

function NoFolder({ project, before }: { project: string; before?: () => void }) {
  return (
    <div className="border-warning/40 bg-warning/10 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
      <FolderCog className="text-warning size-4 shrink-0" />
      <p className="min-w-0 flex-1 basis-56">{t("in.noFolder")}</p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          before?.();
          navTo(`/projects/${project}/settings`);
        }}
      >
        {t("in.setFolder")}
      </Button>
    </div>
  );
}

type NewIntentProps = { projectId?: string; projects?: Project[]; locale: string; onClose: () => void };

function NewIntent({ open, ...props }: NewIntentProps & { open: boolean }) {
  return <AnimatePresence>{open && <NewIntentModal key="new" {...props} />}</AnimatePresence>;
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
                      <span className="min-w-0 flex-1 truncate">{x.title}</span>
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

function NewIntentModal({ projectId, projects, locale, onClose }: NewIntentProps) {
  const [project, setProject] = useState(projectId ?? (projects?.length === 1 ? projects[0]!.id : ""));
  const [from, setFrom] = useState<"idea" | "task">("idea");
  const [task, setTask] = useState("");
  const [idea, setIdea] = useState("");
  const [busy, setBusy] = useState(false);
  const folder = useFolder(project || null);
  const board = useLive<Board>(project ? `/api/projects/${project}/tasks` : null, project).data;
  const ready = !!project && folder === true && (from === "task" ? !!task : !!idea.trim());

  const create = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const r = await api(`/api/projects/${project}/intents`, "POST", from === "task" ? { task } : { idea });
      onClose();
      arrive(r);
    } catch (e) {
      toast.error((e as Error).message);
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
        aria-label={t("in.new")}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 4 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="bg-background relative flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b px-5 py-3">
          <h2 className="text-sm font-semibold">{t("in.new")}</h2>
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
          {project && folder === false && <NoFolder project={project} before={onClose} />}
          {project && (
            <>
              <div>
                <span className={label}>{t("in.startFrom")}</span>
                <div role="radiogroup" aria-label={t("in.startFrom")} className="grid gap-3 sm:grid-cols-2">
                  {(["idea", "task"] as const).map((k) => {
                    const Icon = k === "task" ? ListChecks : Lightbulb;
                    return (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={from === k}
                        onClick={() => setFrom(k)}
                        className={cn(
                          "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-left transition-colors [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
                          from === k ? "border-primary bg-primary/5" : "hover:bg-muted/50",
                        )}
                      >
                        <Icon className={from === k ? "text-primary" : "text-muted-foreground"} />
                        <span>
                          <span className="block text-sm font-medium">{t(`in.origin.${k}`)}</span>
                          <span className="text-muted-foreground block text-xs">{t(`in.originHint.${k}`)}</span>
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
              ) : (
                <div>
                  <span className={label}>{t("in.idea")}</span>
                  <RichEditor autoFocus value={idea} onChange={setIdea} placeholder={t("in.ideaPh")} />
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
            <Zap />
            {t("in.start")}
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  );
}

/* ---------- on a task ---------- */

/* what a task shows of its intent: a link with the stage, or the button that starts one (C4, C5) */
export function TaskIntent({ projectId, taskId, tick }: { projectId: string; taskId: string; tick: unknown }) {
  const loose = projectId.startsWith("_");
  const { data } = useLive<IntentView[]>(loose ? null : `/api/projects/${projectId}/intents`, tick);
  const folder = useFolder(loose ? null : projectId);
  const [busy, setBusy] = useState(false);
  const mine = data?.filter((i) => i.origin.kind === "task" && i.origin.task === taskId) ?? [];
  const intent = mine.find((i) => i.status === "active");
  const start = async () => {
    if (folder === false) {
      toast.warning(t("in.noFolder"), {
        action: { label: t("in.setFolder"), onClick: () => navTo(`/projects/${projectId}/settings`) },
      });
      return;
    }
    setBusy(true);
    try {
      arrive(await api(`/api/projects/${projectId}/intents`, "POST", { task: taskId }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (loose) return <p className="text-muted-foreground px-0 pt-1.5 text-xs">{t("in.looseTask")}</p>;
  if (!data) return null;
  if (!intent)
    return (
      <Button size="sm" variant="outline" disabled={busy || folder === null} onClick={start}>
        <Zap />
        {t("in.startIntent")}
      </Button>
    );
  const path = intentPath(projectId, intent.ref);
  return (
    <a
      href={path}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navTo(path);
      }}
      className="group flex cursor-pointer flex-col items-start gap-1.5 pt-1"
    >
      <span className="group-hover:text-primary inline-flex items-center gap-1 text-sm font-medium transition-colors [&>svg]:size-3.5">
        {t("in.intentN", { id: intent.id })}
        <ArrowRight />
      </span>
      <StateBadge intent={intent} />
    </a>
  );
}
