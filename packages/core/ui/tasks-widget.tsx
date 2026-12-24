"use client";
/* The Home's Tasks widget: every task of the area, with quick filters by status on top, grouped, sorted and drawn the
   way the user chose. The choices are kept in config.toml (/api/tasks-widget), so they follow the user. */
import { t } from "@forge/shared";
import { CalendarClock, ChevronRight, ListChecks, Search, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  DUES,
  type Entry,
  entriesOf,
  FIELDS,
  GROUPS,
  grouped,
  matching,
  PRIORITIES,
  SHOWS,
  type Show,
  SORTS,
  shown,
  TASK_WIDGET,
  type TaskGroup,
  type TaskWidget,
} from "../src/profile/task-groups.ts";
import { ScrollBody } from "./App";
import type { useHomeData } from "./home-widgets";
import { MAKERS, MadeBy, makerName } from "./made-by";
import { type Project, ProjectImage } from "./projects";
import { Choice, Group } from "./task-filter";
import { CATEGORY_DOT, checklist, colName, dueLabel, LabelChip, openTask, PRIORITY_CLS, taskName } from "./tasks";

const LOOSE_DOT = "border border-dashed border-muted-foreground/60";
const dotOf = (s: Show) => (s === "none" ? LOOSE_DOT : CATEGORY_DOT[s]);
const showName = (s: Show) => (s === "none" ? t("tk.noStatus") : t(`tk.cat.${s}`));
const PAGE = 30; // rows of a group before "show more"
const FOLDED = "forge-tasks-widget-folded";
export const toggled = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export function useTaskWidget() {
  const [value, setValue] = useState<TaskWidget>(TASK_WIDGET);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const load = () =>
      fetch("/api/tasks-widget")
        .then((r) => r.json())
        .then((j) => j.ok && !timer.current && setValue(j.data))
        .catch(() => {});
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  const change = (part: Partial<TaskWidget>) => {
    const next = { ...value, ...part };
    setValue(next);
    clearTimeout(timer.current);
    const mine = setTimeout(() => {
      fetch("/api/tasks-widget", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      })
        .then((r) => r.json())
        .then((j) => !j.ok && toast.error(j.error?.message ?? t("tw.notSaved")))
        .catch(() => toast.error(t("tw.notSaved")))
        .finally(() => {
          if (timer.current === mine) timer.current = undefined;
        });
    }, 400);
    timer.current = mine;
  };
  return { value, change };
}
type Settings = ReturnType<typeof useTaskWidget>;
type Home = ReturnType<typeof useHomeData>;

/* the scopes in view, and their tasks */
function useEntries(home: Home) {
  const { d } = home;
  return useMemo(() => {
    const byId = new Map((d?.taskScopes ?? []).map((p) => [p.id, p]));
    return { byId, entries: d ? entriesOf([...byId.keys()], d.boards) : [] };
  }, [d]);
}

/* a project chosen in another area is kept, and does not filter this one */
const inView = (w: TaskWidget, byId: Map<string, Project>): TaskWidget => ({
  ...w,
  projects: w.projects.filter((id) => byId.has(id)),
});

/* ---------- "Customize", in the widget's header ---------- */

export function TasksWidgetOptions({ home, settings }: { home: Home; settings: Settings }) {
  const { value: w, change } = settings;
  const { byId, entries } = useEntries(home);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const filters = [inView(w, byId).projects, w.priorities, w.due, w.labels, w.madeBy].filter((x) => x.length).length;
  const labels = [...new Set([...w.labels, ...entries.flatMap((e) => e.task.labels)])].sort((a, z) =>
    a.localeCompare(z),
  );
  const projects = [...new Set([...inView(w, byId).projects, ...entries.map((e) => e.project)])];
  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t("tw.customize")}
        title={t("tw.customize")}
        className={cn(
          "text-muted-foreground hover:text-foreground hover:bg-muted -my-1 inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors [&>svg]:size-3.5",
          filters > 0 && "text-primary",
        )}
      >
        <SlidersHorizontal />
        <span className="@max-sm:hidden">{t("tw.customize")}</span>
        {filters > 0 && (
          <span className="bg-primary text-primary-foreground grid size-4 place-items-center rounded-full text-[0.65rem] tabular-nums">
            {filters}
          </span>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} width={360} align="end">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <Group title={t("tw.group")}>
            {GROUPS.map((g) => (
              <Choice key={g} on={w.group === g} onClick={() => change({ group: g })}>
                {t(`tw.group.${g}`)}
              </Choice>
            ))}
          </Group>
          <Group title={t("tw.sort")}>
            {SORTS.map((s) => (
              <Choice key={s} on={w.sort === s} onClick={() => change({ sort: s })}>
                {t(`tw.sort.${s}`)}
              </Choice>
            ))}
          </Group>
          <Group title={t("tw.fields")}>
            {FIELDS.map((f) => (
              <Choice key={f} on={w.fields.includes(f)} onClick={() => change({ fields: toggled(w.fields, f) })}>
                {t(`tw.field.${f}`)}
              </Choice>
            ))}
          </Group>
          <div className="bg-border h-px" />
          {projects.length > 1 && (
            <Group title={t("tw.group.project")}>
              {projects.map((id) => (
                <Choice
                  key={id}
                  on={w.projects.includes(id)}
                  onClick={() => change({ projects: toggled(w.projects, id) })}
                >
                  <span className="max-w-48 truncate">{byId.get(id)?.name ?? id}</span>
                </Choice>
              ))}
            </Group>
          )}
          <Group title={t("tk.priority")}>
            {PRIORITIES.map((p) => (
              <Choice
                key={p}
                on={w.priorities.includes(p)}
                onClick={() => change({ priorities: toggled(w.priorities, p) })}
              >
                {t(`tk.pr.${p}`)}
              </Choice>
            ))}
          </Group>
          <Group title={t("tk.due")}>
            {DUES.map((x) => (
              <Choice key={x} on={w.due.includes(x)} onClick={() => change({ due: toggled(w.due, x) })}>
                {t(`tw.due.${x}`)}
              </Choice>
            ))}
          </Group>
          {labels.length > 0 && (
            <Group title={t("tk.labels")}>
              {labels.map((l) => (
                <Choice key={l} on={w.labels.includes(l)} onClick={() => change({ labels: toggled(w.labels, l) })}>
                  <LabelChip name={l} />
                </Choice>
              ))}
            </Group>
          )}
          <Group title={t("mb.title")}>
            {MAKERS.map((m) => (
              <Choice
                key={m}
                on={w.madeBy.includes(m)}
                onClick={() => change({ madeBy: w.madeBy.includes(m) ? [] : [m] })}
              >
                {makerName(m)}
              </Choice>
            ))}
          </Group>
        </div>
        <div className="bg-muted/30 flex shrink-0 items-center justify-between gap-2 border-t px-4 py-2.5 text-sm">
          <button
            type="button"
            disabled={!filters}
            onClick={() => change({ projects: [], priorities: [], due: [], labels: [], madeBy: [] })}
            className="text-muted-foreground hover:text-foreground cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("tf.clearAll")}
          </button>
          <button
            type="button"
            onClick={() => change(TASK_WIDGET)}
            className="text-muted-foreground hover:text-foreground cursor-pointer"
          >
            {t("tw.reset")}
          </button>
        </div>
      </Popover>
    </>
  );
}

/* ---------- the bar on top, also of the Intents widget ---------- */

export function QuickFilter({
  on,
  dot,
  name,
  n,
  onClick,
}: {
  on: boolean;
  dot: string;
  name: string;
  n: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors",
        on ? "border-primary/50 bg-primary/8" : "text-muted-foreground hover:bg-muted",
      )}
    >
      <span className={cn("size-2 shrink-0 rounded-full", dot)} />
      {name}
      <span className="text-muted-foreground tabular-nums">{n}</span>
    </button>
  );
}

export function WidgetSearch({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (text: string) => void;
  label: string;
}) {
  return (
    <label className="focus-within:border-ring text-muted-foreground ml-auto flex h-7 min-w-32 flex-1 items-center gap-1.5 rounded-lg border px-2 @2xl:max-w-56">
      <Search className="size-3.5 shrink-0" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onChange("");
          }
        }}
        placeholder={label}
        aria-label={label}
        className="text-foreground placeholder:text-muted-foreground w-full min-w-0 bg-transparent text-xs outline-none"
      />
    </label>
  );
}

/* ---------- the list ---------- */

export function TasksWidget({ home, settings, locale }: { home: Home; settings: Settings; locale: string }) {
  const { value, change } = settings;
  const { byId, entries: saved } = useEntries(home);
  const w = inView(value, byId);
  const [text, setText] = useState("");
  /* a status changed here shows at once, until the data that has it arrives */
  const [moved, setMoved] = useState<Record<string, string>>({});
  useEffect(() => setMoved({}), [saved]);
  const [folded, setFolded] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(FOLDED) ?? "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  });
  const [more, setMore] = useState<string[]>([]);
  const boards = home.d?.boards ?? {};
  const now = new Date();
  const entries = saved.map((e): Entry => {
    const to = moved[`${e.project}/${e.task.id}`];
    if (to === undefined) return e;
    const column = boards[e.project]?.columns.find((c) => c.id === to) ?? null;
    return {
      ...e,
      task: { ...e.task, column: to },
      column,
      at: column ? boards[e.project]!.columns.indexOf(column) : 0,
      show: column?.category ?? "none",
    };
  });
  const found = matching(entries, w, text, now);
  const list = shown(found, w);
  const groups = grouped(list, w, colName, now);

  const move = async (e: Entry, column: string) => {
    if (column === e.task.column) return;
    const key = `${e.project}/${e.task.id}`;
    setMoved((m) => ({ ...m, [key]: column }));
    const last = Math.max(
      0,
      ...(boards[e.project]?.tasks ?? []).filter((x) => x.column === column).map((x) => x.order),
    );
    try {
      const r = await fetch(`/api/projects/${e.project}/tasks/${e.task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ column, order: Math.floor(last) + 1 }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error?.message ?? t("tw.notSaved"));
    } catch (err) {
      setMoved(({ [key]: _, ...rest }) => rest);
      toast.error((err as Error).message);
    }
  };
  const fold = (key: string) => {
    const next = toggled(folded, `${w.group}:${key}`);
    setFolded(next);
    localStorage.setItem(FOLDED, JSON.stringify(next));
  };

  if (!home.d) return null;
  return (
    <>
      {/* stays put: only the list scrolls */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pb-2.5">
        {SHOWS.map((s) => {
          const on = w.show.includes(s);
          const n = found.filter((e) => e.show === s).length;
          return (
            <QuickFilter
              key={s}
              on={on}
              dot={dotOf(s)}
              name={showName(s)}
              n={n}
              onClick={() => change({ show: toggled(w.show, s) })}
            />
          );
        })}
        <WidgetSearch value={text} onChange={setText} label={t("tw.search")} />
      </div>
      <ScrollBody>
        {!list.length && (
          <p className="text-muted-foreground py-2 text-sm">{t(entries.length ? "tw.noMatch" : "tw.empty")}</p>
        )}
        <div className="space-y-4">
          {groups.map((g) => {
            const closed = w.group !== "none" && folded.includes(`${w.group}:${g.key}`);
            const all = more.includes(`${w.group}:${g.key}`);
            const rows = all ? g.entries : g.entries.slice(0, PAGE);
            return (
              <section key={g.key}>
                {w.group !== "none" && (
                  <button
                    type="button"
                    aria-expanded={!closed}
                    onClick={() => fold(g.key)}
                    className="hover:bg-muted/60 -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-semibold transition-colors"
                  >
                    <ChevronRight
                      className={cn(
                        "text-muted-foreground size-3.5 shrink-0 transition-transform",
                        !closed && "rotate-90",
                      )}
                    />
                    <GroupTitle group={g} by={w.group} byId={byId} />
                    <span className="text-muted-foreground text-xs font-normal tabular-nums">{g.entries.length}</span>
                  </button>
                )}
                {!closed &&
                  rows.map((e) => (
                    <Row
                      key={`${e.project}/${e.task.id}`}
                      e={e}
                      p={byId.get(e.project)}
                      columns={boards[e.project]?.columns ?? []}
                      fields={w.group === "due" ? w.fields : w.fields.filter((f) => f !== w.group)} // the group already says it
                      inGroup={w.group !== "none"}
                      locale={locale}
                      onMove={(c) => move(e, c)}
                    />
                  ))}
                {!closed && g.entries.length > rows.length && (
                  <button
                    type="button"
                    onClick={() => setMore((m) => [...m, `${w.group}:${g.key}`])}
                    className="text-primary cursor-pointer py-1 pl-11 text-xs hover:underline"
                  >
                    {t("tw.more", { n: g.entries.length - rows.length })}
                  </button>
                )}
              </section>
            );
          })}
        </div>
      </ScrollBody>
    </>
  );
}

function GroupTitle({
  group,
  by,
  byId,
}: {
  group: TaskGroup;
  by: TaskWidget["group"];
  byId: Map<string, Project>;
}): ReactNode {
  const first = group.entries[0]!;
  if (by === "status")
    return (
      <>
        <span className={cn("size-2.5 shrink-0 rounded-full", dotOf(first.show))} />
        <span className="truncate">{first.column ? colName(first.column) : t("tk.noStatus")}</span>
      </>
    );
  if (by === "project") {
    const p = byId.get(group.key);
    return (
      <>
        {p && <ProjectImage p={p} className="size-6 shrink-0 rounded-md text-[0.6rem]" />}
        <span className="truncate">{p?.name ?? group.key}</span>
      </>
    );
  }
  if (by === "priority") return <span>{group.key === "none" ? t("tw.noPriority") : t(`tk.pr.${group.key}`)}</span>;
  return <span className={cn(group.key === "late" && "text-destructive")}>{t(`tw.due.${group.key}`)}</span>;
}

function Row({
  e,
  p,
  columns,
  fields,
  inGroup,
  locale,
  onMove,
}: {
  e: Entry;
  p: Project | undefined;
  columns: import("./tasks").Column[];
  fields: TaskWidget["fields"];
  inGroup: boolean; // under a title: set in, so that it reads as part of it
  locale: string;
  onMove: (column: string) => void;
}) {
  const { task } = e;
  const has = (f: TaskWidget["fields"][number]) => fields.includes(f);
  const done = e.show === "done";
  const due = has("due") && task.due ? dueLabel(task.due, locale) : null;
  const steps = has("checklist") ? checklist(task.body) : null;
  const status = e.column ? colName(e.column) : t("tk.noStatus");
  return (
    <div
      className={cn(
        "hover:bg-muted/60 group -mr-2 flex items-center rounded-lg pr-2 transition-colors",
        inGroup ? "ml-2" : "-ml-2",
      )}
    >
      <Select
        value={task.column}
        onChange={onMove}
        ariaLabel={t("tw.statusOf", { status })}
        className="shrink-0"
        triggerClassName="grid size-9 place-items-center rounded-lg"
        trigger={
          <span
            title={status}
            className={cn(
              "hover:ring-primary/30 size-2.5 rounded-full ring-4 ring-transparent transition",
              dotOf(e.show),
            )}
          />
        }
        options={[
          {
            value: "",
            label: (
              <>
                <span className={cn("size-2 shrink-0 rounded-full", LOOSE_DOT)} />
                {t("tk.noStatus")}
              </>
            ),
          },
          ...columns.map((c) => ({
            value: c.id,
            label: (
              <>
                <span className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT[c.category])} />
                {colName(c)}
              </>
            ),
          })),
        ]}
      />
      <button
        type="button"
        onClick={() => openTask(e.project, task.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 text-left"
      >
        <span
          className={cn(
            "group-hover:text-primary min-w-0 flex-1 truncate text-sm transition-colors",
            done && "text-muted-foreground line-through",
          )}
        >
          {taskName(task)}
        </span>
        <span className="text-muted-foreground flex min-w-0 shrink-0 items-center gap-2 text-xs [&_svg]:size-3.5">
          <MadeBy by={task.madeBy} />
          {has("labels") &&
            task.labels.slice(0, 2).map((l) => <LabelChip key={l} name={l} className="max-w-24 @max-lg:hidden" />)}
          {steps && (
            <span className="inline-flex items-center gap-1 @max-md:hidden">
              <ListChecks />
              {steps.done}/{steps.total}
            </span>
          )}
          {has("priority") && task.priority && (
            <span
              className={cn(
                "rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium @max-sm:hidden",
                PRIORITY_CLS[task.priority],
              )}
            >
              {t(`tk.pr.${task.priority}`)}
            </span>
          )}
          {due && (
            <span className={cn("inline-flex items-center gap-1", due.late && !done && "text-destructive font-medium")}>
              <CalendarClock className="@max-xs:hidden" />
              {due.text}
            </span>
          )}
          {has("project") && p && (
            <span className="inline-flex items-center gap-1.5 @max-xs:hidden" title={p.name}>
              <ProjectImage p={p} className="size-5 shrink-0 rounded-md text-[0.55rem]" />
              <span className="max-w-32 truncate @max-xl:hidden">{p.name}</span>
            </span>
          )}
        </span>
      </button>
    </div>
  );
}
