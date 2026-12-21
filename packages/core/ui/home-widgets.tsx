"use client";
/* The Home's widgets built on what projects have today: their tasks (statuses, priority, due dates, checklists,
   comments), image, description, summary and order. One hook loads it (`useHomeData`), live with the Home data;
   each widget renders only its content (the Home wraps it in its panel). */
import { t } from "@forge/shared";
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, FileWarning, ListChecks, MessageSquare, Pencil, Plus, RefreshCw, Snowflake } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ProjectImage, StatusMenu, useActions, useProjects, type Project } from "./projects";
import { checklist, dueLabel, isDone, PRIORITY_CLS, taskPath, type Board, type Task } from "./tasks";

type HomeTasks = { boards: Record<string, Board>; comments: { project: string; task: string; author: string; machine: string; created: string }[] };
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;
const DAY = 86_400_000;

const go = (path: string) => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dayOf = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return new Date(y!, m! - 1, d!).getTime(); };

function agoText(iso: string, locale: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (s < 60) return rtf.format(0, "second");
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < DAY / 1000) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / (DAY / 1000)), "day");
}

export function useHomeData(tick: unknown) {
  const { data, load } = useProjects(tick);
  const [tasks, setTasks] = useState<HomeTasks | null>(null);
  const loadTasks = () => fetch("/api/home/tasks").then((r) => r.json()).then((j) => j.ok && setTasks(j.data)).catch(() => {});
  useEffect(() => { loadTasks(); }, [tick]);
  const actions = useActions(data, load);

  const derived = useMemo(() => {
    if (!data) return null;
    const rank = new Map(data.order.map((id, i) => [id, i]));
    const projects = data.projects
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (rank.get(a.p.id) ?? 1e6 + a.i) - (rank.get(b.p.id) ?? 1e6 + b.i))
      .map((x) => x.p);
    const byId = new Map(projects.map((p) => [p.id, p]));
    const live = projects.filter((p) => p.status !== "archived");
    const boards = tasks?.boards ?? {};
    /* a task without a status is open, but neither to do nor in progress */
    const cat = (pid: string, task: Task): string => (task.column ? boards[pid]?.columns.find((c) => c.id === task.column)?.category ?? "todo" : "none");
    const horizon = data.limits.deadlineHorizonDays;
    const t0 = today();

    /* tasks being worked on, across the projects in motion */
    const doing = live
      .filter((p) => p.status === "active" || p.status === "waiting")
      .flatMap((p) => (boards[p.id]?.tasks ?? []).filter((x) => cat(p.id, x) === "doing").map((task) => ({ p, task })))
      .sort((a, b) => (PRIORITY_RANK[a.task.priority ?? "low"] + (a.task.priority ? 0 : 1)) - (PRIORITY_RANK[b.task.priority ?? "low"] + (b.task.priority ? 0 : 1)) || Date.parse(b.task.updated) - Date.parse(a.task.updated));

    /* dates: open tasks with a due date and project deadlines, late first */
    type Dated = { key: string; date: string; late: boolean; p: Project; task?: Task };
    const dated: Dated[] = [];
    for (const p of live) {
      if (p.status === "planned") continue;
      for (const task of boards[p.id]?.tasks ?? []) {
        if (!task.due || cat(p.id, task) === "done") continue;
        const d = dayOf(task.due);
        if (d - t0 <= horizon * DAY) dated.push({ key: `${p.id}/${task.id}`, date: task.due, late: d < t0, p, task });
      }
      if (p.deadline) {
        const d = dayOf(p.deadline);
        if (d - t0 <= horizon * DAY) dated.push({ key: p.id, date: p.deadline, late: d < t0, p });
      }
    }
    dated.sort((a, b) => dayOf(a.date) - dayOf(b.date));

    /* what asks for action, with the reason */
    type Need = { key: string; p: Project; icon: ReactNode; text: string; path: string; tone: "warning" | "destructive" };
    const needs: Need[] = [];
    for (const p of live) {
      for (const s of p.signals) {
        if (s.kind === "cooling") needs.push({ key: `${p.id}/cool`, p, icon: <Snowflake />, text: t("hw.cooling", { days: s.days }), path: `/projects/${p.id}`, tone: "warning" });
        else if (s.kind === "overdue") needs.push({ key: `${p.id}/over`, p, icon: <CalendarClock />, text: t("hw.overdue"), path: `/projects/${p.id}/settings`, tone: "destructive" });
        else if (s.kind === "invalid-pulse") needs.push({ key: `${p.id}/inv`, p, icon: <FileWarning />, text: t("hw.invalid"), path: `/projects/${p.id}`, tone: "destructive" });
      }
      if (p.status === "planned" || p.status === "paused") continue;
      const late = (boards[p.id]?.tasks ?? []).filter((x) => x.due && cat(p.id, x) !== "done" && dayOf(x.due) < t0).length;
      if (late) needs.push({ key: `${p.id}/late`, p, icon: <AlertTriangle />, text: late === 1 ? t("hw.lateOne") : t("hw.late", { n: late }), path: `/projects/${p.id}/tasks`, tone: "destructive" });
      const lastTask = Math.max(0, ...(boards[p.id]?.tasks ?? []).map((x) => Date.parse(x.updated) || 0));
      const summaryAt = p.updated ? Date.parse(p.updated) : 0;
      if (p.status === "active" && lastTask && lastTask - summaryAt > DAY) needs.push({ key: `${p.id}/stale`, p, icon: <RefreshCw />, text: p.headline ? t("hw.stale") : t("hw.noSummary"), path: `/projects/${p.id}`, tone: "warning" });
    }

    /* one timeline across projects: tasks created and updated, comments, summaries */
    type Ev = { key: string; at: string; p: Project; icon: ReactNode; text: ReactNode; path: string };
    const evs: Ev[] = [];
    for (const p of live) {
      if (p.updated && p.headline) evs.push({ key: `${p.id}/sum`, at: p.updated, p, icon: <Pencil />, text: t("hw.ev.summary"), path: `/projects/${p.id}` });
      for (const task of boards[p.id]?.tasks ?? []) {
        const path = taskPath(p.id, task.id);
        if (task.created) evs.push({ key: `${p.id}/${task.id}/c`, at: task.created, p, icon: <Plus />, text: <>{t("hw.ev.created")} <b className="font-medium">{task.title}</b></>, path });
        if (task.updated && task.created && Date.parse(task.updated) - Date.parse(task.created) > 60_000) {
          const done = cat(p.id, task) === "done";
          evs.push({ key: `${p.id}/${task.id}/u`, at: task.updated, p, icon: done ? <CheckCircle2 className="text-success" /> : <RefreshCw />, text: <>{done ? t("hw.ev.done") : t("hw.ev.updated")} <b className="font-medium">{task.title}</b></>, path });
        }
      }
    }
    for (const c of tasks?.comments ?? []) {
      const p = byId.get(c.project);
      const task = boards[c.project]?.tasks.find((x) => x.id === c.task);
      if (!p || !task || p.status === "archived") continue;
      evs.push({ key: `${c.project}/${c.task}/${c.created}`, at: c.created, p, icon: <MessageSquare />, text: <>{t("hw.ev.comment", { who: c.author })} <b className="font-medium">{task.title}</b></>, path: taskPath(p.id, task.id) });
    }
    evs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

    /* where each active project was left: its latest event, and the task to pick up (in progress first, else the next to do) */
    const PR = { high: 0, medium: 1, low: 2 } as Record<string, number>;
    const resume = live.filter((p) => p.status === "active").map((p) => {
      /* a change to the project itself (description, image, status) has no event of its own: say so rather than "nothing" */
      const last = evs.find((e) => e.p.id === p.id) ?? (p.updated ? { key: `${p.id}/proj`, at: p.updated, p, icon: <Pencil />, text: t("hw.ev.project"), path: `/projects/${p.id}` } : null);
      const open = (boards[p.id]?.tasks ?? []).filter((x) => cat(p.id, x) !== "done");
      const doingT = open.filter((x) => cat(p.id, x) === "doing").sort((a, z) => Date.parse(z.updated) - Date.parse(a.updated))[0];
      const todoT = open.filter((x) => cat(p.id, x) === "todo").sort((a, z) => (PR[a.priority ?? ""] ?? 3) - (PR[z.priority ?? ""] ?? 3) || a.order - z.order)[0];
      const at = last?.at ?? p.updated ?? "";
      return { p, last, at, next: doingT ?? todoT ?? null, nextDoing: !!doingT, open: open.length };
    }).sort((a, z) => (Date.parse(z.at) || 0) - (Date.parse(a.at) || 0));

    return { projects, live, boards, cat, doing, dated, needs, evs: evs.slice(0, 30), resume, horizon };
  }, [data, tasks]);

  return { data, d: derived, actions };
}

type Home = ReturnType<typeof useHomeData>;
const rowCls = "hover:bg-muted/60 group -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-lg px-2 text-left transition-colors";
const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-sm">{children}</p>;

/* ---------- Continue where you left off: one row per active project ---------- */

export function ContinueWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.resume.length) return <Empty>{t("hw.noActive")}</Empty>;
  return (
    <ul className="divide-border/70 -my-1 divide-y">
        {d.resume.map(({ p, last, at, next, nextDoing, open }) => (
          <li key={p.id}>
            <button type="button" onClick={() => go(`/projects/${p.id}`)} className={cn(rowCls, "items-start py-3")}>
              <ProjectImage p={p} className="size-10 shrink-0 text-sm" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-baseline gap-2">
                  <span className="group-hover:text-primary truncate text-sm font-semibold transition-colors">{p.name}</span>
                  {at && <span className="text-muted-foreground ml-auto shrink-0 text-xs">{agoText(at, locale)}</span>}
                </div>
                <div className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs">
                  <span className="text-muted-foreground">{t("hw.leftAt")}</span>
                  <span className="text-foreground/85 flex min-w-0 items-center gap-1.5 [&_b]:font-medium [&_svg]:size-3.5 [&_svg]:shrink-0">
                    {last ? <>{last.icon}<span className="truncate">{last.text}</span></> : <span className="text-muted-foreground">{t("hw.noActivityYet")}</span>}
                  </span>
                  <span className="text-muted-foreground">{t("hw.pickUp")}</span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    {next ? (
                      <>
                        <span className={cn("size-1.5 shrink-0 rounded-full", nextDoing ? "bg-info" : "bg-muted-foreground/50")} />
                        <span className="truncate">{next.title}</span>
                        <span className="text-muted-foreground shrink-0">· {nextDoing ? t("hw.inProgress") : t("hw.nextTodo")}{open > 1 ? ` · ${t("hw.moreOpen", { n: open - 1 })}` : ""}</span>
                      </>
                    ) : <span className="text-muted-foreground">{t("hw.noOpenTasks")}</span>}
                  </span>
                </div>
              </div>
              <ChevronRight className="text-muted-foreground mt-3 size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
            </button>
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
    <button type="button" onClick={() => go(taskPath(p.id, task.id))} className={cn(rowCls, "py-2")}>
      <ProjectImage p={p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
      <span className="min-w-0 flex-1">
        <span className="group-hover:text-primary block truncate text-sm transition-colors">{task.title}</span>
        <span className="text-muted-foreground block truncate text-xs">{p.name}</span>
      </span>
      <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs [&_svg]:size-3.5">
        {extra}
        {list && <span className="inline-flex items-center gap-1"><ListChecks />{list.done}/{list.total}</span>}
        {task.priority && <span className={cn("rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium", PRIORITY_CLS[task.priority])}>{t(`tk.pr.${task.priority}`)}</span>}
        {due && <span className={cn("inline-flex items-center gap-1", due.late && "text-destructive font-medium")}><CalendarClock />{due.text}</span>}
      </span>
    </button>
  );
}

export function DoingWidget({ home, locale }: { home: Home; locale: string }) {
  const { d } = home;
  if (!d) return null;
  if (!d.doing.length) return <Empty>{t("hw.noDoing")}</Empty>;
  return <div className="-my-1">{d.doing.map(({ p, task }) => <TaskLine key={`${p.id}/${task.id}`} p={p} task={task} locale={locale} />)}</div>;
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
        const chip = <span className={cn("w-16 shrink-0 whitespace-nowrap rounded-md py-1 text-center text-xs font-medium tabular-nums", x.late ? "bg-destructive/10 text-destructive" : "bg-muted")}>{date}</span>;
        return x.task ? (
          <div key={x.key} className="flex items-center gap-3">
            {chip}
            <div className="min-w-0 flex-1"><TaskLine p={x.p} task={{ ...x.task, due: null }} locale={locale} /></div>
          </div>
        ) : (
          <div key={x.key} className="flex items-center gap-3">
            {chip}
            <button type="button" onClick={() => go(`/projects/${x.p.id}`)} className={cn(rowCls, "min-w-0 flex-1 py-2")}>
              <ProjectImage p={x.p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
              <span className="min-w-0 flex-1">
                <span className="group-hover:text-primary block truncate text-sm transition-colors">{t("hw.projectDeadline")}</span>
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
  if (!d.needs.length) return <Empty>{t("hw.allGood")}</Empty>;
  return (
    <div className="-my-1">
      {d.needs.map((n) => (
        <button key={n.key} type="button" onClick={() => go(n.path)} className={cn(rowCls, "py-2")}>
          <ProjectImage p={n.p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />
          <span className="min-w-0 flex-1">
            <span className="group-hover:text-primary block truncate text-sm transition-colors">{n.p.name}</span>
            <span className={cn("flex items-center gap-1 truncate text-xs [&>svg]:size-3", n.tone === "destructive" ? "text-destructive" : "text-warning")}>{n.icon}{n.text}</span>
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
          <button type="button" onClick={() => go(e.path)} className={cn(rowCls, "items-start py-2")}>
            <span className="bg-card text-muted-foreground mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border [&>svg]:size-3">{e.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-sm">{e.text}</span>
              <span className="text-muted-foreground block truncate text-xs">{e.p.name} · {agoText(e.at, locale)}</span>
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
      {!planned.length ? <Empty>{t("hw.noPlanned")}</Empty> : (
        <div className="-my-1">
          {planned.map((p) => (
            <div key={p.id} className="flex items-center gap-2">
              <button type="button" onClick={() => go(`/projects/${p.id}`)} className={cn(rowCls, "min-w-0 flex-1 py-2")}>
                <ProjectImage p={p} className="size-8 shrink-0 text-xs" />
                <span className="min-w-0 flex-1">
                  <span className="group-hover:text-primary block truncate text-sm font-medium transition-colors">{p.name}</span>
                  <span className="text-muted-foreground block truncate text-xs">{p.description || t("prj.noDescription")}</span>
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
  return { doing: d.doing.length, doingProjects: new Set(d.doing.map((x) => x.p.id)).size, dates: d.dated.length, late };
}
