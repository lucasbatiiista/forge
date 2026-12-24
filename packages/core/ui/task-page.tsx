"use client";
import { t } from "@forge/shared";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Link2,
  ListChecks,
  Maximize2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
/* A task's own page (/projects/<id>/tasks/<task>), the Jira issue view: read first, edit in place. Title, description
   (formatted; a click writes in it and it saves by itself; ticking a checklist item saves at once), comments, and a details side card
   whose fields save as soon as they change. */
import { DatePicker, formatDate } from "@/components/ui/date-picker";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { navTo, RootCrumbs } from "./crumbs";
import { MadeBy } from "./made-by";
import { SaveBadge, type SaveState } from "./notes";
import { Avatar, useProfile } from "./profile";
import { RichEditor } from "./rich-editor";
import { TaskIntentAction } from "./task-intent";
import {
  api,
  type Board,
  CATEGORY_DOT,
  type Column,
  checklist,
  colName,
  dueLabel,
  isDone,
  LabelsField,
  openTask,
  PRIORITY_CLS,
  type Task,
  taskName,
  taskPath,
  useBoard,
} from "./tasks";

type Comment = {
  id: string;
  author: string;
  machine: string;
  created: string;
  edited: string | null;
  body: string;
  madeBy?: string | null;
};

function when(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const mins = Math.round((Date.now() - d.getTime()) / 60_000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (mins < 1) return t("tp.now");
  if (mins < 60) return rtf.format(-mins, "minute");
  if (mins < 60 * 24) return rtf.format(-Math.round(mins / 60), "hour");
  if (mins < 60 * 24 * 7) return rtf.format(-Math.round(mins / 1440), "day");
  return d.toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}
const fullDate = (iso: string, locale: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
};

/* the task's data and its writes, shared by the page and the modal */
function useTask(projectId: string, taskId: string, tick: unknown) {
  const { board, change, load } = useBoard(projectId, tick);
  const task = board?.tasks.find((x) => x.id === taskId) ?? null;
  const url = `/api/projects/${projectId}/tasks/${taskId}`;
  /* fields save at once (the Jira way); the screen changes first, the file follows */
  const patch = (p: Partial<Task>, okToast?: string) =>
    change(
      (b) => ({ ...b, tasks: b.tasks.map((x) => (x.id === taskId ? { ...x, ...p } : x)) }),
      async () => {
        await api(url, "PATCH", p);
        if (okToast) toast.success(okToast);
      },
    );
  /* the description says when it could not be saved, so that what was written stays on screen */
  const saveBody = async (body: string, base?: string) => {
    let failed: unknown;
    await change(
      (b) => ({ ...b, tasks: b.tasks.map((x) => (x.id === taskId ? { ...x, body } : x)) }),
      async () => {
        try {
          await api(url, "PATCH", { body, base_body: base });
        } catch (e) {
          failed = e;
        }
      },
    );
    if (failed) throw failed;
  };
  const remove = async (after: () => void) => {
    if (!task) return;
    try {
      await api(url, "DELETE");
    } catch (e) {
      return void toast.error((e as Error).message);
    }
    after();
    toast(t("tk.deleted", { title: taskName(task, 80) }), {
      action: {
        label: t("toast.undo"),
        onClick: () => {
          api(`/api/projects/${projectId}/tasks`, "POST", { ...task }).then(
            () => openTask(projectId, task.id),
            (e) => toast.error((e as Error).message),
          );
        },
      },
    });
  };
  return { board, task, load, patch, saveBody, remove };
}

const copyLink = (projectId: string, tid: string) => {
  navigator.clipboard.writeText(location.origin + taskPath(projectId, tid));
  toast(t("tp.linkCopied"));
};

/* the full page: breadcrumb, then the task */
export function TaskPage({
  projectId,
  projectName,
  taskId,
  tick,
  locale,
  onProject,
  onTasks,
}: {
  projectId: string;
  projectName: string;
  taskId: string;
  tick: unknown;
  locale: string;
  onProject: () => void;
  onTasks: () => void;
}) {
  const x = useTask(projectId, taskId, tick);
  useEffect(() => {
    if (x.task) document.title = `${taskName(x.task, 80)} · ${projectName} · Forge`;
  }, [x.task?.title, x.task?.body, projectName]);
  if (!x.board) return null;
  if (!x.task) return <Gone onBack={onTasks} />;
  return (
    <div className="space-y-6" data-task-page={taskId}>
      <Crumbs projectName={projectName} title={taskName(x.task)} onProject={onProject} onTasks={onTasks} />
      <TaskContent
        projectId={projectId}
        task={x.task}
        board={x.board}
        tick={tick}
        locale={locale}
        patch={x.patch}
        saveBody={x.saveBody}
        load={x.load}
        tools={<PageTools projectId={projectId} taskId={taskId} onDelete={() => x.remove(onTasks)} />}
      />
    </div>
  );
}

const Crumbs = ({
  projectName,
  title,
  onProject,
  onTasks,
}: {
  projectName: string;
  title: string;
  onProject?: () => void;
  onTasks?: () => void;
}) => (
  <nav className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-sm">
    <RootCrumbs />
    <button type="button" onClick={onProject} className="hover:text-foreground truncate">
      {projectName}
    </button>
    <ChevronRight className="size-3.5 shrink-0" />
    <button type="button" onClick={onTasks} className="hover:text-foreground shrink-0">
      {t("tk.tab")}
    </button>
    <ChevronRight className="size-3.5 shrink-0" />
    <span className="text-foreground truncate">{title}</span>
  </nav>
);
const PageTools = ({ projectId, taskId, onDelete }: { projectId: string; taskId: string; onDelete: () => void }) => (
  <>
    <Button size="sm" variant="ghost" onClick={() => copyLink(projectId, taskId)}>
      <Link2 />
      {t("tp.copyLink")}
    </Button>
    <MoreMenu onDelete={onDelete} />
  </>
);

/* the quick view (Jira's issue modal): the same content, with "Open full page" at the top */
/* Motion: the modal grows out of the card or row that was clicked, and "Open full page" grows it over the content
   area until it is the page (then the page takes its place under a short fade). */
const GROW = { type: "spring", stiffness: 300, damping: 34, mass: 0.9 } as const;

export function TaskModal({
  projectId,
  projectName,
  taskId,
  from,
  tick,
  locale,
  onClose,
}: {
  projectId: string;
  projectName: string;
  taskId: string;
  from?: DOMRect | null;
  tick: unknown;
  locale: string;
  onClose: () => void;
}) {
  const x = useTask(projectId, taskId, tick);
  const [card, animate] = useAnimate<HTMLDivElement>();
  const overlay = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<"opening" | "open" | "expanding">("opening");
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[data-popover]")) return;
      const el = e.target;
      if (el instanceof Element && el.closest("input, textarea, select, [contenteditable=true]")) return; // Esc leaves the field first
      onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  /* opening: once the task is loaded (so the card has its real size), grow it from where it was clicked */
  const ready = !!x.board;
  useLayoutEffect(() => {
    const el = card.current;
    if (!ready || !el || phase !== "opening") return;
    const to = el.getBoundingClientRect();
    const show = () => setPhase("open");
    if (reduced || !from || !to.width || !to.height) {
      animate(
        el,
        { opacity: [0, 1], y: [10, 0], scale: [0.985, 1] },
        { type: "spring", stiffness: 420, damping: 34 },
      ).then(show);
      return;
    }
    /* uniform scale (never stretched) from the point that was clicked, with a fade: it comes from there, calmly */
    const ox = Math.min(Math.max(from.left + from.width / 2 - to.left, 0), to.width);
    const oy = Math.min(Math.max(from.top + from.height / 2 - to.top, 0), to.height);
    el.style.transformOrigin = `${ox}px ${oy}px`;
    animate(el, { scale: [0.92, 1], opacity: [0, 1] }, { duration: 0.32, ease: [0.16, 1, 0.3, 1] }).then(show);
    animate(el.querySelector("[data-modal-body]")!, { opacity: [0, 1] }, { duration: 0.24, delay: 0.06 });
  }, [ready]);

  const go = () => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: taskPath(projectId, taskId) }));
  /* expanding: the card leaves the flow at the same spot and grows to the content area (main), losing its frame */
  const expand = async () => {
    const el = card.current;
    const main = document.querySelector("main");
    if (reduced || !el || !main) {
      onClose();
      go();
      return;
    }
    const a = el.getBoundingClientRect();
    const b = main.getBoundingClientRect();
    setPhase("expanding");
    Object.assign(el.style, {
      position: "fixed",
      left: `${a.left}px`,
      top: `${a.top}px`,
      width: `${a.width}px`,
      height: `${a.height}px`,
      maxWidth: "none",
      margin: "0",
      transform: "none",
    });
    if (overlay.current)
      animate(overlay.current, { backgroundColor: "rgba(0,0,0,0)", backdropFilter: "blur(0px)" }, { duration: 0.3 });
    const bar = el.querySelector<HTMLElement>("[data-modal-bar]")!;
    animate(
      bar,
      { opacity: 0, height: [bar.offsetHeight, 0], paddingTop: 0, paddingBottom: 0, borderBottomWidth: 0 },
      GROW,
    );
    await animate(
      el,
      {
        left: b.left,
        top: b.top,
        width: b.width,
        height: b.height,
        borderRadius: 0,
        borderColor: "rgba(0,0,0,0)",
        borderWidth: 0,
        boxShadow: "0 0 0 0 rgba(0,0,0,0)",
      },
      GROW,
    );
    /* the page renders under the modal (same content, same place); the modal leaves only once the page is drawn,
       at once, so there is no blank frame in between */
    go();
    const t0 = performance.now();
    const until = () => {
      const page = !!document.querySelector(`[data-task-page="${taskId}"] h1`);
      if (page || performance.now() - t0 > 600) onClose();
      else requestAnimationFrame(until);
    };
    requestAnimationFrame(until);
  };

  return (
    <motion.div
      ref={overlay}
      className="fixed inset-0 z-50 overflow-y-auto bg-black/50 backdrop-blur-[2px]"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: phase === "expanding" ? 0 : 0.15 } }}
      transition={{ duration: 0.18 }}
    >
      {/* centered vertically; a taller task scrolls the overlay instead of being cut at the top */}
      <div
        className="flex min-h-full items-center justify-center px-4 py-[4vh]"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <motion.div
          ref={card}
          role="dialog"
          aria-modal="true"
          aria-label={x.task ? taskName(x.task) : t("tk.task")}
          initial={{ opacity: 0 }}
          exit={phase === "expanding" ? undefined : { opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.15 } }}
          className={cn(
            "bg-background w-full max-w-6xl overflow-hidden rounded-2xl border shadow-2xl",
            phase === "expanding" && "flex flex-col",
          )}
        >
          <div data-modal-bar className="bg-card/60 flex shrink-0 items-center gap-1 border-b px-4 py-2">
            <nav className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-sm">
              {projectId.startsWith("_") ? (
                <>
                  <RootCrumbs before={onClose} section={{ label: t("nav.tasks"), path: "/tasks" }} />
                  <span className="truncate">{t("scope.none")}</span>
                </>
              ) : (
                <>
                  <RootCrumbs before={onClose} />
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navTo(`/projects/${projectId}`);
                    }}
                    className="hover:text-foreground truncate transition-colors"
                  >
                    {projectName}
                  </button>
                  <ChevronRight className="size-3.5 shrink-0" />
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navTo(`/projects/${projectId}/tasks`);
                    }}
                    className="hover:text-foreground shrink-0 transition-colors"
                  >
                    {t("tk.tab")}
                  </button>
                </>
              )}
            </nav>
            <span className="ml-auto flex items-center gap-0.5">
              {!projectId.startsWith("_") && (
                <>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title={t("tp.expand")}
                    aria-label={t("tp.expand")}
                    onClick={expand}
                  >
                    <Maximize2 />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title={t("tp.copyLink")}
                    aria-label={t("tp.copyLink")}
                    onClick={() => copyLink(projectId, taskId)}
                  >
                    <Link2 />
                  </Button>
                </>
              )}
              {x.task && <MoreMenu onDelete={() => x.remove(onClose)} />}
              <Button size="icon-sm" variant="ghost" title={t("tk.close")} aria-label={t("tk.close")} onClick={onClose}>
                <X />
              </Button>
            </span>
          </div>
          <div
            data-modal-body
            className={cn(
              "p-6 transition-[padding] duration-300",
              phase === "expanding" && "min-h-0 flex-1 overflow-hidden lg:p-8",
            )}
          >
            {/* while it grows into the page, it takes on what only the page has (breadcrumb, tools), so the swap is seamless */}
            <AnimatePresence initial={false}>
              {phase === "expanding" && x.task && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  transition={GROW}
                  className="overflow-hidden"
                >
                  <div className="pb-6">
                    <Crumbs projectName={projectName} title={taskName(x.task)} />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            {!x.board ? (
              <div className="h-64" />
            ) : !x.task ? (
              <Gone onBack={onClose} />
            ) : (
              <TaskContent
                projectId={projectId}
                task={x.task}
                board={x.board}
                tick={tick}
                locale={locale}
                patch={x.patch}
                saveBody={x.saveBody}
                load={x.load}
                modal={phase !== "expanding"}
                tools={
                  phase === "expanding" ? (
                    <motion.span
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.25, delay: 0.1 }}
                      className="flex items-center gap-1"
                    >
                      <PageTools projectId={projectId} taskId={taskId} onDelete={() => {}} />
                    </motion.span>
                  ) : undefined
                }
              />
            )}
          </div>
        </motion.div>
      </div>
    </motion.div>
  );
}

const Gone = ({ onBack }: { onBack: () => void }) => (
  <div className="text-muted-foreground flex flex-col items-center gap-3 rounded-2xl border border-dashed py-16 text-center text-sm">
    {t("tp.notFound")}
    <Button size="sm" variant="outline" onClick={onBack}>
      <ArrowLeft />
      {t("tp.backToTasks")}
    </Button>
  </div>
);

function TaskContent({
  projectId,
  task,
  board,
  tick,
  locale,
  patch,
  saveBody,
  load,
  tools,
  modal,
}: {
  projectId: string;
  task: Task;
  board: Board;
  tick: unknown;
  locale: string;
  patch: (p: Partial<Task>, okToast?: string) => Promise<void>;
  saveBody: (body: string, base?: string) => Promise<void>;
  load: () => Promise<void>;
  tools?: ReactNode;
  modal?: boolean;
}) {
  const column = board.columns.find((c) => c.id === task.column);
  const [toText, setToText] = useState(0); // each Tab out of the title
  return (
    <div
      className={cn(
        "grid items-start gap-6",
        modal ? "md:grid-cols-[minmax(0,1fr)_20rem]" : "lg:grid-cols-[minmax(0,1fr)_20rem]",
      )}
    >
      <div className="min-w-0 space-y-6">
        <div className="space-y-3">
          {task.labels.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {task.labels.map((l) => (
                <LabelChipLg key={l} name={l} />
              ))}
            </div>
          )}
          <TitleField
            value={task.title}
            needed={!task.body.trim()}
            done={!!column && isDone(column)}
            onSave={(title) => patch({ title })}
            onTab={() => setToText((n) => n + 1)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <StatusPicker
              columns={board.columns}
              value={task.column}
              onChange={(c) =>
                patch({ column: c, order: (board.tasks.filter((x) => x.column === c).at(-1)?.order ?? 0) + 1 })
              }
            />
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs [&>svg]:size-3.5">
              <Clock />
              {t("tp.updatedAgo", { when: when(task.updated, locale) })}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-1">
              {tools}
              <TaskIntentAction
                project={projectId}
                task={task}
                done={!!column && isDone(column)}
                tick={tick}
                locale={locale}
              />
            </span>
          </div>
        </div>
        <Description key={task.id} task={task} write={toText} onTick={(body) => patch({ body })} onSave={saveBody} />
        <Comments
          projectId={projectId}
          task={task}
          tick={tick}
          locale={locale}
          onChanged={() => load().catch(() => {})}
        />
      </div>
      <Details
        task={task}
        columns={board.columns}
        allLabels={[...new Set(board.tasks.flatMap((x) => x.labels))].sort((a, z) => a.localeCompare(z))}
        locale={locale}
        onPatch={patch}
        sticky={!modal}
      />
    </div>
  );
}

const LabelChipLg = ({ name }: { name: string }) => {
  const hue = ([...name.toLowerCase()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 8) + 1;
  const v = `var(--label-${hue})`;
  return (
    <span
      style={{ color: v, backgroundColor: `color-mix(in oklab, ${v} 14%, transparent)` }}
      className="rounded-md px-2 py-0.5 text-xs font-medium"
    >
      {name}
    </span>
  );
};

function TitleField({
  value,
  needed,
  done,
  onSave,
  onTab,
}: {
  value: string;
  needed: boolean; // without a description, the title is all there is
  done: boolean;
  onSave: (v: string) => void;
  onTab: () => void;
}) {
  const [v, setV] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setV(value);
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const next = v.trim().replace(/\s+/g, " ");
    if (!next && needed) {
      setV(value);
      return void toast.error(t("tk.err.title"));
    }
    if (next !== value) onSave(next);
  };
  if (editing) {
    return (
      <textarea
        autoFocus
        rows={1}
        value={v}
        maxLength={200}
        placeholder={t("tp.addTitle")}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
          /* on to the description, past the buttons between them; leaving the field saves the title */
          if (e.key === "Tab" && !e.shiftKey) {
            e.preventDefault();
            onTab();
          }
          if (e.key === "Escape") {
            setV(value);
            setEditing(false);
          }
        }}
        className="placeholder:text-muted-foreground/60 focus:ring-ring/40 -mx-2 w-[calc(100%+1rem)] resize-none rounded-lg bg-transparent px-2 py-0.5 text-2xl leading-snug font-bold tracking-tight outline-none [field-sizing:content] focus:ring-2"
      />
    );
  }
  return (
    <h1
      onClick={() => setEditing(true)}
      title={t("tp.clickToEdit")}
      className={cn(
        "hover:bg-muted/60 -mx-2 cursor-text rounded-lg px-2 py-0.5 text-2xl leading-snug font-bold tracking-tight transition-colors",
        done && "text-muted-foreground",
        !value && "text-muted-foreground/60",
      )}
    >
      {value || t("tp.addTitle")}
    </h1>
  );
}

function StatusPicker({
  columns,
  value,
  onChange,
}: {
  columns: Column[];
  value: string;
  onChange: (c: string) => void;
}) {
  const c = columns.find((x) => x.id === value);
  return (
    <Select
      value={value}
      onChange={onChange}
      ariaLabel={t("tk.column")}
      options={statusOptions(columns)}
      triggerClassName={cn(
        "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
        c?.category === "done"
          ? "bg-success/12 text-success"
          : c?.category === "doing"
            ? "bg-info/12 text-info"
            : "bg-muted text-foreground",
      )}
      trigger={
        <>
          <span
            className={cn(
              "size-2 rounded-full",
              c ? CATEGORY_DOT[c.category] : "border-muted-foreground/60 border border-dashed",
            )}
          />
          {c ? colName(c) : t("tk.noStatus")}
          <ChevronRight className="size-3.5 rotate-90 opacity-60" />
        </>
      }
    />
  );
}

const statusOptions = (columns: Column[]) => [
  {
    value: "",
    label: (
      <>
        <span className="border-muted-foreground/60 size-2 shrink-0 rounded-full border border-dashed" />
        {t("tk.noStatus")}
      </>
    ),
  },
  ...columns.map((x) => ({
    value: x.id,
    label: (
      <>
        <span className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT[x.category])} />
        {colName(x)}
      </>
    ),
  })),
];

function MoreMenu({ onDelete }: { onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <span ref={ref} className="relative">
      <Button size="icon-sm" variant="ghost" aria-label={t("tp.more")} onClick={() => setOpen((o) => !o)}>
        <MoreHorizontal />
      </Button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className="bg-popover absolute top-9 right-0 z-30 w-44 rounded-xl border p-1 shadow-lg"
          >
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onDelete();
              }}
              className="text-destructive hover:bg-destructive/10 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm [&>svg]:size-4"
            >
              <Trash2 />
              {t("tk.delete")}
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </span>
  );
}

function Section({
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
    <section className="space-y-2.5">
      <div className="flex items-center gap-2">
        <h2 className="text-muted-foreground flex items-center gap-2 text-xs font-semibold tracking-wide uppercase [&>svg]:size-3.5">
          {icon}
          {title}
        </h2>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/* The description, as in Jira: a click on the text writes right there, and what is written saves by itself. */
function Description({
  task,
  onTick,
  onSave,
  write,
}: {
  task: Task;
  onTick: (body: string) => void;
  onSave: (body: string, base?: string) => Promise<void>; // base: the text it was written on
  write: number; // changes to put the cursor in the text, open for editing
}) {
  /* the text the editor opened with, and where the cursor goes */
  const [editing, setEditing] = useState<{ text: string; at: number | true; n: number } | null>(null);
  const [state, setState] = useState<SaveState>("saved");
  const list = checklist(task.body);
  const box = useRef<HTMLDivElement>(null);
  const stored = useRef(task.body); // the text as it is in the file
  const draft = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef(false);
  const live = useRef({ task, onSave });
  live.current = { task, onSave };
  /* emptied, in a task without a title: there would be nothing left of it */
  const nothing = (text: string) => !text.trim() && !live.current.task.title;

  const edit = (at: number | true, text = task.body) => {
    stored.current = text;
    draft.current = null;
    setState("saved");
    setEditing((e) => ({ text, at, n: (e?.n ?? 0) + 1 }));
  };
  const save = async (force = false) => {
    clearTimeout(timer.current);
    const text = draft.current;
    if (text === null || saving.current || nothing(text)) return;
    draft.current = null;
    saving.current = true;
    setState("saving");
    let failed = false;
    try {
      await live.current.onSave(text, force ? undefined : stored.current);
      stored.current = text;
      setState(draft.current === null ? "saved" : "dirty");
    } catch (e) {
      failed = true;
      draft.current = draft.current ?? text;
      setState("error");
      /* still open, or open again: what was written is not lost */
      const mine = draft.current;
      setEditing((x) => x ?? { text: mine, at: true, n: 0 });
      if ((e as { code?: string }).code === "stale")
        toast.warning(t("tp.stale"), {
          duration: 15000,
          action: { label: t("nt.keepMine"), onClick: () => save(true) },
          cancel: { label: t("nt.loadTheirs"), onClick: () => edit(true, live.current.task.body) },
        });
      else toast.error((e as Error).message);
    } finally {
      saving.current = false;
      if (!failed && draft.current !== null) timer.current = setTimeout(save, 900);
    }
  };
  const change = (text: string) => {
    clearTimeout(timer.current);
    /* the editor adds an empty paragraph after a list at the end: not an edit */
    if (text.trimEnd() === stored.current.trimEnd() && !saving.current) {
      draft.current = null;
      setState("saved");
      return;
    }
    draft.current = text.trimEnd();
    setState("dirty");
    timer.current = setTimeout(save, 900);
  };
  const close = () => {
    if (draft.current !== null && nothing(draft.current)) {
      draft.current = null;
      clearTimeout(timer.current);
      toast.error(t("tk.err.title"));
    }
    save();
    setEditing(null);
  };

  useEffect(() => {
    if (!write) return;
    if (box.current) box.current.querySelector<HTMLElement>(".ProseMirror")?.focus();
    else edit(true);
  }, [write]);
  /* a click elsewhere, or Tab to elsewhere, goes back to reading. On the click and not on the press: the page moves
     when the toolbar goes, and what was pressed must still be under the pointer when it is released. */
  const open = !!editing;
  const leave = useRef(close);
  leave.current = close;
  useEffect(() => {
    if (!open) return;
    let from: Element | null = null; // where the press began: a selection can end outside the text
    const outside = (x: EventTarget | null) =>
      x instanceof Element && !box.current?.contains(x) && !x.closest("[data-sonner-toaster]");
    const down = (e: PointerEvent) => {
      from = e.target as Element;
      if (outside(from)) save();
    };
    const click = (e: MouseEvent) => {
      const began = from;
      from = null;
      /* what a click on a tool removed (the link's field) is no longer in the box, nor in the page */
      if (outside(e.target) && (!began || outside(began)) && (e.target as Element).isConnected) leave.current();
    };
    const focus = (e: FocusEvent) => {
      if (!from && outside(e.target)) leave.current();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click, true);
    document.addEventListener("focusin", focus);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("focusin", focus);
    };
  }, [open]);
  /* leaving the task saves what is pending; closing the tab asks first */
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (draft.current === null) return;
      save();
      e.preventDefault();
    };
    window.addEventListener("beforeunload", before);
    return () => {
      window.removeEventListener("beforeunload", before);
      clearTimeout(timer.current);
      const text = draft.current;
      draft.current = null;
      if (text !== null && !nothing(text))
        live.current.onSave(text, stored.current).catch((e) => toast.error((e as Error).message));
    };
  }, []);

  return (
    <Section title={t("tk.description")} icon={<Pencil />} action={editing && <SaveBadge state={state} />}>
      {list && !editing && (
        <div className="flex items-center gap-3">
          <div className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
            <motion.div
              className="bg-success h-full rounded-full"
              initial={false}
              animate={{ width: `${(list.done / list.total) * 100}%` }}
              transition={{ type: "spring", stiffness: 200, damping: 30 }}
            />
          </div>
          <span className="text-muted-foreground inline-flex items-center gap-1 text-xs tabular-nums [&>svg]:size-3.5">
            <ListChecks />
            {list.done}/{list.total}
          </span>
        </div>
      )}
      {editing ? (
        <div
          ref={box}
          onKeyDown={(e) => {
            if (e.key === "Escape" && (e.target as Element).closest(".ProseMirror")) close();
          }}
        >
          <RichEditor
            key={`edit${editing.n}`}
            autoFocus={editing.at}
            value={editing.text}
            onChange={change}
            placeholder={t("tk.descriptionPlaceholder")}
            onSubmit={close}
          />
        </div>
      ) : task.body ? (
        /* ticking a checklist item saves at once, without opening the text */
        <RichEditor
          key="read"
          readOnly
          value={task.body}
          onChange={onTick}
          onEdit={(at) => edit(at)}
          className="bg-card hover:border-foreground/20 cursor-text rounded-xl border px-4 py-3.5 shadow-xs transition-colors"
        />
      ) : (
        <button
          type="button"
          onClick={() => edit(true)}
          className="text-muted-foreground hover:border-primary/40 hover:text-foreground flex w-full items-center gap-2 rounded-xl border border-dashed px-4 py-4 text-left text-sm transition-colors [&>svg]:size-4"
        >
          <Plus />
          {t("tp.addDescription")}
        </button>
      )}
    </Section>
  );
}

function Comments({
  projectId,
  task,
  tick,
  locale,
  onChanged,
}: {
  projectId: string;
  task: Task;
  tick: unknown;
  locale: string;
  onChanged: () => void;
}) {
  const base = `/api/projects/${projectId}/tasks/${task.id}/comments`;
  const [list, setList] = useState<Comment[] | null>(null);
  const [text, setText] = useState("");
  const [key, setKey] = useState(0); // remounts the composer to clear it
  const [busy, setBusy] = useState(false);
  const { profile } = useProfile();
  const load = () => api(base).then(setList, (e) => toast.error((e as Error).message));
  useEffect(() => {
    load();
  }, [base, tick]);
  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await api(base, "POST", { body: text });
      setText("");
      setKey((k) => k + 1);
      await load();
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (c: Comment) => {
    try {
      await api(`${base}/${c.id}`, "DELETE");
      await load();
      onChanged();
    } catch (e) {
      return void toast.error((e as Error).message);
    }
    toast(t("tp.commentDeleted"), {
      action: {
        label: t("toast.undo"),
        onClick: () => {
          api(base, "POST", c).then(
            () => {
              load();
              onChanged();
            },
            (e) => toast.error((e as Error).message),
          );
        },
      },
    });
  };
  const edit = async (c: Comment, body: string) => {
    await api(`${base}/${c.id}`, "PATCH", { body });
    await load();
  };
  const items = [...(list ?? [])].reverse(); // newest first, like Jira

  return (
    <Section title={list?.length ? t("tp.commentsN", { n: list.length }) : t("tp.comments")} icon={<MessageSquare />}>
      <div className="flex gap-3">
        <Avatar profile={profile} className="mt-1 size-8 text-xs" />
        <div className="min-w-0 flex-1 space-y-2">
          <RichEditor
            key={key}
            compact
            value=""
            onChange={setText}
            placeholder={t("tp.commentPlaceholder")}
            onSubmit={add}
          />
          <AnimatePresence initial={false}>
            {text.trim() && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="flex items-center gap-2 overflow-hidden"
              >
                <Button size="sm" onClick={add} disabled={busy}>
                  {t("tp.comment")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setText("");
                    setKey((k) => k + 1);
                  }}
                >
                  {t("set.discard")}
                </Button>
                <span className="text-muted-foreground ml-auto text-xs">{t("tp.ctrlEnter")}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      <ol className="space-y-4 pt-2">
        <AnimatePresence initial={false}>
          {items.map((c) => (
            <motion.li
              key={c.id}
              layout
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0 }}
            >
              <CommentItem
                c={c}
                mine={!!profile?.name && c.author === profile.name}
                profileAvatar={profile}
                locale={locale}
                onDelete={() => remove(c)}
                onEdit={(b) => edit(c, b)}
              />
            </motion.li>
          ))}
        </AnimatePresence>
        <li className="text-muted-foreground flex items-center gap-3 text-xs">
          <span className="grid size-8 shrink-0 place-items-center rounded-full border border-dashed">
            <Plus className="size-3.5" />
          </span>
          <span title={fullDate(task.created, locale)}>{t("tp.createdAgo", { when: when(task.created, locale) })}</span>
        </li>
      </ol>
    </Section>
  );
}

function CommentItem({
  c,
  mine,
  profileAvatar,
  locale,
  onDelete,
  onEdit,
}: {
  c: Comment;
  mine: boolean;
  profileAvatar: ReturnType<typeof useProfile>["profile"];
  locale: string;
  onDelete: () => void;
  onEdit: (body: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  const save = async () => {
    if (!draft.trim()) return;
    try {
      await onEdit(draft);
      setEditing(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const author = c.author || t("tp.someone");
  return (
    <div className="group flex gap-3">
      {mine ? (
        <Avatar profile={profileAvatar} className="size-8 text-xs" />
      ) : (
        <span className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold">
          {author
            .split(" ")
            .map((w) => w[0])
            .slice(0, 2)
            .join("")
            .toUpperCase()}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-medium">{author}</span>
          <MadeBy by={c.madeBy} named className="text-xs" />
          <span className="text-muted-foreground text-xs" title={fullDate(c.created, locale)}>
            {when(c.created, locale)}
            {c.machine && ` · ${c.machine}`}
          </span>
          {c.edited && (
            <span className="text-muted-foreground text-xs italic" title={fullDate(c.edited, locale)}>
              {t("tp.edited")}
            </span>
          )}
          {!editing && (
            <span className="ml-auto flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("tp.edit")}
                onClick={() => {
                  setDraft(c.body);
                  setEditing(true);
                }}
              >
                <Pencil />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("tk.delete")}
                className="hover:text-destructive"
                onClick={onDelete}
              >
                <Trash2 />
              </Button>
            </span>
          )}
        </div>
        {editing ? (
          <div className="mt-1.5 space-y-2">
            <RichEditor key="edit" autoFocus compact value={c.body} onChange={setDraft} onSubmit={save} />
            <div className="flex gap-2">
              <Button size="sm" onClick={save} disabled={!draft.trim() || draft === c.body}>
                <Check />
                {t("set.save")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                <X />
                {t("set.discard")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="bg-card mt-1.5 rounded-xl rounded-tl-sm border px-3.5 py-2.5 shadow-xs">
            <RichEditor
              key="read"
              readOnly
              value={c.body}
              onChange={(b) => onEdit(b).catch((e) => toast.error((e as Error).message))}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/* also used by the create dialog, for a task that does not exist yet (no created/updated dates) */
export type DetailsTask = Pick<Task, "column" | "priority" | "due" | "labels"> & {
  created?: string;
  updated?: string;
  madeBy?: string | null;
};
export function Details({
  task,
  columns,
  allLabels,
  locale,
  onPatch,
  sticky,
  flat,
}: {
  task: DetailsTask;
  columns: Column[];
  allLabels: string[];
  locale: string;
  onPatch: (p: Partial<Task>) => Promise<void> | void;
  sticky?: boolean;
  flat?: boolean;
}) {
  const due = task.due ? dueLabel(task.due, locale) : null;
  const column = columns.find((c) => c.id === task.column);
  const selectCls =
    "bg-transparent hover:bg-muted focus-visible:ring-ring/40 -mx-2 w-[calc(100%+1rem)] cursor-pointer rounded-lg px-2 py-1 text-sm outline-none focus-visible:ring-2";
  return (
    <aside
      className={cn(
        "space-y-1",
        flat ? "" : "bg-card rounded-2xl border p-5 shadow-xs",
        sticky && "lg:sticky lg:top-6",
      )}
    >
      <h2 className="text-muted-foreground mb-3 text-xs font-semibold tracking-wide uppercase">{t("tp.details")}</h2>
      <Row label={t("tk.column")}>
        <Select
          value={task.column}
          onChange={(v) => onPatch({ column: v })}
          ariaLabel={t("tk.column")}
          options={statusOptions(columns)}
          triggerClassName={cn(selectCls, "flex items-center gap-2 text-left")}
          trigger={
            <>
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  column ? CATEGORY_DOT[column.category] : "border-muted-foreground/60 border border-dashed",
                )}
              />
              <span className="min-w-0 flex-1 truncate">{column ? colName(column) : t("tk.noStatus")}</span>
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0 rotate-90" />
            </>
          }
        />
      </Row>
      <Row label={t("tk.priority")}>
        <Select
          value={task.priority ?? "none"}
          onChange={(v) => onPatch({ priority: (v === "none" ? null : v) as Task["priority"] })}
          ariaLabel={t("tk.priority")}
          menuWidth={176}
          options={(["none", "high", "medium", "low"] as const).map((p) => ({
            value: p,
            label: (
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs font-medium",
                  p === "none" ? "bg-muted text-muted-foreground" : PRIORITY_CLS[p],
                )}
              >
                {t(`tk.pr.${p}`)}
              </span>
            ),
          }))}
          triggerClassName={cn(
            "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium",
            task.priority ? PRIORITY_CLS[task.priority] : "bg-muted text-muted-foreground",
          )}
          trigger={
            <>
              {t(`tk.pr.${task.priority ?? "none"}`)}
              <ChevronRight className="size-3 rotate-90 opacity-60" />
            </>
          }
        />
      </Row>
      <Row label={t("tk.due")}>
        <div className="flex items-center gap-1">
          <DatePicker
            value={task.due ?? ""}
            onChange={(v) => onPatch({ due: v || null })}
            ariaLabel={t("tk.due")}
            className="min-w-0 flex-1"
            triggerClassName={cn(
              selectCls,
              "flex items-center gap-2 text-left",
              !task.due && "text-muted-foreground",
              due?.late && !(column && isDone(column)) && "text-destructive font-medium",
            )}
            trigger={
              <>
                <CalendarClock className="size-3.5 shrink-0 opacity-70" />
                <span className="truncate">{task.due ? formatDate(task.due) : t("dp.none")}</span>
              </>
            }
          />
          {task.due && (
            <Button size="icon-sm" variant="ghost" aria-label={t("tp.clearDue")} onClick={() => onPatch({ due: null })}>
              <X />
            </Button>
          )}
        </div>
        {due && (due.text === t("tk.today") || due.text === t("tk.tomorrow")) && (
          <div
            className={cn(
              "text-muted-foreground mt-0.5 inline-flex items-center gap-1 text-xs [&>svg]:size-3",
              due.late && !(column && isDone(column)) && "text-destructive",
            )}
          >
            <CalendarClock />
            {due.text}
          </div>
        )}
      </Row>
      <Row label={t("tk.labels")}>
        <LabelsField value={task.labels} all={allLabels} onChange={(labels) => onPatch({ labels })} />
      </Row>
      {task.created && task.updated && (
        <div className="text-muted-foreground space-y-1.5 border-t pt-4 text-xs">
          <div className="flex justify-between gap-3">
            <span>{t("tp.created")}</span>
            <span className="text-foreground/80">{fullDate(task.created, locale)}</span>
          </div>
          {task.madeBy && (
            <div className="flex justify-between gap-3">
              <span>{t("mb.title")}</span>
              <MadeBy by={task.madeBy} named />
            </div>
          )}
          <div className="flex justify-between gap-3">
            <span>{t("tp.updated")}</span>
            <span className="text-foreground/80">{fullDate(task.updated, locale)}</span>
          </div>
        </div>
      )}
    </aside>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-3 py-1.5">
      <span className="text-muted-foreground pt-1.5 text-xs font-medium">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
