"use client";
import {
  type CollisionDetection,
  closestCorners,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { t } from "@forge/shared";
import {
  AlignLeft,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  Columns3,
  ExternalLink,
  GripVertical,
  List,
  ListChecks,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
/* A project's tasks: one set of tasks, seen as a board (columns you shape) or as a list. Files: projects/<id>/tasks/
   (one .md per task, board.yaml for the columns), Forge's own format. Moving a card sends only that card. */
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { taskLabel } from "../src/projects/title.ts";
import { MadeBy } from "./made-by";
import { Modal } from "./projects";
import { Swap } from "./swap";
import { CreateTask } from "./task-create";
import { ActiveFilters, applyFilter, FilterButton, NO_FILTER, NO_STATUS, type TaskFilter } from "./task-filter";
import { TaskBolt, TaskIntents, useTaskIntent } from "./task-intent";

type Priority = "low" | "medium" | "high";
export type Category = "todo" | "doing" | "done";
export type Column = { id: string; name: string | null; category: Category };
export const CATEGORIES: Category[] = ["todo", "doing", "done"];
export const CATEGORY_DOT: Record<Category, string> = {
  todo: "bg-muted-foreground/45",
  doing: "bg-info",
  done: "bg-success",
};
export const isDone = (c: Column) => c.category === "done";
export type Task = {
  id: string;
  title: string;
  column: string;
  order: number;
  priority: Priority | null;
  due: string | null;
  labels: string[];
  body: string;
  created: string;
  updated: string;
  comments?: number;
  madeBy?: string | null; // the agent that created it
};

/* a label's color: one of eight token hues, picked from its name, so the same label looks the same everywhere */
const labelHue = (name: string) =>
  ([...name.toLowerCase()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 8) + 1;
export function LabelChip({
  name,
  onRemove,
  active,
  onClick,
  className,
}: {
  name: string;
  onRemove?: () => void;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const v = `var(--label-${labelHue(name)})`;
  const Tag_ = onClick ? "button" : "span";
  return (
    <Tag_
      type={onClick ? "button" : undefined}
      onClick={onClick}
      style={{
        color: v,
        backgroundColor: `color-mix(in oklab, ${v} ${active === false ? 6 : 14}%, transparent)`,
        boxShadow: active ? `inset 0 0 0 1px ${v}` : undefined,
      }}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.7rem] leading-none font-medium",
        active === false && "opacity-60 hover:opacity-100",
        className,
      )}
    >
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={t("tk.removeLabel", { name })}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="-mr-0.5 opacity-60 hover:opacity-100"
        >
          <X className="size-3" />
        </button>
      )}
    </Tag_>
  );
}
/* reordering groups follows the pointer, not the dragged chip's center: a group is grabbed by its header, near one
   edge, so the chip's center sits far from the pointer and the swap came early on one side and late on the other.
   The target is the group under the pointer along the axis (x on the Board, y in the List), else the nearest. */
const pointerLane =
  (axis: "x" | "y"): CollisionDetection =>
  ({ droppableContainers, droppableRects, pointerCoordinates, active }) => {
    const lanes = droppableContainers.filter((d) => String(d.id).startsWith("lane:"));
    if (!pointerCoordinates) return [];
    const p = pointerCoordinates[axis];
    let best: { id: string | number; d: number } | null = null;
    for (const d of lanes) {
      const r = droppableRects.get(d.id);
      if (!r) continue;
      const lo = axis === "x" ? r.left : r.top,
        hi = axis === "x" ? r.right : r.bottom;
      const dist = p >= lo && p <= hi ? 0 : Math.min(Math.abs(p - lo), Math.abs(p - hi));
      if (!best || dist < best.d) best = { id: d.id, d: dist };
    }
    return best
      ? [{ id: best.id, data: { droppableContainer: lanes.find((d) => d.id === best!.id), value: best.d } }]
      : active
        ? [{ id: active.id }]
        : [];
  };

/* looseAt: where the "No status" group sits among the statuses (0 = first); saved per project in board.yaml */
export type Board = { columns: Column[]; tasks: Task[]; looseAt?: number };

/* the groups in their order: the statuses, with "No status" at its saved place (only while it has tasks) */
export function laneIds(board: Board, withLoose: boolean): string[] {
  const ids = board.columns.map((c) => c.id);
  if (withLoose) ids.splice(Math.min(board.looseAt ?? 0, ids.length), 0, LOOSE);
  return ids;
}
/* a new order of groups (some ids may be missing: "No status" when hidden keeps its place) → columns + looseAt */
function fromLanes(board: Board, lanes: string[]): { columns: Column[]; looseAt: number } {
  const byId = new Map(board.columns.map((c) => [c.id, c]));
  const columns = lanes
    .filter((id) => id !== LOOSE)
    .map((id) => byId.get(id)!)
    .filter(Boolean);
  const i = lanes.indexOf(LOOSE);
  return { columns, looseAt: i >= 0 ? i : Math.min(board.looseAt ?? 0, columns.length) };
}
type ViewMode = "board" | "list";

/* Given the new ordered list of tasks after moving `movedKey` (`projectId/taskId`), compute minimal order patches.
   Usually just 1 task (midpoint between neighbors); when neighbors tie or precision runs out (e.g. tasks created in
   different columns both starting at order 1), renumbers cleanly 1..N so the dropped position always persists. */
export function orderUpdates(
  list: { projectId: string; id: string; order: number }[],
  movedKey: string,
): { projectId: string; id: string; order: number }[] {
  const i = list.findIndex((x) => `${x.projectId}/${x.id}` === movedKey);
  if (i < 0) return [];
  const before = i > 0 ? list[i - 1]!.order : undefined;
  const after = i < list.length - 1 ? list[i + 1]!.order : undefined;
  const item = list[i]!;
  if (before === undefined && after === undefined) return [];
  if (before === undefined && after !== undefined)
    return [{ projectId: item.projectId, id: item.id, order: after - 1 }];
  if (after === undefined && before !== undefined)
    return [{ projectId: item.projectId, id: item.id, order: before + 1 }];
  if (before! < after! && after! - before! > 1e-6) {
    return [{ projectId: item.projectId, id: item.id, order: (before! + after!) / 2 }];
  }
  return list
    .map((x, idx) => ({ projectId: x.projectId, id: x.id, order: idx + 1, prev: x.order }))
    .filter((x) => x.order !== x.prev)
    .map(({ projectId, id, order }) => ({ projectId, id, order }));
}

const inputCls =
  "bg-background focus-visible:ring-ring/40 focus-visible:border-ring w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3";
export const PRIORITY_CLS: Record<Priority, string> = {
  high: "bg-destructive/10 text-destructive",
  medium: "bg-warning/15 text-warning",
  low: "bg-info/10 text-info",
};
export const colName = (c: Column) => c.name ?? t(`tk.col.${c.id}`);
/* a task opens in a quick view (modal) over the page, which can expand to the task's own page (taskPath) */
export const taskPath = (projectId: string, tid: string) => `/projects/${projectId}/tasks/${tid}`;
/* where the last click landed (a card, a row, a link), so the quick view can grow out of it */
let lastOrigin: DOMRect | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (e) => {
      const el = e.target instanceof Element ? e.target.closest("a, button, .cursor-grab, li") : null;
      lastOrigin = el ? el.getBoundingClientRect() : null;
    },
    true,
  );
}
export const openTask = (projectId: string, tid: string) =>
  window.dispatchEvent(new CustomEvent("forge:open-task", { detail: { projectId, tid, from: lastOrigin } }));

export async function api(url: string, method = "GET", body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const env = await r.json();
  if (!env.ok)
    throw Object.assign(new Error(why(env.error?.message ?? "")), { code: env.error?.code, hint: env.error?.hint });
  return env.data;
}
function why(m: string): string {
  const map: Record<string, string> = {
    "a task needs a title or a description": "tk.err.title",
    "the removed column has tasks: say where they go": "tk.err.moveTo",
    "unknown column": "tk.err.column",
    "the due date is YYYY-MM-DD": "tk.err.due",
  };
  /* writing the requirements in a repo */
  const open = /^the branch (.*) is checked out in (.*); switch/.exec(m);
  if (open) return t("rq.err.open", { branch: open[1]!, folder: open[2]! });
  const ways = /^the branch (.*) of (.*) went two ways/.exec(m);
  if (ways) return t("rq.err.ways", { branch: ways[1]!, repo: ways[2]! });
  const moved = /^the branch (.*) of (.*) could not move/.exec(m);
  if (moved) return t("rq.err.moved", { branch: moved[1]!, repo: moved[2]! });
  return map[m] ? t(map[m]!) : m || t("prj.failed");
}

/* "- [ ] a / - [x] b" in the description: shown on the card as 1/2 */
export function checklist(body: string): { done: number; total: number } | null {
  const items = body.match(/^\s*[-*] \[( |x|X)\]/gm);
  if (!items) return null;
  return { done: items.filter((i) => /\[(x|X)\]/.test(i)).length, total: items.length };
}

/* what a task is called wherever it shows: its title, or its description when it has none */
export const taskName = (task: { title: string; body: string }, max?: number) =>
  taskLabel(task, max) || t("tk.untitled");

export function dueLabel(due: string, locale: string): { text: string; late: boolean } {
  const d = new Date(`${due}T12:00:00`);
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  return {
    text:
      days === 0
        ? t("tk.today")
        : days === 1
          ? t("tk.tomorrow")
          : d.toLocaleDateString(locale, { day: "numeric", month: "short" }),
    late: days < 0,
  };
}

/* ---------- data ---------- */

/* the last board seen per project: a view that mounts (the task page after the modal, a tab switch) shows it at once
   and refreshes behind it, instead of a blank frame */
const boardCache = new Map<string, Board>();
export function useBoard(projectId: string, tick: unknown) {
  const [board, setBoardState] = useState<Board | null>(() => boardCache.get(projectId) ?? null);
  const setBoard: typeof setBoardState = (v) =>
    setBoardState((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      if (next) boardCache.set(projectId, next);
      return next;
    });
  const busy = useRef(0); // while a change is in flight, a live refresh would bring back the old state
  const load = async () => {
    if (!busy.current) setBoard(await api(`/api/projects/${projectId}/tasks`));
  };
  useEffect(() => {
    load().catch((e) => toast.error((e as Error).message));
  }, [projectId, tick]);
  /* apply locally first, then send; on failure, reload what the files say */
  const change = async (local: (b: Board) => Board, send: () => Promise<unknown>) => {
    setBoard((b) => (b ? local(b) : b));
    busy.current++;
    try {
      await send();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      busy.current--;
      await load().catch(() => {});
    }
  };
  return { board, setBoard, change, load };
}

/* ---------- the view ---------- */

export function TasksView({ projectId, tick, locale }: { projectId: string; tick: unknown; locale: string }) {
  const { board, change, load } = useBoard(projectId, tick);
  /* the List is the default view; the choice is kept */
  const [mode, setMode] = useState<ViewMode>(() =>
    typeof localStorage !== "undefined" && localStorage.getItem("forge-tasks-view") === "board" ? "board" : "list",
  );
  const [filter, setFilter] = useState<TaskFilter>(NO_FILTER);
  const [creating, setCreating] = useState<string | null>(null);
  useEffect(() => {
    localStorage.setItem("forge-tasks-view", mode);
  }, [mode]);
  /* C opens "New task" (Linear/Jira), unless typing or a dialog is open */
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "c" || e.ctrlKey || e.metaKey || e.altKey || !board) return;
      const el = e.target as Element | null;
      if (el?.closest("input, textarea, select, [contenteditable=true]") || document.querySelector("[role=dialog]"))
        return;
      e.preventDefault();
      setCreating(NO_STATUS);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [board]);
  if (!board) return null;
  const shown = { ...board, tasks: applyFilter(board.tasks, filter) };

  const url = (rest = "") => `/api/projects/${projectId}/tasks${rest}`;
  const doneCols = new Set(board.columns.filter(isDone).map((c) => c.id));
  const doneCount = board.tasks.filter((x) => doneCols.has(x.column)).length;

  const actions: Actions = {
    add: async (column) => setCreating(column),
    move: (task, column, order) =>
      change(
        (b) => ({
          ...b,
          tasks: b.tasks.map((x) => (x.id === task.id ? { ...x, column, order } : x)).sort((a, z) => a.order - z.order),
        }),
        () => api(url(`/${task.id}`), "PATCH", { column, order }),
      ),
    reorder: (updates) =>
      change(
        (b) => {
          const by = new Map(updates.map((u) => [u.id, u]));
          return {
            ...b,
            tasks: b.tasks
              .map((x) => {
                const u = by.get(x.id);
                return u ? { ...x, order: u.order, ...(u.column !== undefined ? { column: u.column } : {}) } : x;
              })
              .sort((a, z) => a.order - z.order || a.created.localeCompare(z.created)),
          };
        },
        () =>
          Promise.all(
            updates.map((u) =>
              api(url(`/${u.id}`), "PATCH", {
                order: u.order,
                ...(u.column !== undefined ? { column: u.column } : {}),
              }),
            ),
          ),
      ),
    toggle: (task) => {
      const target = doneCols.has(task.column)
        ? (board.columns.find((c) => c.category === "todo") ?? board.columns.find((c) => !isDone(c)))
        : board.columns.find(isDone);
      if (!target) return toast(t("tk.noDoneColumn"));
      const last = board.tasks.filter((x) => x.column === target.id).at(-1);
      actions.move(task, target.id, last ? Math.floor(last.order) + 1 : 1);
    },
    save: async (task, patch) => {
      await api(url(`/${task.id}`), "PATCH", patch);
      await load();
    },
    remove: async (task) => {
      await change(
        (b) => ({ ...b, tasks: b.tasks.filter((x) => x.id !== task.id) }),
        () => api(url(`/${task.id}`), "DELETE"),
      );
      toast(t("tk.deleted", { title: taskName(task) }), {
        action: {
          label: t("toast.undo"),
          onClick: () => {
            api(url(), "POST", { ...task }).then(load, (e) => toast.error((e as Error).message));
          },
        },
      });
    },
    columns: (columns, moveTo, looseAt) =>
      change(
        (b) => ({ ...b, columns, looseAt: looseAt ?? b.looseAt }),
        () => api(`/api/projects/${projectId}/board`, "PUT", { columns, moveTo, looseAt }),
      ),
    lanes: (lanes) => {
      const { columns, looseAt } = fromLanes(board, lanes);
      return actions.columns(columns, undefined, looseAt);
    },
  };

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-muted-foreground text-sm">
            {board.tasks.length === 0
              ? t("tk.none")
              : t("tk.counts", { open: board.tasks.length - doneCount, done: doneCount })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterButton board={board} value={filter} onChange={setFilter} />
            <ViewToggle value={mode} onChange={setMode} />
            <Button size="sm" onClick={() => actions.add(NO_STATUS)} title={`${t("tc.title")} (C)`}>
              <Plus />
              {t("tc.title")}
            </Button>
          </div>
        </div>
        <ActiveFilters
          board={board}
          value={filter}
          onChange={setFilter}
          shown={shown.tasks.length}
          total={board.tasks.length}
        />
      </div>
      <TaskIntents project={projectId} tick={tick} locale={locale}>
        <Swap id={mode}>
          {mode === "board" ? (
            <BoardView board={shown} locale={locale} actions={actions} onOpen={(x) => openTask(projectId, x.id)} />
          ) : (
            <ListView board={shown} locale={locale} actions={actions} onOpen={(x) => openTask(projectId, x.id)} />
          )}
        </Swap>
      </TaskIntents>
      <CreateTask
        projectId={projectId}
        board={board}
        column={creating}
        locale={locale}
        onClose={() => setCreating(null)}
        onCreated={load}
      />
    </div>
  );
}

type Actions = {
  add: (column: string) => void;
  move: (task: Task, column: string, order: number) => Promise<void> | void;
  reorder: (updates: { id: string; column?: string; order: number }[]) => Promise<void> | void;
  toggle: (task: Task) => void;
  save: (task: Task, patch: Partial<Task>) => Promise<void>;
  remove: (task: Task) => Promise<void>;
  columns: (columns: Column[], moveTo?: string, looseAt?: number) => Promise<void>;
  lanes: (lanes: string[]) => Promise<void>;
};

function ViewToggle({ value, onChange }: { value: ViewMode; onChange: (v: ViewMode) => void }) {
  const uid = useId();
  return (
    <div role="radiogroup" aria-label={t("tk.view")} className="bg-muted flex rounded-lg p-0.5 text-xs font-medium">
      {(
        [
          ["board", <Columns3 key="b" />, t("tk.board")],
          ["list", <List key="l" />, t("tk.list")],
        ] as const
      ).map(([v, icon, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn(
            "relative inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors [&>svg]:size-3.5",
            value === v ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {value === v && (
            <motion.span
              layoutId={`tv-${uid}`}
              className="bg-background absolute inset-0 rounded-md shadow-xs"
              transition={{ type: "spring", stiffness: 500, damping: 38 }}
            />
          )}
          <span className="relative inline-flex items-center gap-1.5 [&>svg]:size-3.5">
            {icon}
            {label}
          </span>
        </button>
      ))}
    </div>
  );
}

/* ---------- board ---------- */

function BoardView({
  board,
  locale,
  actions,
  onOpen,
}: {
  board: Board;
  locale: string;
  actions: Actions;
  onOpen: (t: Task) => void;
}) {
  /* while dragging, the board is drawn from this local arrangement (column → task ids) */
  const arranged = useMemo(
    (): Record<string, string[]> =>
      Object.fromEntries([
        [LOOSE, board.tasks.filter((x) => !x.column).map((x) => x.id)],
        ...board.columns.map((c) => [c.id, board.tasks.filter((x) => x.column === c.id).map((x) => x.id)]),
      ]),
    [board],
  );
  const loose = board.tasks.some((x) => !x.column);
  const [cols, setCols] = useState(arranged);
  const [active, setActive] = useState<Task | null>(null);
  useEffect(() => {
    if (!active) setCols(arranged);
  }, [arranged, active]);
  /* the groups themselves can be dragged by their header (ids "lane:<id>") to reorder them */
  const lanes = laneIds(board, loose);
  const [activeLane, setActiveLane] = useState<string | null>(null);
  const collide: CollisionDetection = (args) => {
    if (String(args.active.id).startsWith("lane:")) return pointerLane("x")(args);
    return closestCorners({
      ...args,
      droppableContainers: args.droppableContainers.filter((d) => !String(d.id).startsWith("lane:")),
    });
  };
  const byId = useMemo(() => new Map(board.tasks.map((x) => [x.id, x])), [board.tasks]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const colOf = (id: string) => (id in cols ? id : Object.keys(cols).find((c) => cols[c]!.includes(id)));

  const onStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    if (id.startsWith("lane:")) setActiveLane(id.slice(5));
    else setActive(byId.get(id) ?? null);
  };
  const onOver = (e: DragOverEvent) => {
    if (String(e.active.id).startsWith("lane:")) return;
    const from = colOf(String(e.active.id));
    const to = e.over ? colOf(String(e.over.id)) : undefined;
    if (!from || !to || from === to) return;
    setCols((c) => {
      const moving = String(e.active.id);
      const dest = c[to]!.filter((x) => x !== moving);
      const overIndex = dest.indexOf(String(e.over!.id));
      dest.splice(overIndex >= 0 ? overIndex : dest.length, 0, moving);
      return { ...c, [from]: c[from]!.filter((x) => x !== moving), [to]: dest };
    });
  };
  const onEnd = (e: DragEndEvent) => {
    if (activeLane) {
      setActiveLane(null);
      const over = e.over ? String(e.over.id).replace(/^lane:/, "") : null;
      const from = lanes.indexOf(activeLane),
        to = over ? lanes.indexOf(over) : -1;
      if (from >= 0 && to >= 0 && from !== to)
        actions.lanes(arrayMove(lanes, from, to)).catch((x) => toast.error((x as Error).message));
      return;
    }
    const task = active;
    setActive(null);
    if (!task || !e.over) return setCols(arranged);
    const lane = colOf(String(e.over.id))!;
    const to = lane === LOOSE ? NO_STATUS : lane;
    let ids = cols[lane]!;
    const from = ids.indexOf(task.id);
    const overIndex = ids.indexOf(String(e.over.id));
    if (from >= 0 && overIndex >= 0 && from !== overIndex) {
      ids = [...ids];
      ids.splice(from, 1);
      ids.splice(overIndex, 0, task.id);
      setCols((c) => ({ ...c, [lane]: ids }));
    }
    const laneTasks = ids.map((id) => byId.get(id)).filter((x): x is Task => !!x);
    const patches = orderUpdates(
      laneTasks.map((x) => ({ projectId: "_", id: x.id, order: x.order })),
      `_/${task.id}`,
    );
    const updates = patches.map((p) => ({ id: p.id, order: p.order, ...(p.id === task.id ? { column: to } : {}) }));
    if (task.column !== to && !updates.some((u) => u.id === task.id)) {
      updates.push({ id: task.id, column: to, order: task.order });
    }
    if (!updates.length) return;
    actions.reorder(updates);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collide}
      onDragStart={onStart}
      onDragOver={onOver}
      onDragEnd={onEnd}
      onDragCancel={() => {
        setActive(null);
        setActiveLane(null);
        setCols(arranged);
      }}
    >
      <div className="-mx-1 flex items-start gap-4 overflow-x-auto px-1 pb-4">
        <SortableContext items={lanes.map((id) => `lane:${id}`)} strategy={horizontalListSortingStrategy}>
          {lanes.map((id) => {
            const c = id === LOOSE ? LOOSE_COL : board.columns.find((x) => x.id === id)!;
            return (
              <BoardColumn
                key={id}
                column={c}
                index={board.columns.indexOf(c)}
                board={board}
                ids={cols[id] ?? []}
                byId={byId}
                locale={locale}
                actions={actions}
                onOpen={onOpen}
              />
            );
          })}
        </SortableContext>
        <NewColumn board={board} actions={actions} />
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
        {active && <TaskCard task={active} locale={locale} done={false} overlay />}
        {activeLane && <LaneChip id={activeLane} board={board} count={cols[activeLane]?.length ?? 0} />}
      </DragOverlay>
    </DndContext>
  );
}

/* tasks without a status sit in a lane of their own (not a status: no menu, never configurable) */
const LOOSE = "__loose";
const LOOSE_COL: Column = { id: LOOSE, name: null, category: "todo" };

/* what follows the pointer while a group is dragged: its header, lifted */
function LaneChip({ id, board, count }: { id: string; board: Board; count: number }) {
  const c = board.columns.find((x) => x.id === id);
  return (
    <div className="bg-card flex w-72 rotate-2 cursor-grabbing items-center gap-2 rounded-2xl border px-3.5 py-3 shadow-lg">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          c ? CATEGORY_DOT[c.category] : "border-muted-foreground/60 border border-dashed",
        )}
      />
      <span className="truncate text-sm font-semibold">{c ? colName(c) : t("tk.noStatus")}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{count}</span>
    </div>
  );
}

function BoardColumn({
  column,
  index,
  board,
  ids,
  byId,
  locale,
  actions,
  onOpen,
}: {
  column: Column;
  index: number;
  board: Board;
  ids: string[];
  byId: Map<string, Task>;
  locale: string;
  actions: Actions;
  onOpen: (t: Task) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const lane = useSortable({ id: `lane:${column.id}` });
  const isLoose = column.id === LOOSE;
  /* the header is the handle: drag it sideways to reorder the groups */
  const handle = {
    ...lane.attributes,
    ...lane.listeners,
    title: t("tk.dragLane"),
    className: "cursor-grab active:cursor-grabbing",
  };
  return (
    <section
      ref={lane.setNodeRef}
      style={{ transform: CSS.Translate.toString(lane.transform), transition: lane.transition }}
      className={cn(
        "flex w-72 shrink-0 flex-col rounded-2xl border transition-colors",
        isLoose ? "border-dashed bg-transparent" : "bg-muted/50",
        isOver && "border-primary/40 bg-primary/5",
        lane.isDragging && "opacity-40",
      )}
    >
      {isLoose ? (
        <div {...handle} className={cn("flex items-center gap-2 px-3.5 pt-3 pb-2", handle.className)}>
          <span className="border-muted-foreground/60 size-2 shrink-0 rounded-full border border-dashed" />
          <span className="text-sm font-semibold">{t("tk.noStatus")}</span>
          <span className="text-muted-foreground text-xs tabular-nums">{ids.length}</span>
        </div>
      ) : (
        <div {...handle}>
          <ColumnHeader column={column} index={index} board={board} count={ids.length} actions={actions} />
        </div>
      )}
      <SortableContext id={column.id} items={ids} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="flex min-h-16 flex-col gap-2 px-2 pb-2">
          {ids.map((id) => {
            const task = byId.get(id);
            return task ? (
              <SortableCard
                key={id}
                task={task}
                board={board}
                actions={actions}
                locale={locale}
                done={isDone(column)}
                onOpen={() => onOpen(task)}
              />
            ) : null;
          })}
        </div>
      </SortableContext>
      <button
        type="button"
        onClick={() => actions.add(isLoose ? NO_STATUS : column.id)}
        className="text-muted-foreground hover:text-foreground hover:bg-muted mx-2 mb-2 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm transition-colors [&>svg]:size-4"
      >
        <Plus />
        {t("tk.add")}
      </button>
    </section>
  );
}

function SortableCard({
  task,
  board,
  actions,
  locale,
  done,
  onOpen,
}: {
  task: Task;
  board: Board;
  actions: Actions;
  locale: string;
  done: boolean;
  onOpen: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const menu = useTaskMenu();
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("group/task relative rounded-xl", isDragging && "opacity-40")}
      {...attributes}
      {...listeners}
      onContextMenu={menu.onContextMenu}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onOpen();
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          actions.remove(task).catch((x) => toast.error((x as Error).message));
        } else listeners?.onKeyDown?.(e);
      }}
    >
      <TaskCard task={task} locale={locale} done={done} onOpen={onOpen} />
      {menu.button("absolute top-2 right-2 bg-card")}
      <TaskActions task={task} board={board} actions={actions} onOpen={onOpen} at={menu.at} onClose={menu.close} />
    </div>
  );
}

function TaskCard({
  task,
  locale,
  done,
  onOpen,
  overlay,
}: {
  task: Task;
  locale: string;
  done: boolean;
  onOpen?: () => void;
  overlay?: boolean;
}) {
  const list = checklist(task.body);
  const due = task.due ? dueLabel(task.due, locale) : null;
  return (
    <div
      onClick={onOpen}
      className={cn(
        "bg-card hover:border-primary/40 w-full cursor-grab rounded-xl border p-3 text-left shadow-xs transition-[border-color,box-shadow] hover:shadow-sm active:cursor-grabbing",
        overlay && "rotate-2 shadow-lg",
      )}
    >
      {task.labels.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {task.labels.map((l) => (
            <LabelChip key={l} name={l} />
          ))}
        </div>
      )}
      <div
        className={cn(
          "line-clamp-4 pr-5 text-sm leading-snug wrap-anywhere",
          done && "text-muted-foreground line-through decoration-muted-foreground/40",
        )}
      >
        {taskName(task)}
      </div>
      {(!done || task.priority || due || list || task.body || !!task.comments || task.madeBy) && (
        <div className="text-muted-foreground mt-1.5 min-h-6 flex flex-wrap items-center gap-1.5 text-[0.7rem] [&_svg]:size-3">
          {task.priority && (
            <span className={cn("rounded-full px-1.5 py-0.5 font-medium", PRIORITY_CLS[task.priority])}>
              {t(`tk.pr.${task.priority}`)}
            </span>
          )}
          {due && (
            <span className={cn("inline-flex items-center gap-1", due.late && !done && "text-destructive font-medium")}>
              <CalendarClock />
              {due.text}
            </span>
          )}
          {list && (
            <span className={cn("inline-flex items-center gap-1", list.done === list.total && "text-success")}>
              <ListChecks />
              {list.done}/{list.total}
            </span>
          )}
          {task.title && task.body && !list && (
            <span className="inline-flex items-center" title={t("tk.hasDescription")}>
              <AlignLeft />
            </span>
          )}
          {!!task.comments && (
            <span className="inline-flex items-center gap-1" title={t("tp.commentsN", { n: task.comments })}>
              <MessageSquare />
              {task.comments}
            </span>
          )}
          <MadeBy by={task.madeBy} />
          <TaskBolt task={task} done={done} className="-mr-1 ml-auto" />
        </div>
      )}
    </div>
  );
}

/* ---------- columns ---------- */

function ColumnHeader({
  column,
  index,
  board,
  count,
  actions,
}: {
  column: Column;
  index: number;
  board: Board;
  count: number;
  actions: Actions;
}) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(colName(column));
  const [removing, setRemoving] = useState(false);
  const cols = board.columns;
  const set = (next: Column[], moveTo?: string) => {
    setMenu(false);
    return actions.columns(next, moveTo);
  };
  const swap = (d: -1 | 1) => {
    const next = [...cols];
    [next[index], next[index + d]] = [next[index + d]!, next[index]!];
    set(next);
  };
  const rename = () => {
    setRenaming(false);
    const clean = name.trim();
    if (!clean || clean === colName(column)) return setName(colName(column));
    set(cols.map((c) => (c.id === column.id ? { ...c, name: clean } : c)));
  };
  return (
    <div className="relative flex items-center gap-2 px-3 pt-3 pb-2">
      <span
        className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT[column.category])}
        title={t(`tk.cat.${column.category}`)}
      />
      {renaming ? (
        <input
          autoFocus
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename();
            if (e.key === "Escape") {
              setRenaming(false);
              setName(colName(column));
            }
          }}
          className="bg-background focus:ring-ring/40 min-w-0 flex-1 rounded-md border px-1.5 py-0.5 text-sm font-semibold outline-none focus:ring-2"
        />
      ) : (
        <h3 className="min-w-0 truncate text-sm font-semibold" onDoubleClick={() => setRenaming(true)}>
          {colName(column)}
        </h3>
      )}
      <span className="text-muted-foreground bg-background rounded-full px-1.5 text-xs tabular-nums">{count}</span>
      <Button
        size="icon-sm"
        variant="ghost"
        className="ml-auto size-7"
        aria-label={t("tk.colMenu")}
        onClick={() => setMenu((m) => !m)}
      >
        <MoreHorizontal />
      </Button>
      <AnimatePresence>
        {menu && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenu(false)} />
            <motion.div
              initial={{ opacity: 0, y: -4, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.97 }}
              transition={{ duration: 0.12 }}
              className="bg-popover absolute top-11 right-2 z-40 w-56 rounded-xl border p-1 shadow-lg"
            >
              <MenuItem
                icon={<Pencil />}
                onClick={() => {
                  setMenu(false);
                  setRenaming(true);
                }}
              >
                {t("tk.rename")}
              </MenuItem>
              <div className="text-muted-foreground px-2.5 pt-1.5 pb-1 text-[0.68rem] font-semibold tracking-wide uppercase">
                {t("tk.category")}
              </div>
              {CATEGORIES.map((cat) => (
                <MenuItem
                  key={cat}
                  icon={<span className={cn("ml-1 size-2 rounded-full", CATEGORY_DOT[cat])} />}
                  onClick={() => set(cols.map((c) => (c.id === column.id ? { ...c, category: cat } : c)))}
                >
                  <span className="flex-1">{t(`tk.cat.${cat}`)}</span>
                  {column.category === cat && <Check className="size-3.5" />}
                </MenuItem>
              ))}
              <div className="my-1 border-t" />
              <MenuItem icon={<ArrowLeft />} disabled={index === 0} onClick={() => swap(-1)}>
                {t("tk.moveLeft")}
              </MenuItem>
              <MenuItem icon={<ArrowRight />} disabled={index === cols.length - 1} onClick={() => swap(1)}>
                {t("tk.moveRight")}
              </MenuItem>
              <div className="my-1 border-t" />
              <MenuItem
                icon={<Trash2 />}
                danger
                disabled={cols.length === 1}
                onClick={() => {
                  setMenu(false);
                  count ? setRemoving(true) : set(cols.filter((c) => c.id !== column.id));
                }}
              >
                {t("tk.removeColumn")}
              </MenuItem>
            </motion.div>
          </>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {removing && (
          <RemoveColumn
            column={column}
            board={board}
            count={count}
            onCancel={() => setRemoving(false)}
            onConfirm={async (to) => {
              setRemoving(false);
              await set(
                cols.filter((c) => c.id !== column.id),
                to,
              );
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export function MenuItem({
  icon,
  children,
  onClick,
  disabled,
  danger,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors disabled:pointer-events-none disabled:opacity-40 [&>svg]:size-4",
        danger ? "text-destructive hover:bg-destructive/10" : "hover:bg-muted",
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function RemoveColumn({
  column,
  board,
  count,
  onCancel,
  onConfirm,
}: {
  column: Column;
  board: Board;
  count: number;
  onCancel: () => void;
  onConfirm: (to: string) => Promise<void>;
}) {
  const others = board.columns.filter((c) => c.id !== column.id);
  const [to, setTo] = useState(others[0]!.id);
  return (
    <Modal
      title={t("tk.removeTitle", { name: colName(column) })}
      onClose={onCancel}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {t("set.discard")}
          </Button>
          <Button variant="destructive" onClick={() => onConfirm(to)}>
            {t("tk.removeColumn")}
          </Button>
        </>
      }
    >
      <p className="text-muted-foreground text-sm">{t("tk.removeBody", { n: count })}</p>
      <Select
        value={to}
        onChange={setTo}
        ariaLabel={t("tk.column")}
        options={others.map((c) => ({
          value: c.id,
          label: (
            <>
              <span className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT[c.category])} />
              {colName(c)}
            </>
          ),
        }))}
      />
    </Modal>
  );
}

function NewColumn({ board, actions }: { board: Board; actions: Actions }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState("");
  if (board.columns.length >= 12) return null;
  const add = async () => {
    const name = v.trim();
    if (!name) return setOpen(false);
    const base =
      name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 28) || "col";
    let id = base;
    let n = 2;
    while (board.columns.some((c) => c.id === id)) id = `${base}-${n++}`;
    setV("");
    setOpen(false);
    /* a new column goes before the done ones, where work moves through */
    const firstDone = board.columns.findIndex(isDone);
    const next = [...board.columns];
    next.splice(firstDone === -1 ? next.length : firstDone, 0, { id, name, category: "doing" });
    await actions.columns(next);
  };
  return open ? (
    <div className="bg-muted/50 w-72 shrink-0 rounded-2xl border p-3">
      <input
        autoFocus
        value={v}
        maxLength={40}
        placeholder={t("tk.columnName")}
        onChange={(e) => setV(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
          if (e.key === "Escape") {
            setV("");
            setOpen(false);
          }
        }}
        className={cn(inputCls, "h-9")}
      />
    </div>
  ) : (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="text-muted-foreground hover:text-foreground hover:bg-muted/50 flex w-72 shrink-0 items-center gap-1.5 rounded-2xl border border-dashed px-4 py-3 text-sm transition-colors [&>svg]:size-4"
    >
      <Plus />
      {t("tk.addColumn")}
    </button>
  );
}

/* ---------- list ---------- */

function ListRow({
  task,
  done,
  board,
  actions,
  onOpen,
  children,
}: {
  task: Task;
  done: boolean;
  board: Board;
  actions: Actions;
  onOpen: () => void;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const menu = useTaskMenu();
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      onContextMenu={menu.onContextMenu}
      className={cn(
        "group/task hover:bg-muted/40 relative flex cursor-grab items-center gap-3 px-4 py-2.5 transition-colors active:cursor-grabbing",
        isDragging && "opacity-35",
      )}
      onKeyDown={(e) => {
        if (e.key === "Delete" && (e.target as Element).closest("li") === e.currentTarget)
          actions.remove(task).catch((x) => toast.error((x as Error).message));
        else listeners?.onKeyDown?.(e);
      }}
    >
      <GripVertical
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-0.5 size-3.5 -translate-y-1/2 opacity-0 transition-opacity group-hover/task:opacity-50"
        aria-hidden="true"
      />
      {children}
      <TaskBolt task={task} done={done} />
      {menu.button("shrink-0")}
      <TaskActions task={task} board={board} actions={actions} onOpen={onOpen} at={menu.at} onClose={menu.close} />
    </li>
  );
}

/* a List group that can be dragged by its header, and whose list accepts task drops */
function SortGroup({
  id,
  dropId,
  header,
  children,
}: {
  id: string;
  dropId: string;
  header: ReactNode;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: dropId });
  return (
    <section
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("space-y-1.5", isDragging && "opacity-40")}
    >
      <h3
        {...attributes}
        {...listeners}
        title={t("tk.dragLane")}
        className="text-muted-foreground flex w-fit cursor-grab items-center gap-2 rounded-md px-1 text-xs font-semibold tracking-wide uppercase active:cursor-grabbing"
      >
        {header}
      </h3>
      <div ref={setDropRef} className={cn("rounded-2xl transition-colors", isOver && "ring-primary/40 ring-1")}>
        {children}
      </div>
    </section>
  );
}

function ListView({
  board,
  locale,
  actions,
  onOpen,
}: {
  board: Board;
  locale: string;
  actions: Actions;
  onOpen: (t: Task) => void;
}) {
  const lane = (id: string) => (id === NO_STATUS ? LOOSE : id);
  const arranged = useMemo(
    (): Record<string, string[]> =>
      Object.fromEntries([
        [LOOSE, board.tasks.filter((x) => !x.column).map((x) => x.id)],
        ...board.columns.map((c) => [c.id, board.tasks.filter((x) => x.column === c.id).map((x) => x.id)]),
      ]),
    [board],
  );
  const [cols, setCols] = useState(arranged);
  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const [draggingLane, setDraggingLane] = useState<string | null>(null);
  useEffect(() => {
    if (!activeTask) setCols(arranged);
  }, [arranged, activeTask]);

  const byId = useMemo(() => new Map(board.tasks.map((x) => [x.id, x])), [board.tasks]);
  const hasLoose = (cols[LOOSE]?.length ?? 0) > 0 || board.tasks.some((x) => !x.column);
  const groups: { id: string; laneId: string; name: string; dot: string; done: boolean; ids: string[] }[] = [
    {
      id: NO_STATUS,
      laneId: LOOSE,
      name: t("tk.noStatus"),
      dot: "border border-dashed border-muted-foreground/60",
      done: false,
      ids: cols[LOOSE] ?? [],
    },
    ...board.columns.map((c) => ({
      id: c.id,
      laneId: c.id,
      name: colName(c),
      dot: CATEGORY_DOT[c.category],
      done: isDone(c),
      ids: cols[c.id] ?? [],
    })),
  ].filter((g) => g.id !== NO_STATUS || hasLoose);
  /* the groups in the project's order ("No status" at its saved place); drag a group's header to move it, or drag any task row */
  const order = laneIds(board, hasLoose);
  groups.sort((a, z) => order.indexOf(a.laneId) - order.indexOf(z.laneId));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const colOf = (id: string) => (id in cols ? id : Object.keys(cols).find((c) => cols[c]!.includes(id)));
  const collide: CollisionDetection = (args) => {
    if (String(args.active.id).startsWith("lane:")) return pointerLane("y")(args);
    return closestCorners({
      ...args,
      droppableContainers: args.droppableContainers.filter((d) => !String(d.id).startsWith("lane:")),
    });
  };

  const onStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    if (id.startsWith("lane:")) setDraggingLane(id.slice(5));
    else setActiveTask(byId.get(id) ?? null);
  };
  const onOver = (e: DragOverEvent) => {
    if (String(e.active.id).startsWith("lane:")) return;
    const from = colOf(String(e.active.id));
    const to = e.over ? colOf(String(e.over.id)) : undefined;
    if (!from || !to || from === to) return;
    setCols((c) => {
      const moving = String(e.active.id);
      const dest = c[to]!.filter((x) => x !== moving);
      const overIndex = dest.indexOf(String(e.over!.id));
      dest.splice(overIndex >= 0 ? overIndex : dest.length, 0, moving);
      return { ...c, [from]: c[from]!.filter((x) => x !== moving), [to]: dest };
    });
  };
  const onEnd = (e: DragEndEvent) => {
    if (draggingLane) {
      const laneMoving = draggingLane;
      setDraggingLane(null);
      const from = order.indexOf(laneMoving),
        to = e.over ? order.indexOf(String(e.over.id).replace(/^lane:/, "")) : -1;
      if (from >= 0 && to >= 0 && from !== to)
        actions.lanes(arrayMove(order, from, to)).catch((x) => toast.error((x as Error).message));
      return;
    }
    const task = activeTask;
    setActiveTask(null);
    if (!task || !e.over) return setCols(arranged);
    const laneKey = colOf(String(e.over.id));
    if (!laneKey) return setCols(arranged);
    const to = laneKey === LOOSE ? NO_STATUS : laneKey;
    let ids = cols[laneKey]!;
    const from = ids.indexOf(task.id);
    const overIndex = ids.indexOf(String(e.over.id));
    if (from >= 0 && overIndex >= 0 && from !== overIndex) {
      ids = arrayMove(ids, from, overIndex);
      setCols((c) => ({ ...c, [laneKey]: ids }));
    }
    const laneTasks = ids.map((id) => byId.get(id)).filter((x): x is Task => !!x);
    const patches = orderUpdates(
      laneTasks.map((x) => ({ projectId: "_", id: x.id, order: x.order })),
      `_/${task.id}`,
    );
    const updates = patches.map((p) => ({ id: p.id, order: p.order, ...(p.id === task.id ? { column: to } : {}) }));
    if (task.column !== to && !updates.some((u) => u.id === task.id)) {
      updates.push({ id: task.id, column: to, order: task.order });
    }
    if (!updates.length) return;
    actions.reorder(updates);
  };

  return (
    <div className="space-y-5">
      {!hasLoose && (
        <button
          type="button"
          onClick={() => actions.add(NO_STATUS)}
          className="bg-card text-muted-foreground hover:text-foreground hover:border-primary/40 flex w-full cursor-pointer items-center gap-2 rounded-2xl border px-4 py-3 text-sm shadow-xs transition-colors [&>svg]:size-4"
        >
          <Plus />
          {t("tk.add")}
          <span className="ml-auto text-xs opacity-70">C</span>
        </button>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={collide}
        onDragStart={onStart}
        onDragOver={onOver}
        onDragEnd={onEnd}
        onDragCancel={() => {
          setActiveTask(null);
          setDraggingLane(null);
          setCols(arranged);
        }}
      >
        <SortableContext items={groups.map((g) => `lane:${lane(g.id)}`)} strategy={verticalListSortingStrategy}>
          {groups.map((g) => (
            <SortGroup
              key={g.id || "none"}
              id={`lane:${lane(g.id)}`}
              dropId={g.laneId}
              header={
                <>
                  <span className={cn("size-2 shrink-0 rounded-full", g.dot)} />
                  {g.name}
                  <span className="bg-muted rounded-full px-1.5 tabular-nums">{g.ids.length}</span>
                </>
              }
            >
              <SortableContext id={g.laneId} items={g.ids} strategy={verticalListSortingStrategy}>
                <ul className="bg-card divide-y overflow-hidden rounded-2xl border shadow-xs">
                  {g.ids.map((id) => {
                    const task = byId.get(id);
                    if (!task) return null;
                    const due = task.due ? dueLabel(task.due, locale) : null;
                    const list = checklist(task.body);
                    return (
                      <ListRow
                        key={task.id}
                        task={task}
                        done={g.done}
                        board={board}
                        actions={actions}
                        onOpen={() => onOpen(task)}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={g.done}
                          aria-label={t("tk.toggle")}
                          onClick={() => actions.toggle(task)}
                          className={cn(
                            "grid size-5 shrink-0 cursor-pointer place-items-center rounded-md border-2 transition-colors",
                            g.done
                              ? "border-success bg-success text-white"
                              : "border-muted-foreground/40 hover:border-primary",
                          )}
                        >
                          {g.done && <Check className="size-3" strokeWidth={3} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpen(task)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                        >
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-sm",
                              g.done && "text-muted-foreground line-through decoration-muted-foreground/40",
                            )}
                          >
                            {taskName(task)}
                          </span>
                          <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs [&_svg]:size-3.5">
                            {task.labels.slice(0, 3).map((l) => (
                              <LabelChip key={l} name={l} />
                            ))}
                            <MadeBy by={task.madeBy} />
                            {!!task.comments && (
                              <span className="inline-flex items-center gap-1">
                                <MessageSquare />
                                {task.comments}
                              </span>
                            )}
                            {list && (
                              <span className="inline-flex items-center gap-1">
                                <ListChecks />
                                {list.done}/{list.total}
                              </span>
                            )}
                            {task.priority && (
                              <span
                                className={cn(
                                  "rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium",
                                  PRIORITY_CLS[task.priority],
                                )}
                              >
                                {t(`tk.pr.${task.priority}`)}
                              </span>
                            )}
                            {due && (
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1",
                                  due.late && !g.done && "text-destructive font-medium",
                                )}
                              >
                                <CalendarClock />
                                {due.text}
                              </span>
                            )}
                          </span>
                        </button>
                      </ListRow>
                    );
                  })}
                  <li>
                    <button
                      type="button"
                      onClick={() => actions.add(g.id)}
                      className="text-muted-foreground hover:text-foreground hover:bg-muted/40 flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-sm transition-colors"
                    >
                      <Plus className="size-5 shrink-0 p-0.5" />
                      {t("tk.add")}
                    </button>
                  </li>
                </ul>
              </SortableContext>
            </SortGroup>
          ))}
        </SortableContext>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
          {draggingLane && <LaneChip id={draggingLane} board={board} count={cols[draggingLane]?.length ?? 0} />}
          {activeTask && (
            <div className="bg-card flex rotate-1 cursor-grabbing items-center gap-3 rounded-xl border px-4 py-2.5 text-sm shadow-lg">
              <GripVertical className="text-muted-foreground size-3.5 shrink-0" />
              <span className="truncate font-medium">{taskName(activeTask)}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

/* ---------- one task ---------- */

/* labels of a task: chips, and a field that adds on Enter or comma, suggesting the project's other labels */
export function LabelsField({
  value,
  all,
  onChange,
}: {
  value: string[];
  all: string[];
  onChange: (v: string[]) => void;
}) {
  const [v, setV] = useState("");
  const listId = useId();
  const add = (raw: string) => {
    const l = raw.trim().replace(/\s+/g, " ").slice(0, 24);
    if (l && !value.some((x) => x.toLowerCase() === l.toLowerCase()) && value.length < 8) onChange([...value, l]);
    setV("");
  };
  return (
    <div className={cn(inputCls, "flex min-h-9 flex-wrap items-center gap-1.5 py-1.5")}>
      {value.map((l) => (
        <LabelChip key={l} name={l} onRemove={() => onChange(value.filter((x) => x !== l))} />
      ))}
      <input
        value={v}
        list={listId}
        onChange={(e) => {
          if (e.target.value.endsWith(",")) add(e.target.value.slice(0, -1));
          else setV(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(v);
          }
          if (e.key === "Backspace" && !v && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => v.trim() && add(v)}
        placeholder={value.length ? "" : t("tk.labelsPlaceholder")}
        className="min-w-24 flex-1 bg-transparent text-sm outline-none"
      />
      <datalist id={listId}>
        {all
          .filter((l) => !value.includes(l))
          .map((l) => (
            <option key={l} value={l} />
          ))}
      </datalist>
    </div>
  );
}

/* ---------- a task's quick actions: "⋯" on hover and the right click (the Jira/Linear/Trello pattern) ---------- */

type MenuAt = { x: number; y: number } | null;
export function TaskActions({
  task,
  board,
  actions,
  onOpen,
  at,
  onClose,
}: {
  task: Task;
  board: Board;
  actions: Actions;
  onOpen: () => void;
  at: MenuAt;
  onClose: () => void;
}) {
  const intent = useTaskIntent(task);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!at) {
      setPos(null);
      return;
    }
    const w = 224,
      h = ref.current?.offsetHeight ?? 260;
    setPos({
      left: Math.min(at.x, window.innerWidth - w - 8),
      top: at.y + h > window.innerHeight - 8 ? Math.max(8, at.y - h) : at.y,
    });
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const scroll = () => onClose();
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [at, onClose]);
  if (typeof document === "undefined") return null;
  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return createPortal(
    <AnimatePresence>
      {at && (
        <motion.div
          ref={ref}
          role="menu"
          initial={{ opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.97 }}
          transition={{ duration: 0.12 }}
          style={{ position: "fixed", left: pos?.left ?? at.x, top: pos?.top ?? at.y, transformOrigin: "top left" }}
          className="bg-popover text-popover-foreground z-[100] w-56 rounded-xl border p-1 shadow-lg"
          onContextMenu={(e) => e.preventDefault()}
        >
          <MenuItem icon={<ExternalLink />} onClick={go(onOpen)}>
            {t("tc.open")}
          </MenuItem>
          {intent && (
            <MenuItem icon={<Zap />} onClick={go(intent.run)}>
              {intent.label}
            </MenuItem>
          )}
          <div className="text-muted-foreground px-2.5 pt-2 pb-1 text-[0.68rem] font-semibold tracking-wide uppercase">
            {t("tc.moveTo")}
          </div>
          <button
            type="button"
            role="menuitem"
            disabled={!task.column}
            onClick={go(() => {
              const last = board.tasks.filter((x) => !x.column).at(-1);
              actions.move(task, NO_STATUS, last ? Math.floor(last.order) + 1 : 1);
            })}
            className="hover:bg-muted flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm disabled:cursor-default disabled:hover:bg-transparent"
          >
            <span className="border-muted-foreground/60 size-2 rounded-full border border-dashed" />
            <span className="flex-1 truncate">{t("tk.noStatus")}</span>
            {!task.column && <Check className="text-primary size-4" />}
          </button>
          {board.columns.map((c) => (
            <button
              key={c.id}
              type="button"
              role="menuitem"
              disabled={c.id === task.column}
              onClick={go(() => {
                const last = board.tasks.filter((x) => x.column === c.id).at(-1);
                actions.move(task, c.id, last ? Math.floor(last.order) + 1 : 1);
              })}
              className="hover:bg-muted flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm disabled:cursor-default disabled:opacity-100 disabled:hover:bg-transparent"
            >
              <span className={cn("size-2 rounded-full", CATEGORY_DOT[c.category])} />
              <span className="flex-1 truncate">{colName(c)}</span>
              {c.id === task.column && <Check className="text-primary size-4" />}
            </button>
          ))}
          <div className="bg-border my-1 h-px" />
          <MenuItem
            icon={<Trash2 />}
            danger
            onClick={go(() => {
              actions.remove(task).catch((e) => toast.error((e as Error).message));
            })}
          >
            {t("tk.delete")}
            <span className="text-muted-foreground ml-auto text-[0.68rem]">Del</span>
          </MenuItem>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/* the "⋯" button and the right click, for a card or a row */
export function useTaskMenu() {
  const [at, setAt] = useState<MenuAt>(null);
  return {
    at,
    close: () => setAt(null),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      setAt({ x: e.clientX, y: e.clientY });
    },
    button: (className?: string) => (
      <button
        type="button"
        aria-label={t("tp.more")}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.right - 224, y: r.bottom + 4 });
        }}
        className={cn(
          "text-muted-foreground hover:text-foreground hover:bg-muted grid size-6 place-items-center rounded-md opacity-0 transition-opacity group-hover/task:opacity-100 focus-visible:opacity-100 [&>svg]:size-4",
          at && "opacity-100",
          className,
        )}
      >
        <MoreHorizontal />
      </button>
    ),
  };
}
