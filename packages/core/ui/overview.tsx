"use client";
/* A project's Overview: read, not edit. What you resume from (the summary, what is in progress),
   how the tasks stand, what happened lately, and the project's facts, all derived from its files. The pulse text
   is edited from "Edit summary" (a dialog), the tasks in Tasks, the facts in Settings. */
import { t } from "@forge/shared";
import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  FolderOpen,
  GitBranch,
  Hourglass,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Zap,
} from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type IntentView, standing } from "../src/flow/types.ts";
import { type ActivityData, beforeLog, describe, useActivity } from "./activity";
import { STANDINGS } from "./intent-split";
import { NewIntent, RowLink, RowTitle, StateBadge, ago as since, useLive } from "./intents";
import { Markdown } from "./md";
import { noteUrl, openNote } from "./notes";
import {
  type Board,
  CATEGORY_DOT,
  checklist,
  colName,
  dueLabel,
  isDone,
  openTask,
  PRIORITY_CLS,
  type Task,
  taskName,
  taskPath,
} from "./tasks";

type Summary = {
  id: string;
  name: string;
  status: string;
  headline: string;
  summary: string;
  deadline: string | null;
  waitingOn: string | null;
  updated: string | null;
  machine: string | null;
};
type Settings = {
  description: string;
  repos: { name: string; key: string; path: string | null; found: boolean }[];
  folder: { path: string; exists: boolean } | null;
  sync: "full" | "index" | "none";
};
type Section = "overview" | "tasks" | "notes" | "intents" | "settings";
type NoteEntry = { path: string; kind: "note" | "folder"; mtime: number };

const card = "bg-card rounded-2xl border shadow-xs";

async function get(url: string) {
  const env = await fetch(url).then((r) => r.json());
  if (!env.ok) throw new Error(env.error?.message);
  return env.data;
}

function ago(iso: string, locale: string): string {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, "second"],
    [3600, "minute"],
    [86400, "hour"],
    [604800, "day"],
    [2629800, "week"],
    [31557600, "month"],
  ];
  for (let i = 0; i < steps.length; i++) {
    const [limit, unit] = steps[i]!;
    if (Math.abs(s) < limit) {
      const div = i === 0 ? 1 : steps[i - 1]![0];
      return unit === "second" ? t("ov.justNow") : rtf.format(Math.round(s / div), unit);
    }
  }
  return rtf.format(Math.round(s / 31557600), "year");
}

export type Draft = { headline: string; summary: string; model: string; openTasks: number; used?: string[] };

export function ProjectOverview({
  p,
  tick,
  locale,
  onSection,
  onDraft,
}: {
  p: Summary;
  tick: unknown;
  locale: string;
  onSection: (s: Section) => void;
  onDraft: (draft: Draft) => Promise<void>;
}) {
  const [board, setBoard] = useState<Board | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [notes, setNotes] = useState<NoteEntry[] | null>(null);
  useEffect(() => {
    get(`/api/projects/${p.id}/notes`).then(
      (d) => setNotes(d.entries),
      () => setNotes([]),
    );
    get(`/api/projects/${p.id}/tasks`).then(setBoard, () => setBoard({ columns: [], tasks: [] }));
    get(`/api/projects/${p.id}/settings`).then(setSettings, () => setSettings(null));
  }, [p.id, tick]);

  const doneIds = new Set(board?.columns.filter(isDone).map((c) => c.id));
  const tasks = board?.tasks ?? [];
  const open = tasks.filter((x) => !doneIds.has(x.column));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const soonLimit = today.getTime() + 7 * 86_400_000;
  const late = open.filter((x) => x.due && Date.parse(`${x.due}T23:59:59`) < today.getTime());
  const soon = open
    .filter((x) => x.due && !late.includes(x) && Date.parse(`${x.due}T00:00:00`) <= soonLimit)
    .sort((a, b) => a.due!.localeCompare(b.due!));
  const col = (id: string) => board?.columns.find((c) => c.id === id);

  return (
    <div className="grid gap-6 pb-10 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-6">
        <Resume p={p} locale={locale} onDraft={onDraft} />

        <InProgress projectId={p.id} tick={tick} locale={locale} onAll={() => onSection("intents")} />

        {(late.length > 0 || soon.length > 0) && (
          <Panel title={t("ov.deadlines")} icon={<CalendarClock />}>
            <ul className="divide-y">
              {[...late, ...soon].slice(0, 6).map((x) => (
                <TaskRow
                  key={x.id}
                  projectId={p.id}
                  task={x}
                  locale={locale}
                  status={col(x.column) ? colName(col(x.column)!) : ""}
                  dot={col(x.column) ? CATEGORY_DOT[col(x.column)!.category] : ""}
                />
              ))}
            </ul>
          </Panel>
        )}

        <Activity p={p} board={board} notes={notes} locale={locale} />
      </div>

      <aside className="space-y-6">
        <Progress board={board} late={late.length} soon={soon.length} onOpen={() => onSection("tasks")} />
        <Facts p={p} settings={settings} locale={locale} onSettings={() => onSection("settings")} />
        <NotesCard projectId={p.id} notes={notes} locale={locale} onOpen={() => onSection("notes")} />
      </aside>
    </div>
  );
}

/* The intents already on their way, what waits for the user first. A divided one is not listed: its own are the work. */
function InProgress({
  projectId,
  tick,
  locale,
  onAll,
}: {
  projectId: string;
  tick: unknown;
  locale: string;
  onAll: () => void;
}) {
  const { data } = useLive<IntentView[]>(`/api/projects/${projectId}/intents`, tick);
  const [creating, setCreating] = useState(false);
  const left = (data ?? []).filter((i) => i.status === "active" && !i.children && standing(i) !== "done");
  const begun = left
    .filter((i) => i.invalid || i.stages.some((s) => s.state !== "pending"))
    .sort(
      (a, b) =>
        STANDINGS.indexOf(standing(a)) - STANDINGS.indexOf(standing(b)) ||
        Date.parse(b.last.at) - Date.parse(a.last.at),
    );
  return (
    <Panel
      title={t("ov.inProgress")}
      icon={<Zap />}
      action={!!left.length && <LinkBtn onClick={onAll}>{t("ov.seeIntents", { n: left.length })}</LinkBtn>}
    >
      {!data ? null : !begun.length ? (
        <Empty>
          {left.length ? t("ov.noneInProgress", { n: left.length }) : t("ov.noIntents")}{" "}
          {!left.length && <LinkBtn onClick={() => setCreating(true)}>{t("in.startIntent")}</LinkBtn>}
        </Empty>
      ) : (
        <ul className="divide-y">
          {begun.slice(0, 6).map((i) => (
            <li key={i.ref}>
              <RowLink intent={i} className="flex-wrap gap-x-4 gap-y-1 px-5 py-2.5">
                <span className="min-w-0 flex-1 basis-60">
                  <RowTitle intent={i} className="font-medium" />
                  <span className="text-muted-foreground mt-0.5 block truncate text-xs">
                    {i.parent && `${i.parent.title} · `}
                    {since(i.last.at, locale)}
                  </span>
                </span>
                <StateBadge intent={i} quiet />
              </RowLink>
            </li>
          ))}
        </ul>
      )}
      <NewIntent open={creating} projectId={projectId} locale={locale} onClose={() => setCreating(false)} />
    </Panel>
  );
}

/* Ask the configured model for the summary (a headline and a description) from the project and its tasks; the page saves
   it at once, with Undo. The summary is never typed by hand. */
function useDraft(id: string, locale: string, onDraft: (d: Draft) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/projects/${id}/summary/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang: locale.startsWith("pt") ? "pt" : "en" }),
      });
      const env = await r.json();
      if (env.ok) return await onDraft(env.data);
      if (env.error?.code === "not-configured" || env.error?.code === "no-key") {
        return void toast(env.error.code === "no-key" ? t("llm.keyMissing") : t("llm.notConfigured"), {
          action: {
            label: t("llm.configure"),
            onClick: () => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: "/settings" })),
          },
        });
      }
      toast.error(
        env.error?.code === "unreachable"
          ? t("llm.draftUnreachable", { why: env.error.message })
          : t("llm.draftFailed"),
      );
    } catch {
      toast.error(t("llm.draftFailed"));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

function Resume({ p, locale, onDraft }: { p: Summary; locale: string; onDraft: (draft: Draft) => Promise<void> }) {
  const waiting = p.status === "waiting" && p.waitingOn;
  const draft = useDraft(p.id, locale, onDraft);
  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(card, "border-primary/25 bg-primary/[0.03] p-6")}
    >
      <div className="flex items-center justify-between gap-4">
        <div className="text-primary flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase [&>svg]:size-3.5">
          <Sparkles />
          {t("ov.summary")}
        </div>
        <Button
          size="sm"
          variant="outline"
          className="-my-1.5 -mr-2"
          onClick={draft.run}
          disabled={draft.busy}
          title={t("llm.generateHint")}
        >
          {draft.busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
          {draft.busy ? t("llm.generating") : p.headline || p.summary ? t("llm.update") : t("llm.generate")}
        </Button>
      </div>
      {waiting && (
        <div className="bg-info/10 text-info mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium [&>svg]:size-3.5">
          <Hourglass />
          {t("prj.waitingOn")}: {p.waitingOn}
        </div>
      )}
      {p.headline || p.summary ? (
        <>
          {p.headline && (
            <h2 className="mt-2.5 text-xl leading-snug font-semibold tracking-tight text-balance">{p.headline}</h2>
          )}
          {p.summary && (
            <Markdown text={p.summary} className="text-foreground/80 mt-2.5 max-w-3xl text-sm leading-relaxed" />
          )}
        </>
      ) : (
        <p className="text-muted-foreground mt-3 text-sm">{t("ov.noSummary")}</p>
      )}
      <div className="text-muted-foreground mt-5 flex items-center gap-1.5 border-t pt-3 text-xs [&>svg]:size-3.5">
        <Clock />
        {p.updated
          ? t("ov.summaryUpdated", { when: ago(p.updated, locale), machine: p.machine ?? "?" })
          : t("prj.neverUpdated")}
      </div>
    </motion.section>
  );
}

function Panel({
  title,
  icon,
  action,
  children,
}: {
  title: string;
  icon: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className={card}>
      <div className="flex items-center gap-2 px-5 pt-4 pb-3">
        <span className="text-muted-foreground [&>svg]:size-4">{icon}</span>
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="ml-auto">{action}</span>
      </div>
      {children}
    </motion.section>
  );
}

const LinkBtn = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className="text-primary text-sm font-medium hover:underline">
    {children}
  </button>
);
const Empty = ({ children }: { children: ReactNode }) => (
  <p className="text-muted-foreground px-5 pb-5 text-sm">{children}</p>
);

function TaskRow({
  projectId,
  task,
  locale,
  status,
  dot,
}: {
  projectId: string;
  task: Task;
  locale: string;
  status: string;
  dot: string;
}) {
  const due = task.due ? dueLabel(task.due, locale) : null;
  const list = checklist(task.body);
  return (
    <li>
      <a
        href={taskPath(projectId, task.id)}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          openTask(projectId, task.id);
        }}
        className="hover:bg-muted/50 group flex items-center gap-3 px-5 py-2.5 text-sm transition-colors"
      >
        <span className={cn("size-2 shrink-0 rounded-full", dot)} title={status} />
        <span className="group-hover:text-primary min-w-0 flex-1 truncate transition-colors">{taskName(task)}</span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs [&_svg]:size-3.5">
          {list && (
            <span className="inline-flex items-center gap-1">
              <ListChecks />
              {list.done}/{list.total}
            </span>
          )}
          {task.priority && (
            <span className={cn("rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium", PRIORITY_CLS[task.priority])}>
              {t(`tk.pr.${task.priority}`)}
            </span>
          )}
          {due && (
            <span className={cn("inline-flex items-center gap-1", due.late && "text-destructive font-medium")}>
              <CalendarClock />
              {due.text}
            </span>
          )}
          <ChevronRight className="opacity-0 transition-opacity group-hover:opacity-60" />
        </span>
      </a>
    </li>
  );
}

function Progress({
  board,
  late,
  soon,
  onOpen,
}: {
  board: Board | null;
  late: number;
  soon: number;
  onOpen: () => void;
}) {
  if (!board) return <div className={cn(card, "h-40")} />;
  const total = board.tasks.length;
  const done = board.tasks.filter((x) => board.columns.find((c) => c.id === x.column && isDone(c))).length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <Panel
      title={t("tk.tab")}
      icon={<ListChecks />}
      action={<LinkBtn onClick={onOpen}>{total ? t("ov.open") : t("ov.addTasks")}</LinkBtn>}
    >
      <div className="space-y-4 px-5 pb-5">
        {total === 0 ? (
          <p className="text-muted-foreground text-sm">{t("ov.noTasks")}</p>
        ) : (
          <>
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-2xl font-semibold tabular-nums">
                  {done}
                  <span className="text-muted-foreground text-base font-normal">/{total}</span>
                </span>
                <span className="text-muted-foreground text-sm tabular-nums">{pct}%</span>
              </div>
              <div className="bg-muted mt-2 h-2 overflow-hidden rounded-full">
                <motion.div
                  className="bg-success h-full rounded-full"
                  initial={{ width: 0 }}
                  animate={{ width: `${pct}%` }}
                  transition={{ type: "spring", stiffness: 120, damping: 20 }}
                />
              </div>
            </div>
            <ul className="space-y-1.5 text-sm">
              {board.columns.map((c) => {
                const n = board.tasks.filter((x) => x.column === c.id).length;
                return (
                  <li key={c.id} className="flex items-center gap-2">
                    <span className={cn("size-2 rounded-full", CATEGORY_DOT[c.category])} />
                    <span className="flex-1 truncate">{colName(c)}</span>
                    <span className="text-muted-foreground tabular-nums">{n}</span>
                  </li>
                );
              })}
            </ul>
            {(late > 0 || soon > 0) && (
              <div className="flex flex-wrap gap-2 text-xs [&_svg]:size-3.5">
                {late > 0 && (
                  <span className="bg-destructive/10 text-destructive inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium">
                    <AlertTriangle />
                    {t(late === 1 ? "ov.late1" : "ov.late", { n: late })}
                  </span>
                )}
                {soon > 0 && (
                  <span className="bg-warning/15 text-warning inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium">
                    <CalendarClock />
                    {t(soon === 1 ? "ov.soon1" : "ov.soon", { n: soon })}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

const noteTitle = (path: string) => path.split("/").at(-1)!.replace(/\.md$/i, "");
const NoteLink = ({ projectId, path }: { projectId: string; path: string }) => (
  <a
    href={noteUrl(projectId, path)}
    onClick={(e) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      openNote(projectId, path);
    }}
    className="hover:text-primary font-medium underline-offset-2 hover:underline"
  >
    {noteTitle(path)}
  </a>
);

/* the project's notes, most recently changed first; a click opens the note in the quick-view modal */
function NotesCard({
  projectId,
  notes,
  locale,
  onOpen,
}: {
  projectId: string;
  notes: NoteEntry[] | null;
  locale: string;
  onOpen: () => void;
}) {
  const list = (notes ?? []).filter((n) => n.kind === "note").sort((a, z) => z.mtime - a.mtime);
  return (
    <Panel
      title={t("ov.notes")}
      icon={<BookOpen />}
      action={
        notes && (
          <LinkBtn onClick={onOpen}>{list.length ? t("ov.notesAll", { n: list.length }) : t("ov.notesOpen")}</LinkBtn>
        )
      }
    >
      {!notes ? null : list.length === 0 ? (
        <Empty>{t("ov.noNotes")}</Empty>
      ) : (
        <ul className="pb-2">
          {list.slice(0, 5).map((n) => {
            const folder = n.path.split("/").slice(0, -1).join(" / ");
            return (
              <li key={n.path}>
                <a
                  href={noteUrl(projectId, n.path)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    openNote(projectId, n.path);
                  }}
                  className="hover:bg-muted/50 group flex items-start gap-3 px-5 py-2 text-sm transition-colors"
                >
                  <FileText className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="group-hover:text-primary block truncate transition-colors">
                      {noteTitle(n.path)}
                    </span>
                    {folder && <span className="text-muted-foreground block truncate text-xs">{folder}</span>}
                  </span>
                  <span className="text-muted-foreground shrink-0 pt-0.5 text-xs">
                    {ago(new Date(n.mtime).toISOString(), locale)}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/* What happened lately, from the files' own timestamps: tasks created, tasks changed (with where they are now),
   notes edited and the summary updated. Sessions join when they exist. */
function Activity({
  p,
  board,
  notes,
  locale,
}: {
  p: Summary;
  board: Board | null;
  notes: NoteEntry[] | null;
  locale: string;
}) {
  const log = useActivity<ActivityData & { since: string | null }>(`/api/projects/${p.id}/activity?limit=40`);
  if (!board) return null;
  type Ev = { at: string; icon: ReactNode; text: ReactNode };
  const evs: Ev[] = [];
  /* the log first; what happened before it started is still read from the files' dates */
  const since = log?.since ?? null;
  const taskIds = new Set(board.tasks.map((x) => x.id));
  const notePaths = new Set((notes ?? []).map((n) => n.path));
  for (const ev of log?.events ?? []) {
    const d = describe(ev, {
      columns: board.columns,
      taskExists: (id) => taskIds.has(id),
      noteExists: notes ? (path) => notePaths.has(path) : undefined,
    });
    evs.push({ at: ev.at, icon: d.icon, text: d.text });
  }
  const old = (at: string) => beforeLog(at, since);
  if (p.updated && old(p.updated))
    evs.push({ at: p.updated, icon: <Pencil />, text: t("ov.ev.summary", { machine: p.machine ?? "?" }) });
  for (const x of board.tasks) {
    const c = board.columns.find((k) => k.id === x.column);
    if (x.created && old(x.created))
      evs.push({
        at: x.created,
        icon: <Plus />,
        text: (
          <>
            {t("ov.ev.created")} &ldquo;
            <TaskLink projectId={p.id} task={x} />
            &rdquo;
          </>
        ),
      });
    if (x.updated && x.created && old(x.updated) && Date.parse(x.updated) - Date.parse(x.created) > 60_000) {
      evs.push({
        at: x.updated,
        icon: c && isDone(c) ? <CheckCircle2 className="text-success" /> : <RefreshCw />,
        text: (
          <>
            {t("ov.ev.updated")} &ldquo;
            <TaskLink projectId={p.id} task={x} />
            &rdquo;{c ? <span className="text-muted-foreground"> · {colName(c)}</span> : null}
          </>
        ),
      });
    }
  }
  for (const n of notes ?? []) {
    if (n.kind === "note" && old(new Date(n.mtime).toISOString()))
      evs.push({
        at: new Date(n.mtime).toISOString(),
        icon: <FileText />,
        text: (
          <>
            {t("ov.ev.note")} &ldquo;
            <NoteLink projectId={p.id} path={n.path} />
            &rdquo;
          </>
        ),
      });
  }
  evs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <Panel title={t("ov.activity")} icon={<Clock />}>
      {evs.length === 0 ? (
        <Empty>{t("ov.noActivity")}</Empty>
      ) : (
        <ol className="relative space-y-3 px-5 pb-5">
          <span className="bg-border absolute top-2 bottom-7 left-[1.94rem] w-px" />
          {evs.slice(0, 12).map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a timeline of past events, rebuilt whole on each change
            <li key={i} className="relative flex items-start gap-3 text-sm">
              <span className="bg-card text-muted-foreground relative grid size-6 shrink-0 place-items-center rounded-full border [&>svg]:size-3">
                {e.icon}
              </span>
              <span className="min-w-0 flex-1 pt-0.5">{e.text}</span>
              <span className="text-muted-foreground shrink-0 pt-0.5 text-xs">{ago(e.at, locale)}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function Facts({
  p,
  settings,
  locale,
  onSettings,
}: {
  p: Summary;
  settings: Settings | null;
  locale: string;
  onSettings: () => void;
}) {
  const row = (label: string, value: ReactNode) => (
    <div className="flex items-start justify-between gap-3 py-1.5 text-sm">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="min-w-0 text-right">{value}</span>
    </div>
  );
  return (
    <Panel title={t("ov.facts")} icon={<FolderOpen />} action={<LinkBtn onClick={onSettings}>{t("ov.edit")}</LinkBtn>}>
      <div className="divide-y px-5 pb-4">
        {row(
          t("prj.deadline"),
          p.deadline ? (
            new Date(`${p.deadline}T12:00:00`).toLocaleDateString(locale, {
              day: "numeric",
              month: "short",
              year: "numeric",
            })
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        )}
        {settings && row(t("ps.sync"), t(`ps.sync.${settings.sync}`))}
        {settings &&
          row(
            t("ps.folder"),
            settings.folder ? (
              <span className={cn("font-mono text-xs break-all", !settings.folder.exists && "text-warning")}>
                {settings.folder.path}
              </span>
            ) : (
              <span className="text-muted-foreground">—</span>
            ),
          )}
        {settings && (
          <div className="py-2 text-sm">
            <div className="text-muted-foreground mb-1.5">{t("ps.repoList")}</div>
            {settings.repos.length === 0 ? (
              <span className="text-muted-foreground text-xs">{t("ov.noRepos")}</span>
            ) : (
              <ul className="space-y-1">
                {settings.repos.map((r) => (
                  <li key={r.key} className="flex items-center gap-2 text-xs">
                    <GitBranch className="text-muted-foreground size-3.5 shrink-0" />
                    <span className="font-medium">{r.name}</span>
                    <span
                      className={cn(
                        "ml-auto size-1.5 shrink-0 rounded-full",
                        r.path ? (r.found ? "bg-success" : "bg-warning") : "bg-muted-foreground/30",
                      )}
                      title={r.path ?? t("ps.notCloned")}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

const TaskLink = ({ projectId, task }: { projectId: string; task: Task }) => (
  <a
    href={taskPath(projectId, task.id)}
    onClick={(e) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      openTask(projectId, task.id);
    }}
    className="hover:text-primary font-medium underline-offset-2 hover:underline"
  >
    {taskName(task)}
  </a>
);
