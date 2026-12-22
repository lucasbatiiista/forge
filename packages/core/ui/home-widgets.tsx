"use client";
/* The Home's widgets built on what projects have today: their tasks (statuses, priority, due dates, checklists,
   comments), image, description, summary and order. One hook loads it (`useHomeData`), live with the Home data;
   each widget renders only its content (the Home wraps it in its panel). */
import { t } from "@forge/shared";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  FileText,
  FileWarning,
  ListChecks,
  Loader2,
  MessageSquare,
  NotebookPen,
  Pencil,
  Plus,
  RefreshCw,
  Snowflake,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { IntentView } from "../src/flow/types.ts";
import { type ActivityEvent, beforeLog, describe } from "./activity";
import { openNote } from "./notes";
import {
  isGeneral,
  type Project,
  ProjectImage,
  STATUS_DOT,
  StatusMenu,
  useActions,
  useLooseProjects,
  useProjects,
} from "./projects";
import { RichEditor } from "./rich-editor";
import { type Board, checklist, dueLabel, openTask, PRIORITY_CLS, type Task } from "./tasks";

type HomeNotes = {
  notes: { project: string; path: string; mtime: number; snippet: string }[];
  counts: Record<string, number>;
};
type HomeTasks = {
  boards: Record<string, Board>;
  comments: { project: string; task: string; author: string; machine: string; created: string }[];
};
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;
const DAY = 86_400_000;

const go = (path: string) => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));
const today = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const dayOf = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y!, m! - 1, d!).getTime();
};

function agoText(iso: string, locale: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (s < 60) return rtf.format(0, "second");
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < DAY / 1000) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / (DAY / 1000)), "day");
}

export function useHomeData(tick: unknown, lang?: string) {
  const { data, load } = useProjects(tick);
  const [tasks, setTasks] = useState<HomeTasks | null>(null);
  const loadTasks = () =>
    fetch("/api/home/tasks")
      .then((r) => r.json())
      .then((j) => j.ok && setTasks(j.data))
      .catch(() => {});
  const [notes, setNotes] = useState<HomeNotes | null>(null);
  const loadNotes = () =>
    fetch("/api/home/notes")
      .then((r) => r.json())
      .then((j) => j.ok && setNotes(j.data))
      .catch(() => {});
  const [activity, setActivity] = useState<{ events: ActivityEvent[]; since: Record<string, string> } | null>(null);
  const loadActivity = () =>
    fetch("/api/home/activity?limit=80")
      .then((r) => r.json())
      .then((j) => j.ok && setActivity(j.data))
      .catch(() => {});
  useEffect(() => {
    loadTasks();
    loadNotes();
    loadActivity();
  }, [tick]);
  const [intents, setIntents] = useState<IntentView[]>([]);
  useEffect(() => {
    fetch("/api/home/intents")
      .then((r) => r.json())
      .then((j) => j.ok && setIntents(j.data))
      .catch(() => {});
  }, [tick]);
  const actions = useActions(data, load);

  const loose = useLooseProjects();
  const derived = useMemo(() => {
    if (!data) return null;
    const rank = new Map(data.order.map((id, i) => [id, i]));
    const projects = data.projects
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (rank.get(a.p.id) ?? 1e6 + a.i) - (rank.get(b.p.id) ?? 1e6 + b.i))
      .map((x) => x.p);
    const byId = new Map(projects.map((p) => [p.id, p]));
    for (const g of loose) byId.set(g.id, g);
    const live = projects.filter((p) => p.status !== "archived");
    const taskScopes = [...loose, ...live];
    const boards = tasks?.boards ?? {};
    /* a task without a status is open, but neither to do nor in progress */
    const cat = (pid: string, task: Task): string =>
      task.column ? (boards[pid]?.columns.find((c) => c.id === task.column)?.category ?? "todo") : "none";
    const horizon = data.limits.deadlineHorizonDays;
    const t0 = today();

    /* tasks being worked on, across standalone tasks and projects in motion */
    const doing = taskScopes
      .filter((p) => isGeneral(p.id) || p.status === "active" || p.status === "waiting")
      .flatMap((p) => (boards[p.id]?.tasks ?? []).filter((x) => cat(p.id, x) === "doing").map((task) => ({ p, task })))
      .sort(
        (a, b) =>
          PRIORITY_RANK[a.task.priority ?? "low"] +
            (a.task.priority ? 0 : 1) -
            (PRIORITY_RANK[b.task.priority ?? "low"] + (b.task.priority ? 0 : 1)) ||
          Date.parse(b.task.updated) - Date.parse(a.task.updated),
      );

    /* dates: open tasks with a due date (standalone or in projects) and project deadlines, late first */
    type Dated = { key: string; date: string; late: boolean; p: Project; task?: Task };
    const dated: Dated[] = [];
    for (const p of taskScopes) {
      if (!isGeneral(p.id) && p.status === "planned") continue;
      for (const task of boards[p.id]?.tasks ?? []) {
        if (!task.due || cat(p.id, task) === "done") continue;
        const d = dayOf(task.due);
        if (d - t0 <= horizon * DAY) dated.push({ key: `${p.id}/${task.id}`, date: task.due, late: d < t0, p, task });
      }
      if (!isGeneral(p.id) && p.deadline) {
        const d = dayOf(p.deadline);
        if (d - t0 <= horizon * DAY) dated.push({ key: p.id, date: p.deadline, late: d < t0, p });
      }
    }
    dated.sort((a, b) => dayOf(a.date) - dayOf(b.date));

    /* what asks for action, with the reason */
    type Need = {
      key: string;
      p: Project;
      icon: ReactNode;
      text: string;
      path: string;
      tone: "warning" | "destructive";
    };
    const needs: Need[] = [];
    /* intents waiting for the user come first: work is stopped until they answer */
    for (const i of intents) {
      const p = i.needsYou ? byId.get(i.project) : undefined;
      if (!p) continue;
      needs.push({
        key: `${p.id}/intent/${i.ref}`,
        p,
        icon: <Zap />,
        text: `${i.id} ${i.title} · ${t(i.stage.state === "blocked" ? "in.state.blocked" : `in.waits.${i.stage.waitingFor ?? "prd"}`)}`,
        path: `/projects/${p.id}/intents/${i.ref}`,
        tone: i.stage.state === "blocked" ? "destructive" : "warning",
      });
    }
    for (const p of live) {
      for (const s of p.signals) {
        if (s.kind === "cooling")
          needs.push({
            key: `${p.id}/cool`,
            p,
            icon: <Snowflake />,
            text: t("hw.cooling", { days: s.days }),
            path: `/projects/${p.id}`,
            tone: "warning",
          });
        else if (s.kind === "overdue")
          needs.push({
            key: `${p.id}/over`,
            p,
            icon: <CalendarClock />,
            text: t("hw.overdue"),
            path: `/projects/${p.id}/settings`,
            tone: "destructive",
          });
        else if (s.kind === "invalid-pulse")
          needs.push({
            key: `${p.id}/inv`,
            p,
            icon: <FileWarning />,
            text: t("hw.invalid"),
            path: `/projects/${p.id}`,
            tone: "destructive",
          });
      }
      if (p.status === "planned" || p.status === "paused") continue;
      const late = (boards[p.id]?.tasks ?? []).filter(
        (x) => x.due && cat(p.id, x) !== "done" && dayOf(x.due) < t0,
      ).length;
      if (late)
        needs.push({
          key: `${p.id}/late`,
          p,
          icon: <AlertTriangle />,
          text: late === 1 ? t("hw.lateOne") : t("hw.late", { n: late }),
          path: `/projects/${p.id}/tasks`,
          tone: "destructive",
        });
      const lastTask = Math.max(0, ...(boards[p.id]?.tasks ?? []).map((x) => Date.parse(x.updated) || 0));
      const summaryAt = p.updated ? Date.parse(p.updated) : 0;
      if (p.status === "active" && lastTask && lastTask - summaryAt > DAY)
        needs.push({
          key: `${p.id}/stale`,
          p,
          icon: <RefreshCw />,
          text: p.headline ? t("hw.stale") : t("hw.noSummary"),
          path: `/projects/${p.id}`,
          tone: "warning",
        });
    }

    /* one timeline across projects and standalone items: tasks created and updated, comments, summaries */
    type Ev = {
      key: string;
      at: string;
      p: Project;
      icon: ReactNode;
      text: ReactNode;
      path: string;
      onOpen?: () => void;
    };
    const evs: Ev[] = [];
    /* the activity log first (src/projects/activity.ts); before each scope's log started, the files' dates */
    const since = activity?.since ?? {};
    const old = (pid: string, at: string) => beforeLog(at, since[pid]);
    const inView = new Set(taskScopes.map((p) => p.id));
    (activity?.events ?? []).forEach((ev, i) => {
      const p = byId.get(ev.scope);
      if (!p || !inView.has(ev.scope)) return;
      const ids = new Set((boards[ev.scope]?.tasks ?? []).map((x) => x.id));
      const d = describe(ev, {
        columns: boards[ev.scope]?.columns,
        taskExists: boards[ev.scope] ? (id) => ids.has(id) : undefined,
        projectName: (id) => byId.get(id)?.name ?? id,
        plain: true,
      });
      evs.push({
        key: `log/${ev.scope}/${ev.at}/${i}`,
        at: ev.at,
        p,
        icon: d.icon,
        text: d.text,
        path: d.open ? "" : `/projects/${p.id}`,
        onOpen: d.open,
      });
    });
    for (const p of taskScopes) {
      if (!isGeneral(p.id) && p.updated && p.headline && old(p.id, p.updated))
        evs.push({
          key: `${p.id}/sum`,
          at: p.updated,
          p,
          icon: <Pencil />,
          text: t("hw.ev.summary"),
          path: `/projects/${p.id}`,
        });
      for (const task of boards[p.id]?.tasks ?? []) {
        const onOpen = () => openTask(p.id, task.id);
        if (task.created && old(p.id, task.created))
          evs.push({
            key: `${p.id}/${task.id}/c`,
            at: task.created,
            p,
            icon: <Plus />,
            text: (
              <>
                {t("hw.ev.created")} &ldquo;<b className="font-medium">{task.title}</b>&rdquo;
              </>
            ),
            path: "",
            onOpen,
          });
        if (
          task.updated &&
          task.created &&
          old(p.id, task.updated) &&
          Date.parse(task.updated) - Date.parse(task.created) > 60_000
        ) {
          const done = cat(p.id, task) === "done";
          evs.push({
            key: `${p.id}/${task.id}/u`,
            at: task.updated,
            p,
            icon: done ? <CheckCircle2 className="text-success" /> : <RefreshCw />,
            text: (
              <>
                {done ? t("hw.ev.done") : t("hw.ev.updated")} &ldquo;<b className="font-medium">{task.title}</b>&rdquo;
              </>
            ),
            path: "",
            onOpen,
          });
        }
      }
    }
    for (const c of tasks?.comments ?? []) {
      const p = byId.get(c.project);
      const task = boards[c.project]?.tasks.find((x) => x.id === c.task);
      if (!p || !task || p.status === "archived" || !old(c.project, c.created)) continue;
      evs.push({
        key: `${c.project}/${c.task}/${c.created}`,
        at: c.created,
        p,
        icon: <MessageSquare />,
        text: (
          <>
            {t("hw.ev.comment", { who: c.author })} &ldquo;<b className="font-medium">{task.title}</b>&rdquo;
          </>
        ),
        path: "",
        onOpen: () => openTask(p.id, task.id),
      });
    }
    evs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

    /* notes across projects: the ones changed last, and how many each project has */
    const recentNotes = (notes?.notes ?? []).flatMap((n) => {
      const p = byId.get(n.project);
      return p && p.status !== "archived" ? [{ ...n, p }] : [];
    });
    for (const n of recentNotes.slice(0, 20)) {
      if (!old(n.project, new Date(n.mtime).toISOString())) continue;
      evs.push({
        key: `${n.project}/note/${n.path}`,
        at: new Date(n.mtime).toISOString(),
        p: n.p,
        icon: <FileText />,
        text: (
          <>
            {t("hw.ev.note")} &ldquo;<b className="font-medium">{n.path.split("/").at(-1)!.replace(/\.md$/i, "")}</b>
            &rdquo;
          </>
        ),
        path: "",
        onOpen: () => openNote(n.project, n.path),
      });
    }
    evs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    /* where each active project was left: its latest event, and the task to pick up (in progress first, else the next to do) */
    const PR = { high: 0, medium: 1, low: 2 } as Record<string, number>;
    const resume = live
      .filter((p) => p.status === "active")
      .map((p) => {
        /* a change to the project itself (description, image, status) has no event of its own: say so rather than "nothing" */
        const last: Ev | null =
          evs.find((e) => e.p.id === p.id) ??
          (p.updated
            ? {
                key: `${p.id}/proj`,
                at: p.updated,
                p,
                icon: <Pencil />,
                text: t("hw.ev.project"),
                path: `/projects/${p.id}`,
              }
            : null);
        const open = (boards[p.id]?.tasks ?? []).filter((x) => cat(p.id, x) !== "done");
        const doingT = open
          .filter((x) => cat(p.id, x) === "doing")
          .sort((a, z) => Date.parse(z.updated) - Date.parse(a.updated))[0];
        const todoT = open
          .filter((x) => cat(p.id, x) === "todo")
          .sort((a, z) => (PR[a.priority ?? ""] ?? 3) - (PR[z.priority ?? ""] ?? 3) || a.order - z.order)[0];
        const at = last?.at ?? p.updated ?? "";
        return { p, last, at, next: doingT ?? todoT ?? null, nextDoing: !!doingT, open: open.length };
      })
      .sort((a, z) => (Date.parse(z.at) || 0) - (Date.parse(a.at) || 0));

    const noteCounts = notes?.counts ?? {};

    return {
      projects,
      live,
      taskScopes,
      boards,
      cat,
      doing,
      dated,
      needs,
      evs: evs.slice(0, 30),
      resume,
      horizon,
      recentNotes,
      noteCounts,
    };
  }, [data, intents, tasks, notes, activity, lang, loose]);

  return {
    data,
    d: derived,
    actions,
    reloadNotes: loadNotes,
    waitingIntents: intents.filter((i) => i.needsYou).length,
  };
}

type Home = ReturnType<typeof useHomeData>;
const rowCls =
  "hover:bg-muted/60 group -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-lg px-2 text-left transition-colors";
const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-sm">{children}</p>;

/* ---------- Continue where you left off: one row per active project ---------- */

export function ContinueWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.resume.length) return <Empty>{t("hw.noActive")}</Empty>;
  const itemCls =
    "hover:bg-muted/60 group flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left transition-colors";
  return (
    <ul className="space-y-3">
      {d.resume.map(({ p, last, at, next, nextDoing, open }) => (
        <li
          key={p.id}
          className="border-border/70 bg-background/40 divide-border/50 overflow-hidden rounded-xl border divide-y"
        >
          {/* unified 3-row card: every row shares the same size-7 left icon column, text left edge and hover/chevron rhythm */}
          <button type="button" onClick={() => go(`/projects/${p.id}`)} className={cn(itemCls, "py-2.5")}>
            <ProjectImage p={p} className="size-7 shrink-0 rounded-lg text-[0.65rem]" />
            <span className="group-hover:text-primary min-w-0 flex-1 truncate text-sm font-semibold transition-colors">
              {p.name}
            </span>
            {at && <span className="text-muted-foreground shrink-0 text-xs">{agoText(at, locale)}</span>}
            <ChevronRight className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-70" />
          </button>

          {last ? (
            <button type="button" onClick={() => (last.onOpen ? last.onOpen() : go(last.path))} className={itemCls}>
              <span className="bg-muted/70 text-muted-foreground grid size-7 shrink-0 place-items-center rounded-lg [&>svg]:size-3.5">
                {last.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="group-hover:text-primary block truncate text-xs transition-colors [&_b]:font-medium">
                  {last.text}
                </span>
                <span className="text-muted-foreground block truncate text-[0.7rem]">{t("hw.lastActivity")}</span>
              </span>
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-70" />
            </button>
          ) : (
            <div className="flex items-center gap-2.5 px-3 py-2">
              <span className="bg-muted/50 text-muted-foreground/70 grid size-7 shrink-0 place-items-center rounded-lg">
                <Pencil className="size-3.5" />
              </span>
              <span className="text-muted-foreground truncate text-xs">{t("hw.noActivityYet")}</span>
            </div>
          )}

          {next ? (
            <button type="button" onClick={() => openTask(p.id, next.id)} className={itemCls}>
              <span
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-lg",
                  nextDoing ? "bg-info/15 text-info" : "bg-muted/70 text-muted-foreground",
                )}
              >
                <ListChecks className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="group-hover:text-primary block truncate text-xs font-medium transition-colors">
                  {next.title}
                </span>
                <span className="text-muted-foreground flex items-center gap-1.5 truncate text-[0.7rem]">
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", nextDoing ? "bg-info" : "bg-muted-foreground/50")}
                  />
                  <span className="truncate">
                    {nextDoing ? t("hw.inProgress") : t("hw.nextTodo")}
                    {open > 1 ? ` · ${t("hw.moreOpen", { n: open - 1 })}` : ""}
                  </span>
                </span>
              </span>
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-70" />
            </button>
          ) : (
            <div className="flex items-center gap-2.5 px-3 py-2">
              <span className="bg-muted/50 text-muted-foreground/70 grid size-7 shrink-0 place-items-center rounded-lg">
                <ListChecks className="size-3.5" />
              </span>
              <span className="text-muted-foreground truncate text-xs">{t("hw.noOpenTasks")}</span>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ---------- In progress: the tasks being worked on, across projects ---------- */

function TaskLine({ p, task, locale, extra }: { p: Project; task: Task; locale: string; extra?: ReactNode }) {
  const due = task.due ? dueLabel(task.due, locale) : null;
  const list = checklist(task.body);
  return (
    <button type="button" onClick={() => openTask(p.id, task.id)} className={cn(rowCls, "py-2")}>
      <ProjectImage p={p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
      <span className="min-w-0 flex-1">
        <span className="group-hover:text-primary block truncate text-sm transition-colors">{task.title}</span>
        <span className="text-muted-foreground block truncate text-xs">{p.name}</span>
      </span>
      <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs [&_svg]:size-3.5">
        {extra}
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
      </span>
    </button>
  );
}

export function DoingWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.doing.length) return <Empty>{t("hw.noDoing")}</Empty>;
  return (
    <div className="-my-1">
      {d.doing.map(({ p, task }) => (
        <TaskLine key={`${p.id}/${task.id}`} p={p} task={task} locale={locale} />
      ))}
    </div>
  );
}

/* ---------- Deadlines: tasks and projects, late first ---------- */

export function DeadlinesWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.dated.length) return <Empty>{t("none.due", { days: d.horizon })}</Empty>;
  return (
    <div className="-my-1">
      {d.dated.map((x) => {
        const date = new Date(dayOf(x.date)).toLocaleDateString(locale, { month: "short", day: "numeric" });
        const chip = (
          // biome-ignore lint/correctness/useJsxKeyInIterable: rendered inside the keyed element below, not as a list item
          <span
            className={cn(
              "w-16 shrink-0 whitespace-nowrap rounded-md py-1 text-center text-xs font-medium tabular-nums",
              x.late ? "bg-destructive/10 text-destructive" : "bg-muted",
            )}
          >
            {date}
          </span>
        );
        return x.task ? (
          <div key={x.key} className="flex items-center gap-3">
            {chip}
            <div className="min-w-0 flex-1">
              <TaskLine p={x.p} task={{ ...x.task, due: null }} locale={locale} />
            </div>
          </div>
        ) : (
          <div key={x.key} className="flex items-center gap-3">
            {chip}
            <button
              type="button"
              onClick={() => go(`/projects/${x.p.id}`)}
              className={cn(rowCls, "min-w-0 flex-1 py-2")}
            >
              <ProjectImage p={x.p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
              <span className="min-w-0 flex-1">
                <span className="group-hover:text-primary block truncate text-sm transition-colors">
                  {t("hw.projectDeadline")}
                </span>
                <span className="text-muted-foreground block truncate text-xs">{x.p.name}</span>
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Needs attention: the list, with the reason and where to act ---------- */

export function AttentionWidget({ home }: { home: Home }) {
  const { d } = home;
  if (!d) return null;
  if (!d.needs.length) {
    const checks = [
      { icon: <CalendarClock />, title: t("hw.watch.lateTitle"), text: t("hw.watch.late") },
      { icon: <Snowflake />, title: t("hw.watch.coolingTitle"), text: t("hw.watch.cooling") },
      { icon: <RefreshCw />, title: t("hw.watch.staleTitle"), text: t("hw.watch.stale") },
      { icon: <FileWarning />, title: t("hw.watch.invalidTitle"), text: t("hw.watch.invalid") },
    ];
    return (
      <div className="space-y-2.5">
        <div className="border-success/25 bg-success/[0.06] flex items-center gap-2.5 rounded-xl border px-3 py-2.5">
          <span className="bg-success/15 text-success grid size-7 shrink-0 place-items-center rounded-lg">
            <CheckCircle2 className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold">{t("hw.allGood")}</p>
            <p className="text-muted-foreground truncate text-[0.7rem]">{t("hw.allGoodLead")}</p>
          </div>
        </div>
        <ul className="grid grid-cols-1 gap-2.5 @md:grid-cols-2">
          {checks.map((c) => (
            <li
              key={c.title}
              className="border-border/60 bg-muted/25 flex items-center gap-2.5 rounded-xl border px-3 py-2.5"
            >
              <span className="border-border/60 bg-background/80 text-muted-foreground grid size-7 shrink-0 place-items-center rounded-lg border [&>svg]:size-3.5">
                {c.icon}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium">{c.title}</p>
                <p className="text-muted-foreground truncate text-[0.7rem]">{c.text}</p>
              </div>
              <span className="bg-success/75 size-1.5 shrink-0 rounded-full" aria-hidden="true" />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="-my-1">
      {d.needs.map((n) => (
        <button key={n.key} type="button" onClick={() => go(n.path)} className={cn(rowCls, "py-2")}>
          <ProjectImage p={n.p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
          <span className="min-w-0 flex-1">
            <span className="group-hover:text-primary block truncate text-sm transition-colors">{n.p.name}</span>
            <span
              className={cn(
                "flex items-center gap-1 truncate text-xs [&>svg]:size-3",
                n.tone === "destructive" ? "text-destructive" : "text-warning",
              )}
            >
              {n.icon}
              {n.text}
            </span>
          </span>
          <ChevronRight className="text-muted-foreground size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
        </button>
      ))}
    </div>
  );
}

/* ---------- Recent activity, across projects ---------- */

export function ActivityWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.evs.length) return <Empty>{t("ov.noActivity")}</Empty>;
  return (
    <ol className="relative -my-1">
      {d.evs.map((e) => (
        <li key={e.key}>
          <button
            type="button"
            onClick={() => (e.onOpen ? e.onOpen() : go(e.path))}
            className={cn(rowCls, "items-start py-2")}
          >
            <span className="bg-card text-muted-foreground mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border [&>svg]:size-3">
              {e.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-sm">{e.text}</span>
              <span className="text-muted-foreground block truncate text-xs">
                {e.p.name} · {agoText(e.at, locale)}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/* ---------- Planned: the next candidates, startable from here ---------- */

export function PlannedWidget({ home }: { home: Home }) {
  const { d, actions } = home;
  if (!d) return null;
  const planned = d.live.filter((p) => p.status === "planned");
  return (
    <>
      {!planned.length ? (
        <Empty>{t("hw.noPlanned")}</Empty>
      ) : (
        <div className="-my-1">
          {planned.map((p) => (
            <div key={p.id} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => go(`/projects/${p.id}`)}
                className={cn(rowCls, "min-w-0 flex-1 py-2")}
              >
                <ProjectImage p={p} className="size-8 shrink-0 text-xs" />
                <span className="min-w-0 flex-1">
                  <span className="group-hover:text-primary block truncate text-sm font-medium transition-colors">
                    {p.name}
                  </span>
                  <span className="text-muted-foreground block truncate text-xs">
                    {p.description || t("prj.noDescription")}
                  </span>
                </span>
              </button>
              <StatusMenu p={p} align="end" onChange={(s, w) => actions.change(p, s, w)} />
            </div>
          ))}
        </div>
      )}
      {actions.wipNode}
    </>
  );
}

/* the numbers on top */
export function homeStats(home: Home) {
  const { d } = home;
  if (!d) return null;
  const late = d.dated.filter((x) => x.late).length;
  return {
    doing: d.doing.length,
    doingProjects: new Set(d.doing.filter((x) => !isGeneral(x.p.id)).map((x) => x.p.id)).size,
    dates: d.dated.length,
    late,
  };
}

/* ---------- Projects: every project at hand, with a way straight to its tasks or notes ---------- */

const STATUS_RANK = { active: 0, waiting: 1, planned: 2, paused: 3, archived: 4 } as const;

export function ProjectsWidget({ home }: { home: Home }) {
  const { d } = home;
  if (!d) return null;
  if (!d.live.length) return <Empty>{t("hw.noProjects")}</Empty>;
  const list = [...d.live].sort((a, z) => STATUS_RANK[a.status] - STATUS_RANK[z.status]);
  return (
    <ul className="-my-1">
      {list.map((p) => {
        const notes = d.noteCounts[p.id] ?? 0;
        return (
          <li key={p.id} className="group/p relative">
            <button type="button" onClick={() => go(`/projects/${p.id}`)} className={cn(rowCls, "py-2 pr-20")}>
              <ProjectImage p={p} className="size-8 shrink-0 rounded-lg text-[0.7rem]" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="group-hover:text-primary truncate text-sm font-medium transition-colors">
                    {p.name}
                  </span>
                  <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[0.7rem]">
                    <span className={cn("size-1.5 rounded-full", STATUS_DOT[p.status])} />
                    {t(`prj.st.${p.status}`)}
                  </span>
                </span>
                <span className="text-muted-foreground block truncate text-xs">
                  {p.tasksOpen
                    ? t(p.tasksOpen === 1 ? "hw.openOne" : "hw.openN", { n: p.tasksOpen })
                    : t("hw.noOpenTasks")}{" "}
                  · {t(notes === 1 ? "hw.notesOne" : "hw.notesN", { n: notes })}
                </span>
              </span>
            </button>
            {/* straight to the project's tasks or notes */}
            <span className="absolute top-1/2 right-0 flex -translate-y-1/2 gap-0.5 opacity-0 transition-opacity group-hover/p:opacity-100 focus-within:opacity-100">
              <Button
                size="icon-sm"
                variant="ghost"
                title={t("tk.tab")}
                aria-label={`${p.name} · ${t("tk.tab")}`}
                onClick={() => go(`/projects/${p.id}/tasks`)}
              >
                <ListChecks />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                title={t("nt.tab")}
                aria-label={`${p.name} · ${t("nt.tab")}`}
                onClick={() => go(`/projects/${p.id}/notes`)}
              >
                <NotebookPen />
              </Button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- Quick note: write it down now, sort it later ---------- */

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused in note names on purpose
const NAME_BAD = /[<>:"|?*\\/\u0000-\u001f]/g;
/* the note's name: the title typed, else its first line, else the date and time */
function quickName(title: string, md: string, locale: string): string {
  const first =
    md
      .split("\n")
      .map((l) =>
        l
          .replace(/^(#{1,6}|[-*+]|\d+\.|>)\s+/, "")
          .replace(/^\[[ x]\]\s+/i, "")
          .replace(/[*_`~]|\\/g, "")
          .trim(),
      )
      .find(Boolean) ?? "";
  let name = (title.trim() || first)
    .replace(NAME_BAD, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 60)
    .replace(/[. ]+$/, "");
  if (!name)
    name = t("hw.qn.dated", {
      when: new Date()
        .toLocaleString(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
        .replace(/[/:]/g, "-"),
    });
  return name;
}

export function QuickNoteWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  const loose = useLooseProjects();
  const [project, setProject] = useState(() =>
    typeof window === "undefined" ? "" : (localStorage.getItem("forge-quick-note-project") ?? ""),
  );
  const title = "";
  const [body, setBody] = useState("");
  const [round, setRound] = useState(0); // remounts the editor after a save
  const [busy, setBusy] = useState(false);
  if (!d) return null;
  const choices = [...loose, ...d.live.filter((p) => p.status !== "archived")];
  const pid = choices.some((p) => p.id === project) ? project : loose[0]!.id;
  const empty = !title.trim() && !body.trim();

  const save = async () => {
    if (empty || busy) return;
    setBusy(true);
    const base = quickName(title, body, locale);
    try {
      for (let i = 1; i < 50; i++) {
        const path = `${i === 1 ? base : `${base} ${i}`}.md`;
        const r = await fetch(`/api/projects/${pid}/notes/file`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, body }),
        });
        const env = await r.json();
        if (env.ok) {
          const name = choices.find((p) => p.id === pid)?.name ?? pid;
          toast(t("hw.qn.saved", { project: name }), {
            action: { label: t("hw.qn.open"), onClick: () => openNote(pid, path) },
          });
          setBody("");
          setRound((n) => n + 1);
          home.reloadNotes();
          return;
        }
        if (env.error?.code !== "exists") throw new Error(env.error?.message);
      }
    } catch (e) {
      toast.error(t("hw.qn.failed", { why: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex items-center gap-2">
        <Select
          value={pid}
          onChange={(v) => {
            setProject(v);
            localStorage.setItem("forge-quick-note-project", v);
          }}
          ariaLabel={t("hw.qn.project")}
          className="min-w-0 flex-1"
          options={choices.map((p) => ({
            value: p.id,
            label: (
              <span className="flex items-center gap-2">
                <ProjectImage p={p} className="size-4 rounded text-[0.45rem]" />
                {p.name}
              </span>
            ),
          }))}
        />
      </div>
      {/* one field that fills the widget; its first line becomes the note's name */}
      <RichEditor
        key={round}
        compact
        value=""
        onChange={setBody}
        onSubmit={save}
        placeholder={t("hw.qn.placeholder")}
        className="flex min-h-0 flex-1 flex-col [&>div:last-child]:min-h-0 [&>div:last-child]:flex-1 [&>div:last-child]:overflow-y-auto [&_.ProseMirror]:min-h-full"
      />
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground flex-1 truncate text-xs">{t("hw.qn.hint")}</span>
        <Button size="sm" disabled={empty || busy} onClick={save}>
          {busy ? <Loader2 className="animate-spin" /> : <FileText />}
          {t("hw.qn.save")}
        </Button>
      </div>
    </div>
  );
}

/* ---------- Notes: the ones changed last, across projects ---------- */

export function NotesWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.recentNotes.length) return <Empty>{t("hw.noNotes")}</Empty>;
  return (
    <ul className="-my-1">
      {d.recentNotes.slice(0, 12).map((n) => {
        const parts = n.path.replace(/\.md$/i, "").split("/");
        return (
          <li key={`${n.project}/${n.path}`}>
            <button
              type="button"
              onClick={() => openNote(n.project, n.path)}
              className={cn(rowCls, "items-start py-2")}
            >
              <FileText className="text-muted-foreground mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="group-hover:text-primary truncate text-sm font-medium transition-colors">
                    {parts.at(-1)}
                  </span>
                  <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                    {agoText(new Date(n.mtime).toISOString(), locale)}
                  </span>
                </span>
                {n.snippet && <span className="text-muted-foreground block truncate text-xs">{n.snippet}</span>}
                <span className="text-muted-foreground/80 mt-0.5 flex items-center gap-1.5 text-[0.7rem]">
                  <ProjectImage p={n.p} className="size-3.5 rounded-[3px] text-[0.4rem]" />
                  <span className="truncate">{[n.p.name, ...parts.slice(0, -1)].join(" / ")}</span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
