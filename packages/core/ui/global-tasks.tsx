"use client";
/* Global Tasks (/tasks): every task across every project, grouped by project, status category or flat,
   with project picker, search and filter popover. Clicking a task opens the quick-view modal in place. */
import {
  closestCenter,
  closestCorners,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { t } from "@forge/shared";
import {
  ArrowUpDown,
  CalendarClock,
  Check,
  ChevronRight,
  FolderKanban,
  GripVertical,
  ListChecks,
  ListFilter,
  MessageSquare,
  Plus,
  Search,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { navTo } from "./crumbs";
import { MadeBy, type Maker, madeByIs, makerName } from "./made-by";
import { isGeneral, type Project, ProjectImage, STATUS_DOT, useLooseProjects, useProjects } from "./projects";
import { Swap } from "./swap";
import { CreateTask } from "./task-create";
import { type DueFilter, MakerGroup } from "./task-filter";
import { TaskBolt, TaskIntents } from "./task-intent";
import { TaskModal } from "./task-page";
import {
  api,
  type Board,
  CATEGORY_DOT,
  type Category,
  type Column,
  checklist,
  colName,
  dueLabel,
  LabelChip,
  orderUpdates,
  PRIORITY_CLS,
  type Task,
  taskName,
} from "./tasks";

type GroupMode = "project" | "status" | "flat";
type SortMode = "manual" | "status" | "priority" | "due" | "updated";
const SORT_MODES: SortMode[] = ["manual", "status", "priority", "due", "updated"];
const STATUS_SORT_RANK: Record<StatusCat, number> = { doing: 0, todo: 1, none: 2, done: 3 };
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;
type StatusCat = "none" | Category;
type GlobalFilter = {
  categories: StatusCat[];
  priorities: string[];
  due: DueFilter | null;
  labels: string[];
  madeBy: Maker | null;
};
const EMPTY_FILTER: GlobalFilter = { categories: [], priorities: [], due: null, labels: [], madeBy: null };
const CAT_ORDER: StatusCat[] = ["none", "doing", "todo", "done"];
const CAT_DOT: Record<StatusCat, string> = {
  none: "border border-dashed border-muted-foreground/60",
  doing: CATEGORY_DOT.doing,
  todo: CATEGORY_DOT.todo,
  done: CATEGORY_DOT.done,
};
const PRIORITIES = ["high", "medium", "low", "none"] as const;
const DUES: DueFilter[] = ["late", "week", "any", "none"];
const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

type Entry = { project: Project; board: Board; task: Task; col: Column | null; cat: StatusCat };

function Segmented({
  value,
  options,
  onChange,
  label,
}: {
  value: GroupMode;
  options: [GroupMode, string][];
  onChange: (v: GroupMode) => void;
  label: string;
}) {
  const uid = useId();
  return (
    <div
      role="group"
      aria-label={label}
      className="bg-muted flex h-9 items-center rounded-lg p-0.5 text-xs font-medium"
    >
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={cn(
            "relative h-8 rounded-md px-2.5 transition-colors",
            v === value ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {v === value && (
            <motion.span
              layoutId={`gt-seg-${uid}`}
              transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.8 }}
              className="bg-background absolute inset-0 rounded-md shadow-xs"
            />
          )}
          <span className="relative whitespace-nowrap">{text}</span>
        </button>
      ))}
    </div>
  );
}

export function GlobalTasksPage({ tick, locale }: { tick: unknown; locale: string }) {
  const { data: projData } = useProjects(tick);
  const [boards, setBoards] = useState<Record<string, Board>>({});
  const [loaded, setLoaded] = useState(false);
  const loadBoards = () =>
    fetch("/api/home/tasks")
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) setBoards(j.data.boards ?? {});
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  useEffect(() => {
    loadBoards();
  }, [tick]);

  const [projectId, setProjectId] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<GlobalFilter>(EMPTY_FILTER);
  const [group, setGroup] = useState<GroupMode>(() => {
    try {
      const s = localStorage.getItem("forge-global-tasks-group");
      if (s === "project" || s === "status" || s === "flat") return s;
    } catch {}
    return "project";
  });
  const setGroupMode = (m: GroupMode) => {
    setGroup(m);
    try {
      localStorage.setItem("forge-global-tasks-group", m);
    } catch {}
  };
  const [sort, setSort] = useState<SortMode>(() => {
    try {
      const s = localStorage.getItem("forge-global-tasks-sort");
      if (SORT_MODES.includes(s as SortMode)) return s as SortMode;
    } catch {}
    return "manual";
  });
  const setSortMode = (m: SortMode) => {
    setSort(m);
    try {
      localStorage.setItem("forge-global-tasks-sort", m);
    } catch {}
  };

  const [quick, setQuick] = useState<{
    projectId: string;
    projectName: string;
    tid: string;
    from?: DOMRect | null;
  } | null>(null);
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const pickAnchor = useRef<HTMLButtonElement>(null);

  const projects = useMemo(() => {
    if (!projData) return [];
    const rank = new Map(projData.order.map((id, i) => [id, i]));
    return projData.projects
      .filter((p) => p.status !== "archived")
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (rank.get(a.p.id) ?? 1e6 + a.i) - (rank.get(b.p.id) ?? 1e6 + b.i))
      .map((x) => x.p);
  }, [projData]);

  const loose = useLooseProjects();
  const gen = loose[0]!;
  const scopes = useMemo(() => [...loose, ...projects], [loose, projects]);

  const allEntries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    for (const p of scopes) {
      const b = boards[p.id];
      if (!b) continue;
      for (const task of b.tasks) {
        const col = task.column ? (b.columns.find((c) => c.id === task.column) ?? null) : null;
        const cat: StatusCat = col ? col.category : task.column ? "todo" : "none";
        out.push({ project: p, board: b, task, col, cat });
      }
    }
    return out;
  }, [scopes, boards]);

  const allLabels = useMemo(
    () => [...new Set(allEntries.flatMap((e) => e.task.labels))].sort((a, z) => a.localeCompare(z)),
    [allEntries],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const days = (d: string) => Math.round((new Date(`${d}T12:00:00`).getTime() - today.getTime()) / 86_400_000);
    return allEntries.filter(({ project, task, cat }) => {
      if (projectId !== "all" && project.id !== projectId) return false;
      if (
        q &&
        !task.title.toLowerCase().includes(q) &&
        !task.body.toLowerCase().includes(q) &&
        !project.name.toLowerCase().includes(q)
      )
        return false;
      if (filter.categories.length && !filter.categories.includes(cat)) return false;
      if (filter.priorities.length && !filter.priorities.includes(task.priority ?? "none")) return false;
      if (filter.labels.length && !filter.labels.some((l) => task.labels.includes(l))) return false;
      if (!madeByIs(filter.madeBy, task.madeBy)) return false;
      if (filter.due === "none" && task.due) return false;
      if (filter.due === "any" && !task.due) return false;
      if (filter.due === "late" && !(task.due && cat !== "done" && days(task.due) < 0)) return false;
      if (filter.due === "week" && !(task.due && cat !== "done" && days(task.due) >= 0 && days(task.due) <= 7))
        return false;
      return true;
    });
  }, [allEntries, projectId, query, filter]);

  const sortEntries = (list: Entry[]) =>
    [...list].sort((a, b) => {
      if (sort === "status") {
        const sr = STATUS_SORT_RANK[a.cat] - STATUS_SORT_RANK[b.cat];
        if (sr) return sr;
        if (a.project.id === b.project.id && a.task.column !== b.task.column) {
          const ia = a.board.columns.findIndex((c) => c.id === a.task.column);
          const ib = b.board.columns.findIndex((c) => c.id === b.task.column);
          if (ia !== ib) return ia - ib;
        }
      } else if (sort === "priority") {
        const pa = a.task.priority ? PRIORITY_RANK[a.task.priority] : 3;
        const pb = b.task.priority ? PRIORITY_RANK[b.task.priority] : 3;
        if (pa !== pb) return pa - pb;
      } else if (sort === "due") {
        if (a.task.due && b.task.due && a.task.due !== b.task.due) return a.task.due.localeCompare(b.task.due);
        if (a.task.due !== b.task.due) return a.task.due ? -1 : 1;
      } else if (sort === "updated") {
        const ud = Date.parse(b.task.updated) - Date.parse(a.task.updated);
        if (ud) return ud;
      }
      return a.task.order - b.task.order || a.task.created.localeCompare(b.task.created);
    });

  const moveStatusCategory = async (entry: Entry, targetCat: StatusCat) => {
    const targetCol = targetCat === "none" ? "" : entry.board.columns.find((c) => c.category === targetCat)?.id;
    if (targetCol === undefined || targetCol === entry.task.column) return;
    const last = entry.board.tasks.filter((x) => x.column === targetCol).at(-1);
    const order = last ? Math.floor(last.order) + 1 : 1;
    setBoards((prev) => {
      const b = prev[entry.project.id];
      if (!b) return prev;
      return {
        ...prev,
        [entry.project.id]: {
          ...b,
          tasks: b.tasks
            .map((x) => (x.id === entry.task.id ? { ...x, column: targetCol, order } : x))
            .sort((a, z) => a.order - z.order),
        },
      };
    });
    try {
      await api(`/api/projects/${entry.project.id}/tasks/${entry.task.id}`, "PATCH", { column: targetCol, order });
      await loadBoards();
    } catch (err) {
      toast.error((err as Error).message);
      await loadBoards();
    }
  };

  const reorderEntries = async (nextItems: Entry[], movedKey: string) => {
    const patches = orderUpdates(
      nextItems.map((e) => ({ projectId: e.project.id, id: e.task.id, order: e.task.order })),
      movedKey,
    );
    if (!patches.length) return;
    setBoards((prev) => {
      const next = { ...prev };
      const byProj = new Map<string, Map<string, number>>();
      for (const p of patches) {
        let m = byProj.get(p.projectId);
        if (!m) {
          m = new Map();
          byProj.set(p.projectId, m);
        }
        m.set(p.id, p.order);
      }
      for (const [pid, map] of byProj) {
        const b = next[pid];
        if (!b) continue;
        next[pid] = {
          ...b,
          tasks: b.tasks
            .map((x) => (map.has(x.id) ? { ...x, order: map.get(x.id)! } : x))
            .sort((a, z) => a.order - z.order || a.created.localeCompare(z.created)),
        };
      }
      return next;
    });
    try {
      await Promise.all(
        patches.map((p) => api(`/api/projects/${p.projectId}/tasks/${p.id}`, "PATCH", { order: p.order })),
      );
      await loadBoards();
    } catch (err) {
      toast.error((err as Error).message);
      await loadBoards();
    }
  };

  const openCount = allEntries.filter((e) => e.cat !== "done").length;
  const doneCount = allEntries.filter((e) => e.cat === "done").length;
  const projectsWithTasks = new Set(allEntries.filter((e) => !isGeneral(e.project.id)).map((e) => e.project.id)).size;

  const toggleDone = async (e: Entry) => {
    const doneCol = e.board.columns.find((c) => c.category === "done");
    const todoCol = e.board.columns.find((c) => c.category === "todo") ?? e.board.columns[0];
    const target = e.cat === "done" ? todoCol : doneCol;
    if (!target) return;
    try {
      await api(`/api/projects/${e.project.id}/tasks/${e.task.id}`, "PATCH", { column: target.id });
      await loadBoards();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const openModal = (e: Entry, el: HTMLElement | null) => {
    setQuick({
      projectId: e.project.id,
      projectName: e.project.name,
      tid: e.task.id,
      from: el?.getBoundingClientRect() ?? null,
    });
  };

  const clearAll = () => {
    setProjectId("all");
    setQuery("");
    setFilter(EMPTY_FILTER);
  };
  const hasFilters =
    projectId !== "all" ||
    Boolean(query.trim()) ||
    filter.categories.length > 0 ||
    filter.priorities.length > 0 ||
    filter.due !== null ||
    filter.labels.length > 0 ||
    filter.madeBy !== null;

  const filterChips: { key: string; label: string; values: string; clear: () => void }[] = [];
  if (projectId !== "all") {
    const p = scopes.find((x) => x.id === projectId);
    if (p) filterChips.push({ key: "proj", label: t("gt.project"), values: p.name, clear: () => setProjectId("all") });
  }
  if (query.trim())
    filterChips.push({ key: "q", label: t("tf.text"), values: `“${query.trim()}”`, clear: () => setQuery("") });
  if (filter.categories.length)
    filterChips.push({
      key: "st",
      label: t("tf.status"),
      values: filter.categories.map((c) => t(`gt.cat.${c}`)).join(", "),
      clear: () => setFilter((f) => ({ ...f, categories: [] })),
    });
  if (filter.priorities.length)
    filterChips.push({
      key: "pr",
      label: t("tk.priority"),
      values: filter.priorities.map((p) => t(`tk.pr.${p}`)).join(", "),
      clear: () => setFilter((f) => ({ ...f, priorities: [] })),
    });
  if (filter.due)
    filterChips.push({
      key: "due",
      label: t("tk.due"),
      values: t(`tf.due.${filter.due}`),
      clear: () => setFilter((f) => ({ ...f, due: null })),
    });
  if (filter.labels.length)
    filterChips.push({
      key: "lb",
      label: t("tk.labels"),
      values: filter.labels.join(", "),
      clear: () => setFilter((f) => ({ ...f, labels: [] })),
    });
  if (filter.madeBy)
    filterChips.push({
      key: "mb",
      label: t("mb.title"),
      values: makerName(filter.madeBy),
      clear: () => setFilter((f) => ({ ...f, madeBy: null })),
    });

  const projectOptions = [
    {
      value: "all",
      label: (
        <span className="flex items-center gap-2">
          <FolderKanban className="text-muted-foreground size-4 shrink-0" />
          <span>{t("gt.allProjects")}</span>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">{allEntries.length}</span>
        </span>
      ),
    },
    ...scopes.map((p) => {
      const n = (boards[p.id]?.tasks ?? []).length;
      return {
        value: p.id,
        label: (
          <span className="flex items-center gap-2">
            <ProjectImage p={p} className="size-4 shrink-0 rounded text-[0.45rem]" />
            <span className="truncate">{p.name}</span>
            <span className="text-muted-foreground ml-auto text-xs tabular-nums">{n}</span>
          </span>
        ),
      };
    }),
  ];

  const handleNewTask = () => {
    if (projectId !== "all") {
      setCreateFor(projectId);
      return;
    }
    if (projects.length === 0) {
      setCreateFor(gen.id);
      return;
    }
    setPickOpen((o) => !o);
  };

  const createBoard = createFor ? (boards[createFor] ?? { columns: [], tasks: [] }) : null;

  return (
    <TaskIntents tick={tick} locale={locale}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">{t("nav.tasks")}</h1>
            <p className="text-muted-foreground mt-1 text-sm">
              {projectsWithTasks === 0
                ? t("gt.leadAll", { open: openCount, done: doneCount })
                : projectsWithTasks === 1
                  ? t("gt.leadOne", { open: openCount, done: doneCount })
                  : t("gt.lead", { open: openCount, done: doneCount, projects: projectsWithTasks })}
            </p>
          </div>
          <div>
            <Button ref={pickAnchor} size="sm" onClick={handleNewTask}>
              <Plus />
              {t("tc.title")}
            </Button>
            <Popover open={pickOpen} onClose={() => setPickOpen(false)} anchor={pickAnchor} width={250} align="end">
              <div className="p-2">
                <div className="text-muted-foreground px-2 py-1.5 text-[0.68rem] font-semibold tracking-wide uppercase">
                  {t("gt.pickProject")}
                </div>
                <ul className="space-y-0.5">
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        setPickOpen(false);
                        setCreateFor(gen.id);
                      }}
                      className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors"
                    >
                      <ProjectImage p={gen} className="size-5 shrink-0 rounded text-[0.5rem]" />
                      <span className="truncate">{gen.name}</span>
                    </button>
                  </li>
                  {projects.length > 0 && <li className="my-1 border-t" aria-hidden="true" />}
                  {projects.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setPickOpen(false);
                          setCreateFor(p.id);
                        }}
                        className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors"
                      >
                        <ProjectImage p={p} className="size-5 shrink-0 rounded text-[0.5rem]" />
                        <span className="truncate">{p.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </Popover>
          </div>
        </div>

        {/* toolbar: search, project select, filter popover, group mode */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
              placeholder={t("gt.searchPh")}
              className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-9 w-full rounded-lg border pr-8 pl-9 text-sm outline-none focus-visible:ring-3"
            />
            {query && (
              <button
                type="button"
                aria-label={t("tf.clear")}
                onClick={() => setQuery("")}
                className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 grid size-5 -translate-y-1/2 cursor-pointer place-items-center rounded"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="w-52">
            <Select value={projectId} onChange={setProjectId} options={projectOptions} ariaLabel={t("gt.project")} />
          </div>
          <GlobalFilterButton value={filter} allLabels={allLabels} onChange={setFilter} />
          <Select
            value={sort}
            onChange={(v) => setSortMode(v as SortMode)}
            ariaLabel={t("gt.sort")}
            menuWidth={184}
            triggerClassName={cn(
              "bg-background hover:bg-muted/60 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium shadow-xs transition-colors",
              sort !== "manual" && "border-primary/50 text-primary",
            )}
            trigger={
              <>
                <ArrowUpDown className={cn("size-3.5 shrink-0", sort === "manual" && "text-muted-foreground")} />
                <span className={cn(sort === "manual" && "text-muted-foreground")}>{t("gt.sort")}:</span>
                <span>{t(`gt.sort.${sort}`)}</span>
              </>
            }
            options={SORT_MODES.map((m) => ({ value: m, label: t(`gt.sort.${m}`) }))}
          />
          <div className="ml-auto">
            <Segmented
              label={t("nav.tasks")}
              value={group}
              onChange={setGroupMode}
              options={[
                ["project", t("gt.group.project")],
                ["status", t("gt.group.status")],
                ["flat", t("gt.group.flat")],
              ]}
            />
          </div>
        </div>

        {/* active filter chips */}
        <AnimatePresence initial={false}>
          {filterChips.length > 0 && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap items-center gap-2 pb-1">
                {filterChips.map((c) => (
                  <span
                    key={c.key}
                    className="bg-card inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border pr-1 pl-2.5 text-xs shadow-xs"
                  >
                    <span className="text-muted-foreground shrink-0">{c.label}:</span>
                    <span className="truncate font-medium">{c.values}</span>
                    <button
                      type="button"
                      aria-label={t("tf.remove", { name: c.label })}
                      onClick={c.clear}
                      className="text-muted-foreground hover:text-foreground hover:bg-muted grid size-5 shrink-0 cursor-pointer place-items-center rounded-md"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                <span className="text-muted-foreground text-xs tabular-nums">
                  {t("tf.showing", { shown: filtered.length, total: allEntries.length })}
                </span>
                <button
                  type="button"
                  onClick={clearAll}
                  className="text-muted-foreground hover:text-foreground cursor-pointer text-xs underline-offset-2 hover:underline"
                >
                  {t("tf.clearAll")}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {!loaded ? null : allEntries.length === 0 ? (
          <div className="bg-card text-muted-foreground flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed py-16 text-center text-sm">
            <ListChecks className="size-7 opacity-40" />
            <p>{t("gt.empty")}</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-card text-muted-foreground flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed py-16 text-center text-sm">
            <p>{t("gt.emptyFiltered")}</p>
            {hasFilters && (
              <Button size="sm" variant="outline" onClick={clearAll}>
                {t("tf.clearAll")}
              </Button>
            )}
          </div>
        ) : (
          <Swap id={group}>
            {group === "project" ? (
              <div className="space-y-5">
                {scopes.map((p) => {
                  const items = sortEntries(filtered.filter((e) => e.project.id === p.id));
                  if (!items.length) return null;
                  const general = isGeneral(p.id);
                  return (
                    <section key={p.id} className="bg-card overflow-hidden rounded-2xl border shadow-xs">
                      <header className="bg-muted/25 flex items-center gap-2.5 border-b px-4 py-3">
                        {general ? (
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <ProjectImage p={p} className="size-6 shrink-0 rounded-md text-[0.55rem]" />
                            <span className="truncate text-sm font-semibold">{p.name}</span>
                            <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                              {items.length}
                            </span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => navTo(`/projects/${p.id}/tasks`)}
                            title={t("gt.openProject")}
                            className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                          >
                            <ProjectImage p={p} className="size-6 shrink-0 rounded-md text-[0.55rem]" />
                            <span className="group-hover:text-primary truncate text-sm font-semibold transition-colors">
                              {p.name}
                            </span>
                            <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-xs">
                              <span className={cn("size-1.5 rounded-full", STATUS_DOT[p.status])} />
                              {t(`prj.st.${p.status}`)}
                            </span>
                            <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
                              {items.length}
                            </span>
                            <ChevronRight className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
                          </button>
                        )}
                      </header>
                      <SortableTaskList
                        items={items}
                        locale={locale}
                        showProject={false}
                        sortable={sort === "manual"}
                        onToggle={toggleDone}
                        onOpen={openModal}
                        onReorder={reorderEntries}
                        footer={
                          <li>
                            <button
                              type="button"
                              onClick={() => setCreateFor(p.id)}
                              className="text-muted-foreground hover:text-foreground hover:bg-muted/40 flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-sm transition-colors"
                            >
                              <Plus className="size-4.5 shrink-0 p-0.5" />
                              {t("tk.add")}
                            </button>
                          </li>
                        }
                      />
                    </section>
                  );
                })}
              </div>
            ) : group === "status" ? (
              <StatusGroupsView
                entries={filtered}
                sortEntries={sortEntries}
                sortable={sort === "manual"}
                locale={locale}
                onToggle={toggleDone}
                onOpen={openModal}
                onReorder={reorderEntries}
                onMoveCategory={moveStatusCategory}
              />
            ) : (
              <section className="bg-card overflow-hidden rounded-2xl border shadow-xs">
                <SortableTaskList
                  items={sortEntries(filtered)}
                  locale={locale}
                  showProject
                  sortable={sort === "manual"}
                  onToggle={toggleDone}
                  onOpen={openModal}
                  onReorder={reorderEntries}
                />
              </section>
            )}
          </Swap>
        )}

        {quick && (
          <TaskModal
            key={quick.tid}
            projectId={quick.projectId}
            projectName={quick.projectName}
            taskId={quick.tid}
            from={quick.from}
            tick={tick}
            locale={locale}
            onClose={() => {
              setQuick(null);
              loadBoards();
            }}
          />
        )}

        {createFor && createBoard && (
          <CreateTask
            projectId={createFor}
            board={createBoard}
            column=""
            locale={locale}
            onClose={() => setCreateFor(null)}
            onCreated={async () => {
              await loadBoards();
            }}
          />
        )}
      </div>
    </TaskIntents>
  );
}

const entryKey = (e: Entry) => `${e.project.id}/${e.task.id}`;

function StatusDropSection({ cat, count, children }: { cat: StatusCat; count: number; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `cat:${cat}` });
  return (
    <section
      ref={setNodeRef}
      className={cn(
        "bg-card overflow-hidden rounded-2xl border shadow-xs transition-colors",
        isOver && "border-primary/50 ring-primary/30 ring-1",
      )}
    >
      <header className="bg-muted/25 flex items-center gap-2 border-b px-4 py-3">
        <span className={cn("size-2 shrink-0 rounded-full", CAT_DOT[cat])} />
        <span className="text-sm font-semibold">{t(`gt.cat.${cat}`)}</span>
        <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium tabular-nums">
          {count}
        </span>
      </header>
      {children}
    </section>
  );
}

function StatusGroupsView({
  entries,
  sortEntries,
  sortable,
  locale,
  onToggle,
  onOpen,
  onReorder,
  onMoveCategory,
}: {
  entries: Entry[];
  sortEntries: (l: Entry[]) => Entry[];
  sortable: boolean;
  locale: string;
  onToggle: (e: Entry) => void;
  onOpen: (e: Entry, el: HTMLElement | null) => void;
  onReorder: (nextItems: Entry[], movedKey: string) => void;
  onMoveCategory: (e: Entry, targetCat: StatusCat) => void;
}) {
  const [active, setActive] = useState<Entry | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const byCat = Object.fromEntries(
    CAT_ORDER.map((c) => [c, sortEntries(entries.filter((e) => e.cat === c))]),
  ) as Record<StatusCat, Entry[]>;
  const byKey = new Map(entries.map((e) => [entryKey(e), e]));

  const catOf = (id: string): StatusCat | null => {
    if (id.startsWith("cat:")) return id.slice(4) as StatusCat;
    return byKey.get(id)?.cat ?? null;
  };

  const onEnd = (e: DragEndEvent) => {
    const moving = active;
    setActive(null);
    if (!moving || !e.over) return;
    const overId = String(e.over.id);
    const targetCat = catOf(overId);
    if (!targetCat) return;
    if (targetCat !== moving.cat) {
      onMoveCategory(moving, targetCat);
      return;
    }
    if (!sortable || overId.startsWith("cat:") || overId === entryKey(moving)) return;
    const items = byCat[targetCat];
    const ids = items.map(entryKey);
    const from = ids.indexOf(entryKey(moving));
    const to = ids.indexOf(overId);
    if (from >= 0 && to >= 0 && from !== to) onReorder(arrayMove(items, from, to), entryKey(moving));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={(e) => setActive(byKey.get(String(e.active.id)) ?? null)}
      onDragEnd={onEnd}
      onDragCancel={() => setActive(null)}
    >
      <div className="space-y-5">
        {CAT_ORDER.map((cat) => {
          const items = byCat[cat];
          if (!items.length && !active) return null;
          return (
            <StatusDropSection key={cat} cat={cat} count={items.length}>
              <SortableContext id={`cat:${cat}`} items={items.map(entryKey)} strategy={verticalListSortingStrategy}>
                <ul className="divide-border/60 divide-y">
                  {items.map((e) => (
                    <TaskRow
                      key={entryKey(e)}
                      id={entryKey(e)}
                      entry={e}
                      locale={locale}
                      showProject
                      draggable
                      onToggle={() => onToggle(e)}
                      onOpen={(el) => onOpen(e, el)}
                    />
                  ))}
                  {!items.length && <li className="text-muted-foreground px-4 py-3 text-xs">—</li>}
                </ul>
              </SortableContext>
            </StatusDropSection>
          );
        })}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
        {active && (
          <div className="bg-card flex rotate-1 cursor-grabbing items-center gap-3 rounded-xl border px-4 py-2.5 text-sm shadow-lg">
            <GripVertical className="text-muted-foreground size-3.5 shrink-0" />
            <span className="truncate font-medium">{taskName(active.task)}</span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function SortableTaskList({
  items,
  locale,
  showProject,
  sortable,
  onToggle,
  onOpen,
  onReorder,
  footer,
}: {
  items: Entry[];
  locale: string;
  showProject: boolean;
  sortable: boolean;
  onToggle: (e: Entry) => void;
  onOpen: (e: Entry, el: HTMLElement | null) => void;
  onReorder: (nextItems: Entry[], movedKey: string) => void;
  footer?: ReactNode;
}) {
  const [active, setActive] = useState<Entry | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = items.map(entryKey);
  if (!sortable) {
    return (
      <ul className="divide-border/60 divide-y">
        {items.map((e) => (
          <TaskRow
            key={entryKey(e)}
            id={entryKey(e)}
            entry={e}
            locale={locale}
            showProject={showProject}
            draggable={false}
            onToggle={() => onToggle(e)}
            onOpen={(el) => onOpen(e, el)}
          />
        ))}
        {footer}
      </ul>
    );
  }
  const onEnd = (e: DragEndEvent) => {
    setActive(null);
    if (!e.over || e.active.id === e.over.id) return;
    const from = ids.indexOf(String(e.active.id));
    const to = ids.indexOf(String(e.over.id));
    if (from < 0 || to < 0 || from === to) return;
    onReorder(arrayMove(items, from, to), String(e.active.id));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={(e) => setActive(items.find((x) => entryKey(x) === String(e.active.id)) ?? null)}
      onDragEnd={onEnd}
      onDragCancel={() => setActive(null)}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className="divide-border/60 divide-y">
          {items.map((e) => (
            <TaskRow
              key={entryKey(e)}
              id={entryKey(e)}
              entry={e}
              locale={locale}
              showProject={showProject}
              draggable
              onToggle={() => onToggle(e)}
              onOpen={(el) => onOpen(e, el)}
            />
          ))}
          {footer}
        </ul>
      </SortableContext>
      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
        {active && (
          <div className="bg-card flex rotate-1 cursor-grabbing items-center gap-3 rounded-xl border px-4 py-2.5 text-sm shadow-lg">
            <GripVertical className="text-muted-foreground size-3.5 shrink-0" />
            <span className="truncate font-medium">{taskName(active.task)}</span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function TaskRow({
  id,
  entry,
  locale,
  showProject,
  draggable,
  onToggle,
  onOpen,
}: {
  id: string;
  entry: Entry;
  locale: string;
  showProject: boolean;
  draggable: boolean;
  onToggle: () => void;
  onOpen: (el: HTMLElement | null) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !draggable,
  });
  const { project, task, col, cat } = entry;
  const done = cat === "done";
  const due = task.due ? dueLabel(task.due, locale) : null;
  const list = checklist(task.body);
  return (
    <li
      ref={draggable ? setNodeRef : undefined}
      style={draggable ? { transform: CSS.Translate.toString(transform), transition } : undefined}
      {...(draggable ? { ...attributes, ...listeners } : {})}
      className={cn(
        "hover:bg-muted/40 group relative flex items-center gap-3 px-4 py-2.5 transition-colors",
        draggable && "cursor-grab active:cursor-grabbing",
        isDragging && "opacity-35",
      )}
    >
      {draggable && (
        <GripVertical
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-0.5 size-3.5 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-50"
          aria-hidden="true"
        />
      )}
      <button
        type="button"
        onClick={onToggle}
        aria-label={t("tk.toggle")}
        className={cn(
          "grid size-4.5 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors",
          done ? "border-success bg-success text-white" : "border-muted-foreground/40 hover:border-primary",
        )}
      >
        {done && <Check className="size-3" strokeWidth={3} />}
      </button>
      <button
        type="button"
        onClick={(ev) => onOpen(ev.currentTarget)}
        className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-2.5 gap-y-1 text-left"
      >
        <span
          className={cn(
            "group-hover:text-primary min-w-0 truncate text-sm font-medium transition-colors",
            done && "text-muted-foreground line-through",
          )}
        >
          {taskName(task)}
        </span>
        <MadeBy by={task.madeBy} />
        {task.labels.map((l) => (
          <LabelChip key={l} name={l} />
        ))}
        <span className="ml-auto flex shrink-0 items-center gap-2.5 text-xs">
          {showProject && (
            <span className="bg-muted/60 text-muted-foreground inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[0.7rem]">
              <ProjectImage p={project} className="size-3.5 rounded-[3px] text-[0.4rem]" />
              <span className="max-w-28 truncate">{project.name}</span>
            </span>
          )}
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
            <span className={cn("size-1.5 shrink-0 rounded-full", CAT_DOT[cat])} />
            <span>{col ? colName(col) : t("tk.noStatus")}</span>
          </span>
          {list && (
            <span className="text-muted-foreground inline-flex items-center gap-1 tabular-nums">
              <ListChecks className="size-3.5" />
              {list.done}/{list.total}
            </span>
          )}
          {Boolean(task.comments) && (
            <span className="text-muted-foreground inline-flex items-center gap-1 tabular-nums">
              <MessageSquare className="size-3.5" />
              {task.comments}
            </span>
          )}
          {task.priority && (
            <span className={cn("rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium", PRIORITY_CLS[task.priority])}>
              {t(`tk.pr.${task.priority}`)}
            </span>
          )}
          {due && (
            <span
              className={cn(
                "inline-flex items-center gap-1 tabular-nums",
                due.late && !done ? "text-destructive font-medium" : "text-muted-foreground",
              )}
            >
              <CalendarClock className="size-3.5" />
              {due.text}
            </span>
          )}
        </span>
      </button>
      <TaskBolt task={task} project={project.id} done={done} />
    </li>
  );
}

function GlobalFilterButton({
  value,
  allLabels,
  onChange,
}: {
  value: GlobalFilter;
  allLabels: string[];
  onChange: (f: GlobalFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const anchor = useRef<HTMLButtonElement>(null);
  const count =
    (value.categories.length ? 1 : 0) +
    (value.priorities.length ? 1 : 0) +
    (value.due ? 1 : 0) +
    (value.labels.length ? 1 : 0) +
    (value.madeBy ? 1 : 0);
  const draftCount =
    (draft.categories.length ? 1 : 0) +
    (draft.priorities.length ? 1 : 0) +
    (draft.due ? 1 : 0) +
    (draft.labels.length ? 1 : 0) +
    (draft.madeBy ? 1 : 0);
  const apply = () => {
    onChange(draft);
    setOpen(false);
  };

  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="outline"
        onClick={() => {
          setDraft(value);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className={cn("h-9", count > 0 && "border-primary/50 text-primary")}
      >
        <ListFilter />
        {t("tf.filter")}
        {count > 0 && (
          <span className="bg-primary text-primary-foreground grid size-4.5 place-items-center rounded-full text-[0.65rem] tabular-nums">
            {count}
          </span>
        )}
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} width={340} align="end">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <FilterGroup title={t("tf.status")}>
            {CAT_ORDER.map((c) => (
              <FilterChoice
                key={c}
                on={draft.categories.includes(c)}
                onClick={() => setDraft((d) => ({ ...d, categories: toggle(d.categories, c) }))}
              >
                <span className={cn("size-2 shrink-0 rounded-full", CAT_DOT[c])} />
                {t(`gt.cat.${c}`)}
              </FilterChoice>
            ))}
          </FilterGroup>
          <FilterGroup title={t("tk.priority")}>
            {PRIORITIES.map((p) => (
              <FilterChoice
                key={p}
                on={draft.priorities.includes(p)}
                onClick={() => setDraft((d) => ({ ...d, priorities: toggle(d.priorities, p) }))}
              >
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium",
                    p === "none" ? "bg-muted text-muted-foreground" : PRIORITY_CLS[p],
                  )}
                >
                  {t(`tk.pr.${p}`)}
                </span>
              </FilterChoice>
            ))}
          </FilterGroup>
          <FilterGroup title={t("tk.due")}>
            {DUES.map((d) => (
              <FilterChoice
                key={d}
                on={draft.due === d}
                onClick={() => setDraft((x) => ({ ...x, due: x.due === d ? null : d }))}
              >
                {t(`tf.due.${d}`)}
              </FilterChoice>
            ))}
          </FilterGroup>
          <FilterGroup title={t("tk.labels")}>
            {allLabels.length === 0 ? (
              <span className="text-muted-foreground text-xs">{t("tf.noLabels")}</span>
            ) : (
              allLabels.map((l) => (
                <FilterChoice
                  key={l}
                  on={draft.labels.includes(l)}
                  onClick={() => setDraft((d) => ({ ...d, labels: toggle(d.labels, l) }))}
                >
                  <LabelChip name={l} />
                </FilterChoice>
              ))
            )}
          </FilterGroup>
          <MakerGroup value={draft.madeBy} onChange={(madeBy) => setDraft((d) => ({ ...d, madeBy }))} />
        </div>
        <div className="bg-muted/30 flex shrink-0 items-center gap-2 border-t px-4 py-3">
          <button
            type="button"
            onClick={() => setDraft(EMPTY_FILTER)}
            disabled={!draftCount}
            className="text-muted-foreground hover:text-foreground cursor-pointer text-sm disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("tf.clear")}
          </button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(false)}>
            {t("tc.cancel")}
          </Button>
          <Button size="sm" onClick={apply}>
            {t("tf.apply")}
          </Button>
        </div>
      </Popover>
    </>
  );
}

function FilterGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-muted-foreground text-[0.68rem] font-semibold tracking-wide uppercase">{title}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function FilterChoice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors",
        on ? "border-primary/60 bg-primary/8 text-foreground" : "hover:bg-muted text-foreground/85",
      )}
    >
      {on && <Check className="text-primary size-3" />}
      {children}
    </button>
  );
}
