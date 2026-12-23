"use client";

import type { Envelope } from "@forge/shared";
/* Forge Home: the start screen (projects, software or not; knowledge; the software factory on top of them).
   Thin client of /api/home (D190), live through /api/events. Exploration phase: fast iterations, consolidate later. */
import { type Lang, setLang, t } from "@forge/shared";
import {
  AlertTriangle,
  Brain,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Factory,
  Files,
  FileText,
  FolderKanban,
  FolderOpen,
  GripVertical,
  History,
  Home,
  Hourglass,
  Info,
  Library,
  Lightbulb,
  ListChecks,
  ListTodo,
  MessageSquare,
  Moon as MoonIcon,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  PauseCircle,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  Sparkles,
  Sunrise,
  Sunset,
  X,
  Zap,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion, type Transition, type Variants } from "motion/react";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type Compactor,
  type Layout,
  type LayoutItem,
  Responsive,
  type ResponsiveLayouts,
  useContainerWidth,
} from "react-grid-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { added, flowed } from "../src/profile/grid.ts";
import type { HomeData, ProjectView, Signal } from "../src/projects/types.ts";
import {
  ActivityWidget,
  AttentionWidget,
  DeadlinesWidget,
  DoingWidget,
  homeStats,
  NotesWidget,
  PlannedWidget,
  ProjectsWidget,
  QuickNoteWidget,
  useHomeData,
} from "./home-widgets";
import { Markdown, plain } from "./md";
import { railFade, swapIn, swapMotion, swapOut } from "./swap";
import { SyncButton } from "./sync";
import { TasksWidget, TasksWidgetOptions, useTaskWidget } from "./tasks-widget";
import "./messages.ts";
import { Toaster } from "sonner";
import { AreaSwitcher } from "./areas";
import { ContinueWidget } from "./continue-widget";
import { navTo } from "./crumbs";
import { GlobalFilesPage } from "./global-files";
import { GlobalNotesPage } from "./global-notes";
import { GlobalTasksPage } from "./global-tasks";
import { AreaIntentsPage } from "./intents";
import { IntentsWidget, NewIntentAction } from "./intents-widget";
import { NoteModal, openNote } from "./notes";
import { Avatar, type Profile, SettingsPage, useProfile } from "./profile";
import { isGeneral, ProjectImage, ProjectPage, ProjectsPage } from "./projects";
import { canOpen, ReleaseTag, releaseOf, releaseText } from "./release";
import { SummarySkeleton } from "./summary";
import { TaskModal } from "./task-page";
import { openTask, taskName } from "./tasks";
import { TerminalDock } from "./terminal";
import { useUpdateNotice } from "./update";

/* ---------- data, theme, language ---------- */

function useHome() {
  const [data, setData] = useState<HomeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const apply = (env: Envelope<HomeData>) => {
      if (env.ok) {
        setData(env.data);
        setError(null);
      } else setError(env.error.message);
    };
    fetch("/api/home")
      .then((r) => r.json())
      .then(apply)
      .catch((e) => setError(String(e)));
    const es = new EventSource("/api/events");
    let seen = false;
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (m) => {
      apply(JSON.parse(m.data));
      if (seen) window.dispatchEvent(new Event("forge:home"));
      seen = true;
    };
    es.addEventListener("config", () => window.dispatchEvent(new Event("forge:config")));
    es.addEventListener("sync", () => window.dispatchEvent(new Event("forge:sync")));
    return () => es.close();
  }, []);
  /* fetched now, not on the next SSE tick: an area switch waits for it before showing the page again */
  const reload = async () => {
    try {
      const env = (await fetch("/api/home").then((r) => r.json())) as Envelope<HomeData>;
      if (env.ok) {
        setData(env.data);
        setError(null);
      }
    } catch {}
  };
  return { data, error, live, reload };
}

/* The area switch's fade, with its own state: showing and hiding it re-renders only this wrapper, never the page in it
   (the children element is the same), so the fade stays smooth. "forge:area-out" hides, "forge:area-in" shows. */
function AreaFade({ children }: { children: ReactNode }) {
  const [out, setOut] = useState(false);
  useEffect(() => {
    const hide = () => setOut(true);
    const show = () => requestAnimationFrame(() => setOut(false));
    window.addEventListener("forge:area-out", hide);
    window.addEventListener("forge:area-in", show);
    return () => {
      window.removeEventListener("forge:area-out", hide);
      window.removeEventListener("forge:area-in", show);
    };
  }, []);
  return (
    <motion.div
      className="min-h-full"
      initial={false}
      animate={out ? { opacity: 0, y: -4, transition: swapOut } : { opacity: 1, y: 0, transition: swapIn }}
    >
      {children}
    </motion.div>
  );
}

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("forge-theme", next ? "dark" : "light");
    } catch {}
    setDark(next);
  };
  return { dark, toggle };
}

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem("forge-lang");
    if (saved === "pt" || saved === "en") return saved;
  } catch {}
  return "en"; // D159: English by default
}

function useLang() {
  const [lang, set] = useState<Lang>(() => {
    const l = initialLang();
    setLang(l);
    /* the page's language from the start, so dates and screen readers follow it (not only after a change) */
    if (typeof document !== "undefined") document.documentElement.lang = l === "pt" ? "pt-BR" : "en";
    return l;
  });
  const change = (l: Lang) => {
    setLang(l);
    try {
      localStorage.setItem("forge-lang", l);
    } catch {}
    document.documentElement.lang = l === "pt" ? "pt-BR" : "en";
    set(l);
  };
  return { lang, change, locale: lang === "pt" ? "pt-BR" : "en" };
}

/* The dev's name, from ~/.forge/config.toml through /api/profile. undefined = still loading. */
/* Two screens in one client: the Home and Settings. Real URLs (/ and /settings) so reload and back work. */
type View = "home" | "projects" | "project" | "tasks" | "notes" | "files" | "intents" | "settings";
/* /projects/<id> is a project's own page; the id is the folder name */
export type ProjectSection = "overview" | "tasks" | "notes" | "files" | "intents" | "settings";
const routeFrom = (
  path: string,
): {
  view: View;
  id?: string;
  section?: ProjectSection;
  task?: string;
  note?: string;
  file?: string;
  intent?: string;
} => {
  const p = path.replace(/\/+$/, "");
  /* a note: /projects/<id>/notes/<folder>/<name> (the file name without .md); a file or a folder: …/files/<path> */
  const nm = /\/projects\/([a-z0-9][a-z0-9-]{0,63})\/(notes|files)(?:\/(.+))?$/.exec(p);
  if (nm) {
    let rest: string | undefined;
    try {
      rest = nm[3] ? nm[3].split("/").map(decodeURIComponent).join("/") : undefined;
    } catch {
      rest = undefined;
    }
    if (nm[2] === "files") return { view: "project", id: nm[1], section: "files", file: rest };
    return { view: "project", id: nm[1], section: "notes", note: rest };
  }
  const tm = /\/projects\/([a-z0-9][a-z0-9-]{0,63})\/tasks\/(t[a-z0-9]{4,24})$/.exec(p); // a task's own page
  if (tm) return { view: "project", id: tm[1], section: "tasks", task: tm[2] };
  const im = /\/projects\/([a-z0-9][a-z0-9-]{0,63})\/intents\/(\d[a-z0-9-]{0,80})$/.exec(p); // an intent's own page
  if (im) return { view: "project", id: im[1], section: "intents", intent: im[2] };
  const m = /\/projects\/([a-z0-9][a-z0-9-]{0,63})(?:\/(settings|tasks|intents))?$/.exec(p);
  if (m) return { view: "project", id: m[1], section: (m[2] as ProjectSection | undefined) ?? "overview" };
  return {
    view: p.endsWith("/settings")
      ? "settings"
      : p.endsWith("/projects")
        ? "projects"
        : p.endsWith("/tasks")
          ? "tasks"
          : p.endsWith("/notes")
            ? "notes"
            : p.endsWith("/files")
              ? "files"
              : p.endsWith("/intents")
                ? "intents"
                : "home",
  };
};

const countAttention = (data: HomeData | null, waitingIntents: number) =>
  (data?.projects.filter((p) => p.signals.some((s) => s.kind !== "due-soon")).length ?? 0) + waitingIntents;

const VIEW_TITLE: Record<View, string> = {
  home: "home.title",
  projects: "nav.projects",
  project: "nav.projects",
  tasks: "nav.tasks",
  notes: "nav.notes",
  files: "nav.files",
  intents: "nav.intents",
  settings: "nav.settings",
};
function useView() {
  const [route, setRoute] = useState(() => routeFrom(location.pathname));
  useEffect(() => {
    const pop = () => setRoute(routeFrom(location.pathname));
    window.addEventListener("popstate", pop);
    /* other modules ask to navigate with a "forge:navigate" event carrying a path */
    const nav = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      history.pushState(null, "", path);
      pop();
      document.querySelector("main")?.scrollTo({ top: 0 });
    };
    window.addEventListener("forge:navigate", nav);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("forge:navigate", nav);
    };
  }, []);
  const go = (v: View, id?: string, section: ProjectSection = "overview") => {
    const path =
      v === "home" ? "/" : v === "project" ? `/projects/${id}${section === "overview" ? "" : `/${section}`}` : `/${v}`;
    if (path === location.pathname) return;
    const sameProject = v === "project" && route.view === "project" && route.id === id;
    history.pushState(null, "", path);
    setRoute({ view: v, id, section });
    if (!sameProject) document.querySelector("main")?.scrollTo({ top: 0 });
  };
  return {
    view: route.view,
    id: route.id,
    section: route.section ?? "overview",
    task: route.task,
    note: route.note,
    file: route.file,
    intent: route.intent,
    go,
  };
}

/* Home widgets: which ones are on the Home and in what order. Exploration: kept in localStorage, later in ~/.forge. */
type WidgetId =
  | "stat-active"
  | "stat-doing"
  | "stat-due"
  | "stat-notes"
  | "stat-waiting"
  | "active"
  | "projects"
  | "tasks"
  | "intents"
  | "doing"
  | "due"
  | "quicknote"
  | "notes"
  | "attention"
  | "activity"
  | "planned"
  | "waiting"
  | "knowledge"
  | "paused";
const ALL_WIDGETS: WidgetId[] = [
  "stat-active",
  "stat-doing",
  "stat-due",
  "stat-notes",
  "active",
  "projects",
  "tasks",
  "intents",
  "doing",
  "due",
  "quicknote",
  "notes",
  "attention",
  "activity",
  "stat-waiting",
  "planned",
  "waiting",
  "paused",
  "knowledge",
];
/* The default Home: top row of 4 stat+list cards (Active projects, Tasks in progress, Tasks due soon, Notes);
   row 2: Tasks, Quick note; row 3: Where you left off, Projects (all statuses), Recent activity; row 4: Project alerts.
   The fuller task/deadline/notes panels and Waiting/Planned/Paused stay addable via Add widget without duplicating the default Home. */
const DEFAULT_WIDGETS: WidgetId[] = [
  "stat-active",
  "stat-doing",
  "stat-due",
  "stat-notes",
  "tasks",
  "quicknote",
  "active",
  "projects",
  "activity",
  "attention",
];
/* Grid: 12 columns on wide screens. Each widget has a position and a size in columns × rows; drag by the grip,
   resize from the right edge, the bottom edge or the corner. */
/* Industry pattern (Grafana, Datadog): one layout that scales with the width, and below a minimum it stacks
   into one column in reading order. Only the grid is editable. */
const BREAKPOINTS = { lg: 640, sm: 0 };
const COLS = { lg: 12, sm: 1 };
const ROW_HEIGHT = 32;
const GAP = 24;

const WIDGET_DEFAULT: Record<WidgetId, Omit<LayoutItem, "i">> = {
  "stat-active": { x: 0, y: 0, w: 3, h: 5 },
  "stat-doing": { x: 3, y: 0, w: 3, h: 5 },
  "stat-due": { x: 6, y: 0, w: 3, h: 5 },
  "stat-notes": { x: 9, y: 0, w: 3, h: 5 },
  "stat-waiting": { x: 9, y: 0, w: 3, h: 3 },
  quicknote: { x: 6, y: 5, w: 6, h: 6 },
  active: { x: 0, y: 11, w: 4, h: 8 },
  projects: { x: 4, y: 11, w: 4, h: 8 },
  attention: { x: 0, y: 19, w: 12, h: 6 },
  activity: { x: 8, y: 11, w: 4, h: 8 },
  tasks: { x: 0, y: 5, w: 6, h: 6 },
  intents: { x: 0, y: 25, w: 6, h: 8 },
  doing: { x: 0, y: 19, w: 4, h: 6 },
  due: { x: 4, y: 19, w: 4, h: 6 },
  notes: { x: 8, y: 19, w: 4, h: 6 },
  planned: { x: 0, y: 17, w: 4, h: 4 },
  waiting: { x: 4, y: 17, w: 4, h: 4 },
  paused: { x: 0, y: 21, w: 8, h: 3 },
  knowledge: { x: 0, y: 24, w: 4, h: 4 },
};
const WIDGET_MIN: Record<WidgetId, { minW: number; minH: number }> = {
  "stat-active": { minW: 2, minH: 4 }, // the number and the list of active projects
  "stat-doing": { minW: 2, minH: 4 },
  "stat-due": { minW: 2, minH: 4 },
  "stat-notes": { minW: 2, minH: 4 },
  "stat-waiting": { minW: 2, minH: 2 },
  active: { minW: 3, minH: 5 },
  projects: { minW: 3, minH: 4 },
  quicknote: { minW: 3, minH: 6 },
  notes: { minW: 3, minH: 4 },
  tasks: { minW: 3, minH: 5 },
  intents: { minW: 3, minH: 5 },
  doing: { minW: 3, minH: 4 },
  attention: { minW: 3, minH: 3 },
  activity: { minW: 3, minH: 4 },
  planned: { minW: 3, minH: 3 },
  due: { minW: 2, minH: 3 },
  waiting: { minW: 2, minH: 3 },
  knowledge: { minW: 2, minH: 3 },
  paused: { minW: 2, minH: 3 },
};
const RENAMED: Record<string, WidgetId> = { "stat-attention": "stat-doing" };
const defaultLayouts = (): ResponsiveLayouts => ({ lg: DEFAULT_WIDGETS.map((i) => ({ i, ...WIDGET_DEFAULT[i] })) });

type Bp = keyof typeof COLS;
const bpFor = (width: number): Bp => (width >= BREAKPOINTS.lg ? "lg" : "sm");

/* The stacked view: one column, in reading order (top to bottom, left to right). */
/* The grid's own order (src/profile/grid.ts), also while dragging: the library marks the dragged widget as `moved`, and
   `allowOverlap` keeps it from pushing the others down before they are placed. */
const FLOW: Compactor = {
  type: null,
  allowOverlap: true,
  compact: (layout, cols) => {
    const next = new Map(flowed(layout, cols, layout.find((it) => it.moved)?.i).map((it) => [it.i, it]));
    return layout.map((it) => ({ ...next.get(it.i)!, moved: false }));
  },
};

const stackLayout = (wide: Layout): Layout => {
  let y = 0;
  return [...wide]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((it) => {
      const at = y;
      y += it.h;
      return { i: it.i, x: 0, y: at, w: 1, h: it.h };
    });
};

/* The layout lives in ~/.forge/config.toml [ui.home] (synced): read through /api/layout, written on every change. */
const strip = (l: ResponsiveLayouts) =>
  Object.fromEntries(
    Object.entries(l).map(([bp, cells]) => [bp, (cells ?? []).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }))]),
  );

function useGrid() {
  const [layouts, setLayouts] = useState<ResponsiveLayouts | null>(null);
  const saved = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const load = (first: boolean) =>
      fetch("/api/layout")
        .then((r) => r.json())
        .then((env) => {
          /* widgets renamed since a layout was saved keep their place (the attention count became "In progress") */
          const l =
            env.ok && env.data.layout?.lg
              ? { lg: (env.data.layout.lg as Layout).map((it) => (RENAMED[it.i] ? { ...it, i: RENAMED[it.i]! } : it)) }
              : first
                ? defaultLayouts()
                : null;
          if (!l) return;
          const body = JSON.stringify(strip(l));
          if (!first && body === saved.current) return; // our own save coming back
          saved.current = body;
          setLayouts(l);
        })
        .catch(() => first && setLayouts(defaultLayouts()));
    load(true);
    const onConfig = () => load(false);
    window.addEventListener("forge:config", onConfig);
    return () => window.removeEventListener("forge:config", onConfig);
  }, []);
  const commit = (next: ResponsiveLayouts) => {
    setLayouts(next);
    const body = JSON.stringify(strip(next));
    if (body === saved.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      fetch("/api/layout", { method: "PUT", headers: { "Content-Type": "application/json" }, body })
        .then((r) => r.json())
        .then((env) => {
          if (env.ok) saved.current = body;
        })
        .catch(() => {});
    }, 400);
  };
  /* a layout saved with empty spaces shows without them */
  const current: ResponsiveLayouts = useMemo(() => ({ lg: flowed(layouts?.lg ?? [], COLS.lg) }), [layouts]);
  const visible = (current.lg ?? []).map((l) => l.i as WidgetId).filter((i) => ALL_WIDGETS.includes(i));
  const map = (fn: (l: Layout) => Layout) =>
    Object.fromEntries(Object.entries(current).map(([bp, l]) => [bp, fn(l ?? [])])) as ResponsiveLayouts;
  /* min sizes always apply, also to layouts saved before a minimum changed */
  const full: ResponsiveLayouts = { lg: current.lg ?? [], sm: stackLayout(current.lg ?? []) };
  const withMins = Object.fromEntries(
    Object.entries(full).map(([bp, l]) => [
      bp,
      (l ?? []).map((it) => ({
        ...it,
        ...WIDGET_MIN[it.i as WidgetId],
        minW: Math.min(WIDGET_MIN[it.i as WidgetId]?.minW ?? 1, COLS[bp as keyof typeof COLS] ?? 12),
      })),
    ]),
  ) as ResponsiveLayouts;
  return {
    ready: layouts !== null,
    layouts: withMins,
    visible,
    hidden: ALL_WIDGETS.filter((w) => !visible.includes(w)),
    /* only the grid is edited; the stacked view is never saved */
    edited: (layout: Layout) => commit({ lg: layout }),
    /* a new one goes after the others, or into a space above that it fits */
    add: (id: WidgetId) => commit(map((l) => added(l, { i: id, ...WIDGET_DEFAULT[id] }, COLS.lg))),
    remove: (id: WidgetId) =>
      commit(
        map((l) =>
          flowed(
            l.filter((it) => it.i !== id),
            COLS.lg,
          ),
        ),
      ),
    reset: () => commit(defaultLayouts()),
  };
}

/* ---------- motion: one vocabulary for the whole screen ---------- */

const spring: Transition = { type: "spring", stiffness: 420, damping: 34, mass: 0.8 };
const soft: Transition = { type: "spring", stiffness: 260, damping: 30 };
const stagger: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } } };
const rise: Variants = { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: soft } };
const fade = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.15 } };

/* height-auto expand/collapse */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={soft}
          className="overflow-hidden"
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ---------- small pieces ---------- */

/* Tracks whether a scroll box has more content below, so .widget-scroll fades the bottom only when needed. */
function useScrollFade() {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, []);
  return { ref, more };
}

/* Panel body that scrolls inside its widget; fades at the bottom only while there is more below. */
/* fill: the content takes the whole height (a composer), instead of its own */
export function ScrollBody({ children, fill }: { children: ReactNode; fill?: boolean }) {
  const { ref, more } = useScrollFade();
  return (
    <div ref={ref} className={cn("-mt-1.5 min-h-0 flex-1 overflow-auto px-5 pb-5", more && "widget-scroll")}>
      {/* room on top so cards that lift on hover are not clipped by the scroll box */}
      <div className={cn("pt-1.5", fill && "h-full")}>{children}</div>
    </div>
  );
}

const ago = (days: number) => (days === 0 ? t("today") : days === 1 ? t("yesterday") : t("daysAgo", { days }));

function fmtDate(iso: string, locale: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

export function SignalBadge({ s }: { s: Signal }) {
  switch (s.kind) {
    case "cooling":
      return (
        <Badge className="h-6 rounded-md px-2" variant="warning">
          <AlertTriangle />
          {t("sig.cooling", { days: s.days })}
        </Badge>
      );
    case "overdue":
      return (
        <Badge className="h-6 rounded-md px-2" variant="destructive">
          <CalendarClock />
          {t("sig.overdue", { days: s.days })}
        </Badge>
      );
    case "due-soon":
      return (
        <Badge className="h-6 rounded-md px-2" variant="info">
          <CalendarClock />
          {s.days === 0 ? t("sig.dueToday") : t("sig.dueIn", { days: s.days })}
        </Badge>
      );
    case "invalid-pulse":
      return (
        <Badge className="h-6 rounded-md px-2" variant="destructive" title={s.reason}>
          <AlertTriangle />
          {t("sig.invalid")}
        </Badge>
      );
  }
}

function Panel({
  title,
  icon,
  count,
  action,
  children,
  className,
  fill,
  split,
}: {
  title: string;
  icon?: ReactNode;
  count?: string | number;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  fill?: boolean;
  split?: boolean; // the content has a part that stays put, and its own ScrollBody
}) {
  return (
    <motion.section
      initial="hidden"
      animate="show"
      variants={rise}
      className={cn("bg-card flex flex-col overflow-hidden rounded-2xl border shadow-xs", className)}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 px-5 pt-4 pb-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold [&>span:first-child]:shrink-0">
          {icon && <span className="text-muted-foreground [&>svg]:size-4">{icon}</span>}
          {title}
          {count !== undefined && (
            <motion.span
              key={String(count)}
              initial={{ scale: 0.7, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={spring}
              className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium"
            >
              {count}
            </motion.span>
          )}
        </h2>
        {action}
      </header>
      {split ? children : <ScrollBody fill={fill}>{children}</ScrollBody>}
    </motion.section>
  );
}

/* Capacity as segments: one per slot of the WIP limit, filled by the active projects; past the limit the extra
   ones show in amber. A quiet read of "how full am I", without spelling out the rule. */
function CapacityMeter({ used, cap }: { used: number; cap: number }) {
  const n = Math.max(used, cap);
  return (
    <div className="mt-2.5 flex gap-1" role="img" aria-label={`${used}/${cap}`}>
      {Array.from({ length: n }, (_, i) => (
        <motion.span
          // biome-ignore lint/suspicious/noArrayIndexKey: capacity segments, identified by their place
          key={i}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ ...spring, delay: i * 0.04 }}
          className={cn(
            "h-1.5 flex-1 origin-left rounded-full",
            i >= cap ? "bg-warning" : i < used ? (used > cap ? "bg-warning/70" : "bg-primary/70") : "bg-muted",
          )}
        />
      ))}
    </div>
  );
}

/* children: a short clickable list under the number, which takes the room left and scrolls */
const statRowCls =
  "hover:bg-muted/60 group flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors";
const nav = (path: string) => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));

function Stat({
  icon,
  label,
  value,
  hint,
  tone,
  of,
  meter,
  children,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  hint: string;
  tone?: "warning";
  of?: number;
  meter?: ReactNode;
  children?: ReactNode;
}) {
  const { ref, more } = useScrollFade();
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={soft}
      className={cn(
        "bg-card flex h-full flex-col overflow-hidden rounded-2xl border shadow-xs",
        children ? "px-5 py-4" : "p-[clamp(0.75rem,6cqmin,1.5rem)]",
      )}
    >
      <div className="text-muted-foreground flex items-center justify-between gap-2 text-sm">
        <span className="truncate">{label}</span>
        <span
          className={cn(
            "widget-icon bg-muted shrink-0 place-items-center rounded-lg [&>svg]:size-4",
            children ? "size-7" : "size-8",
            tone === "warning" && "bg-warning/15 text-warning",
          )}
        >
          {icon}
        </span>
      </div>
      <div className={cn("flex flex-col", children ? "mt-1.5 shrink-0" : "flex-1 justify-end")}>
        <motion.div
          key={String(value)}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={spring}
          style={{ fontSize: children ? "clamp(1.4rem, 13cqw, 2.25rem)" : "clamp(1.5rem, min(34cqh, 24cqw), 4.5rem)" }}
          className={cn("leading-none font-semibold tracking-tight tabular-nums", tone === "warning" && "text-warning")}
        >
          {value}
          {of !== undefined && <span className="text-muted-foreground/70 ml-0.5 text-[0.42em] font-medium">/{of}</span>}
        </motion.div>
        {meter}
        <div className={cn("widget-hint text-muted-foreground truncate text-xs", children ? "mt-1.5" : "mt-2")}>
          {hint}
        </div>
      </div>
      {children && (
        <div className="mt-2.5 min-h-0 flex-1 border-t pt-1.5">
          <div ref={ref} className={cn("-mx-2 h-full overflow-y-auto", more && "widget-scroll")}>
            {children}
          </div>
        </div>
      )}
    </motion.div>
  );
}

function ProjectCard({ p, locale }: { p: ProjectView; locale: string }) {
  const [open, setOpen] = useState(false);
  const invalid = p.signals.find((s): s is Extract<Signal, { kind: "invalid-pulse" }> => s.kind === "invalid-pulse");
  const writing = !!p.summaryState?.generating;
  const hasDetails = Boolean(p.summary) && !writing;
  return (
    <motion.article
      layout
      initial={{ opacity: 0, scale: 0.97, y: 8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      whileHover={{ y: -3 }}
      transition={soft}
      className="bg-background/40 hover:border-primary/40 hover:shadow-md flex flex-col rounded-xl border p-4 transition-[border-color,box-shadow]"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-semibold tracking-tight">{p.name}</h3>
        <div className="flex flex-wrap justify-end gap-1">
          <AnimatePresence initial={false}>
            {p.signals.map((s) => (
              <motion.span key={s.kind} {...fade} layout>
                <SignalBadge s={s} />
              </motion.span>
            ))}
          </AnimatePresence>
        </div>
      </div>

      {(p.headline || p.summary) && (
        <div className="border-primary/20 bg-primary/[0.04] mt-3 space-y-0.5 rounded-lg border px-3 py-2.5">
          <div className="text-primary flex items-center gap-1 text-[0.68rem] font-semibold tracking-wide uppercase [&>svg]:size-3">
            <Sparkles />
            {t("ov.summary")}
          </div>
          {writing ? (
            <SummarySkeleton small />
          ) : (
            <>
              {p.headline && <div className="text-sm leading-snug font-medium">{p.headline}</div>}
              {p.summary && !open && (
                <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs leading-relaxed">{plain(p.summary)}</p>
              )}
            </>
          )}
        </div>
      )}
      {invalid && <p className="text-destructive mt-2 text-sm">{invalid.reason}</p>}

      <Collapse open={open && hasDetails}>
        <div className="space-y-3 pt-3 text-sm">
          {p.summary && <Markdown text={p.summary} className="text-foreground/80 text-sm leading-relaxed" />}
        </div>
      </Collapse>

      <div className="text-muted-foreground mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-xs">
        {p.lastSession && (
          <span className="inline-flex items-center gap-1" title={p.lastSession.at}>
            <Clock className="size-3.5" />
            {t("lastPulse", { when: ago(p.lastSession.days) })}
          </span>
        )}
        {p.deadline && (
          <span className="inline-flex items-center gap-1">
            <CalendarClock className="size-3.5" />
            {t("dueOn", { date: fmtDate(p.deadline, locale) })}
          </span>
        )}
        {hasDetails && (
          <button
            type="button"
            className="hover:text-foreground inline-flex items-center gap-1"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            <motion.span animate={{ rotate: open ? 180 : 0 }} transition={spring} className="inline-flex">
              <ChevronDown className="size-3.5" />
            </motion.span>
            {open ? t("hide") : t("ov.more")}
          </button>
        )}
      </div>

      {p.status === "active" && (
        <div className="mt-3 flex gap-2 border-t pt-3">
          <Button size="sm" className="flex-1" disabled title={t("continueSoon")}>
            <MessageSquare />
            {t("continue")}
          </Button>
          <Button size="sm" variant="outline" className="flex-1" onClick={() => navTo(`/projects/${p.id}/intents`)}>
            <Factory />
            {t("in.tab")}
          </Button>
        </div>
      )}
    </motion.article>
  );
}

/* ---------- layout ---------- */

/* Solid monochrome hammer, drawn here because lucide has outline icons only. Exploration: may become the logo file later. */
function ForgeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="4.6 2.1 19 17.3" fill="currentColor" className={className} aria-hidden="true">
      <g id="forge-mark">
        <g transform="rotate(45 12 12) translate(12 12) scale(0.92) translate(-12 -12)">
          <rect x="10.5" y="8.5" width="3" height="14" rx="1.5" />
          <path
            transform="translate(24 0) scale(-1 1)"
            d="M4 3.5a1 1 0 0 1 1-1h3v1h8.5L20 5v3l-3.5 1.5H8v1H5a1 1 0 0 1-1-1z"
          />
        </g>
      </g>
    </svg>
  );
}

type NavItem = { id: string; icon: ReactNode; label: string; active?: boolean; onClick?: () => void };

function useCollapsed() {
  const [collapsed, set] = useState(() => {
    try {
      return localStorage.getItem("forge-sidebar") === "collapsed";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    const next = !collapsed;
    try {
      localStorage.setItem("forge-sidebar", next ? "collapsed" : "open");
    } catch {}
    set(next);
  };
  return { collapsed, toggle };
}

/* Portal tooltip for small status hints inside overflow-hidden containers (such as the sidebar footer). */
function InfoTip({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: r.left + r.width / 2, y: r.top });
  };
  return (
    <>
      <span
        ref={ref}
        role="img"
        aria-label={text}
        onMouseEnter={show}
        onMouseLeave={() => setPos(null)}
        onClick={(e) => {
          e.stopPropagation();
          setPos((p) =>
            p
              ? null
              : (() => {
                  const r = ref.current?.getBoundingClientRect();
                  return r ? { x: r.left + r.width / 2, y: r.top } : null;
                })(),
          );
        }}
        className="text-muted-foreground/70 hover:text-foreground inline-flex shrink-0 items-center transition-colors"
      >
        <Info className="size-3" />
      </span>
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {pos && (
              <motion.div
                role="tooltip"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.14 }}
                style={{ left: Math.max(12, pos.x - 20), bottom: window.innerHeight - pos.y + 10 }}
                className="bg-popover text-popover-foreground pointer-events-none fixed z-50 max-w-64 rounded-xl border px-3 py-2 text-xs leading-relaxed shadow-lg"
              >
                {text}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}

function Sidebar({
  machine,
  live,
  collapsed,
  onToggle,
  view,
  go,
  profile,
}: {
  machine?: string;
  live: boolean;
  collapsed: boolean;
  onToggle: () => void;
  view: View;
  go: (v: View) => void;
  profile: Profile | null;
}) {
  const groups: { label: string; items: NavItem[] }[] = [
    {
      label: t("nav.workspace"),
      items: [
        { id: "home", icon: <Home />, label: t("nav.home"), active: view === "home", onClick: () => go("home") },
        {
          id: "projects",
          icon: <FolderKanban />,
          label: t("nav.projects"),
          active: view === "projects" || view === "project",
          onClick: () => go("projects"),
        },
        {
          id: "tasks",
          icon: <ListChecks />,
          label: t("nav.tasks"),
          active: view === "tasks",
          onClick: () => go("tasks"),
        },
        {
          id: "notes",
          icon: <NotebookPen />,
          label: t("nav.notes"),
          active: view === "notes",
          onClick: () => go("notes"),
        },
        {
          id: "files",
          icon: <Files />,
          label: t("nav.files"),
          active: view === "files",
          onClick: () => go("files"),
        },
      ],
    },
    {
      label: t("nav.build"),
      items: [
        {
          id: "intents",
          icon: <Zap />,
          label: t("nav.intents"),
          active: view === "intents",
          onClick: () => go("intents"),
        },
      ],
    },
    {
      label: t("nav.manage"),
      items: [
        { id: "memory", icon: <Brain />, label: t("nav.knowledge") },
        { id: "library", icon: <Library />, label: t("nav.library") },
      ],
    },
  ];
  return (
    <motion.aside
      initial={false}
      animate={{ width: collapsed ? 64 : 256 }}
      transition={soft}
      className="bg-sidebar text-sidebar-foreground hidden shrink-0 flex-col overflow-hidden border-r md:flex"
    >
      {/* fixed geometry: nothing changes class when collapsing. Every icon keeps its x (the center of the 64 px rail),
          texts stay mounted and fade while the width clips them, and the toggle slides to the rail's center. */}
      <div className="relative flex h-16 shrink-0 items-center px-6">
        {/* the wordmark goes to the Home (a real link: Ctrl/Cmd-click opens a new tab) */}
        <motion.a
          href="/"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go("home");
          }}
          initial={false}
          animate={{ opacity: collapsed ? 0 : 1 }}
          transition={{ duration: collapsed ? 0.1 : 0.2, delay: collapsed ? 0 : 0.08 }}
          inert={collapsed}
          aria-label={t("nav.home")}
          className={cn(
            "text-foreground focus-visible:ring-ring/40 -mx-1 cursor-pointer whitespace-nowrap rounded-md px-1 text-xl font-bold tracking-tight outline-none focus-visible:ring-3",
            collapsed && "pointer-events-none",
          )}
        >
          <ForgeMark className="mr-[0.3em] inline-block h-[0.72em] w-auto align-baseline" />
          forge
        </motion.a>
        <motion.div
          initial={false}
          animate={{ x: collapsed ? 16 : 256 - 12 - 32 }}
          transition={soft}
          className="absolute top-4 left-0"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggle}
            aria-label={collapsed ? t("sidebar.expand") : t("sidebar.collapse")}
            title={collapsed ? t("sidebar.expand") : t("sidebar.collapse")}
          >
            <motion.span
              key={String(collapsed)}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={spring}
              className="inline-flex"
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </motion.span>
          </Button>
        </motion.div>
      </div>
      {/* the area shown (Personal, Work… or all): its mark sits on the rail's center like every icon below */}
      <div className="shrink-0 px-3 pt-1">
        <AreaSwitcher
          collapsed={collapsed}
          onManage={() => {
            history.pushState(null, "", "/settings?tab=areas");
            window.dispatchEvent(new PopStateEvent("popstate"));
          }}
        />
      </div>
      <nav className="flex-1 space-y-5 overflow-x-hidden overflow-y-auto px-3 pt-3 pb-2">
        {groups.map((g, gi) => (
          <div key={g.label}>
            {/* the group's name, and in the rail a short line in its place: the same box, crossfaded, so nothing below moves */}
            <div className="relative pb-2">
              <motion.div
                initial={false}
                animate={{ opacity: collapsed ? 0 : 1 }}
                transition={railFade(collapsed)}
                aria-hidden={collapsed}
                className="text-muted-foreground whitespace-nowrap px-3 text-[0.68rem] leading-4 font-semibold uppercase tracking-wider"
              >
                {g.label}
              </motion.div>
              {gi > 0 && (
                <motion.div
                  initial={false}
                  animate={{ opacity: collapsed ? 1 : 0 }}
                  transition={railFade(!collapsed)}
                  className="bg-border absolute top-0.5 left-3 h-px w-4" /* in the rail, halfway between the groups: (gap 20 + box 24) / 2 - 20; none above the first group */
                />
              )}
            </div>
            <ul className="space-y-0.5">
              {g.items.map((it) => (
                <li key={it.id}>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    disabled={!it.onClick || !canOpen(it.id)}
                    onClick={it.onClick}
                    title={releaseOf(it.id) ? `${it.label} · ${releaseText(it.id)}` : collapsed ? it.label : undefined}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors [&>svg]:size-4 [&>svg]:shrink-0",
                      it.active
                        ? "bg-sidebar-active text-foreground font-medium"
                        : "hover:bg-sidebar-active/60 disabled:opacity-50 disabled:hover:bg-transparent",
                    )}
                    aria-current={it.active ? "page" : undefined}
                  >
                    {it.icon}
                    <motion.span
                      initial={false}
                      animate={{ opacity: collapsed ? 0 : 1 }}
                      transition={railFade(collapsed)}
                      aria-hidden={collapsed}
                      className="min-w-0 flex-1 truncate whitespace-nowrap"
                    >
                      {it.label}
                    </motion.span>
                    {releaseOf(it.id) && (
                      <motion.span
                        initial={false}
                        animate={{ opacity: collapsed ? 0 : 1 }}
                        transition={railFade(collapsed)}
                        aria-hidden={collapsed}
                        className="flex shrink-0"
                      >
                        <ReleaseTag id={it.id} />
                      </motion.span>
                    )}
                  </motion.button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      {/* who and where: photo, name, this machine and the live link. One button that opens Settings, with a quiet gear
          at its end saying so (the user's own things live with the user, not with the system's sections). */}
      <div className="border-t px-2 py-3">
        <SyncButton collapsed={collapsed} />
        <button
          type="button"
          onClick={() => go("settings")}
          aria-label={t("nav.settings")}
          aria-current={view === "settings" ? "page" : undefined}
          className={cn(
            "group/user flex w-full items-center gap-3 overflow-hidden rounded-xl p-1.5 text-left transition-colors",
            view === "settings" ? "bg-sidebar-active" : "hover:bg-sidebar-active/60",
          )}
        >
          <span className="relative">
            <Avatar profile={profile} className="size-9 text-sm" />
            <span
              className={cn(
                "ring-sidebar absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2",
                live ? "bg-success" : "bg-warning",
              )}
            />
          </span>
          <motion.span
            initial={false}
            animate={{ opacity: collapsed ? 0 : 1 }}
            transition={railFade(collapsed)}
            aria-hidden={collapsed}
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            <span className="min-w-0 flex-1 whitespace-nowrap">
              <span className="text-foreground block truncate text-sm font-medium">
                {profile?.name ?? t("set.noName")}
              </span>
              <span className="text-muted-foreground flex items-center gap-1 text-xs">
                <span className="min-w-0 truncate">{machine ?? "…"}</span>
                <span className="shrink-0">· {live ? t("live") : t("offline")}</span>
                <InfoTip text={live ? t("live.tip") : t("offline.tip")} />
              </span>
            </span>
            <Settings
              className={cn(
                "size-4 shrink-0 transition-[color,rotate] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/user:rotate-90 motion-reduce:transition-none",
                view === "settings" ? "text-foreground" : "text-muted-foreground/60 group-hover/user:text-foreground",
              )}
              strokeWidth={1.75}
            />
          </motion.span>
        </button>
      </div>
    </motion.aside>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
}) {
  const uid = useId(); // each instance has its own sliding pill, even with the same label
  return (
    <div role="group" aria-label={label} className="bg-muted flex rounded-lg p-0.5 text-xs font-medium">
      {options.map(([v, text]) => (
        <button
          type="button"
          key={v}
          onClick={() => onChange(v)}
          className={cn(
            "relative rounded-md px-2.5 py-1 transition-colors",
            v === value ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {v === value && (
            <motion.span
              layoutId={`seg-${uid}`}
              transition={spring}
              className="bg-background absolute inset-0 rounded-md shadow-xs"
            />
          )}
          <span className="relative">{text}</span>
        </button>
      ))}
    </div>
  );
}

/* ---------- greeting and widgets ---------- */

function greetingKey(hour: number) {
  if (hour >= 5 && hour < 12) return { key: "greet.morning", icon: <Sunrise /> };
  if (hour >= 12 && hour < 18) return { key: "greet.afternoon", icon: <Sunset /> };
  return { key: "greet.evening", icon: <MoonIcon /> };
}

function NameForm({
  initial,
  onSave,
  onCancel,
}: {
  initial?: string;
  onSave: (name: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [value, setValue] = useState(initial ?? "");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    setError(false);
    try {
      await onSave(value.trim());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <input
        autoFocus
        value={value}
        maxLength={40}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel?.()}
        placeholder={t("setup.placeholder")}
        aria-label={t("setup.placeholder")}
        className="bg-background focus-visible:ring-ring/40 h-9 w-64 rounded-lg border px-3 text-sm outline-none focus-visible:ring-2"
      />
      <Button type="submit" size="sm" disabled={busy || !value.trim()}>
        <Check />
        {t("setup.save")}
      </Button>
      {onCancel && (
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("setup.cancel")}
        </Button>
      )}
      {error && <span className="text-destructive text-sm">{t("setup.error")}</span>}
    </form>
  );
}

/* No page header (each page has its own title); the date lives here, over the greeting. */
function Greeting({
  name,
  onSave,
  summary,
  date,
}: {
  name: string | null | undefined;
  onSave: (n: string) => Promise<void>;
  summary: { active: number; attention: number; due: number } | null;
  date?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    const id = setInterval(() => setHour(new Date().getHours()), 60_000);
    return () => clearInterval(id);
  }, []);
  const g = greetingKey(hour);
  const calm = summary && summary.attention === 0 && summary.due === 0;
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={soft} className="min-w-0">
      <div className="text-muted-foreground mb-2 flex items-center gap-2 text-sm [&>svg]:size-4">
        {g.icon}
        <span className="first-letter:uppercase">{date ?? t("greet.lead")}</span>
      </div>
      <h1 className="group/name flex flex-wrap items-center gap-x-2 text-3xl font-semibold tracking-tight">
        <span>
          {t(g.key)}
          {name ? "," : name === null ? "!" : ""}
        </span>
        <AnimatePresence mode="wait" initial={false}>
          {name && !editing && (
            <motion.span
              key={name}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={soft}
              className="text-primary"
            >
              {name}
            </motion.span>
          )}
        </AnimatePresence>
        {name && !editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            title={t("setup.edit")}
            aria-label={t("setup.edit")}
            className="text-muted-foreground hover:text-foreground rounded-md p-1 opacity-0 transition-opacity group-hover/name:opacity-100 focus-visible:opacity-100"
          >
            <Pencil className="size-4" />
          </button>
        )}
      </h1>
      {summary && (
        <p className="text-muted-foreground mt-2 text-sm">{calm ? t("greet.calm") : t("greet.sum", summary)}</p>
      )}
      <Collapse open={name === null || editing}>
        <div className="bg-card mt-4 max-w-xl rounded-2xl border p-5 shadow-xs">
          <div className="font-medium">{t("setup.title")}</div>
          <p className="text-muted-foreground mt-1 mb-3 text-sm">{t("setup.hint")}</p>
          <NameForm
            initial={name ?? undefined}
            onSave={async (n) => {
              await onSave(n);
              setEditing(false);
            }}
            onCancel={editing ? () => setEditing(false) : undefined}
          />
        </div>
      </Collapse>
    </motion.div>
  );
}

/* The frame around each widget's content: grip to drag (".widget-drag"), X to remove. The grid positions it. */
function WidgetChrome({
  editing,
  onRemove,
  children,
}: {
  editing: boolean;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <motion.div
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={soft}
        className="widget-body h-full [&>*]:h-full"
      >
        {children}
      </motion.div>
      <AnimatePresence>
        {editing && (
          <motion.div
            initial={{ opacity: 0, y: 4, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.9 }}
            transition={spring}
            className="bg-card absolute -top-3 left-1/2 z-10 -ml-[29px] flex items-center gap-0.5 rounded-lg border p-0.5 shadow-sm"
          >
            <button
              type="button"
              title={t("w.drag")}
              aria-label={t("w.drag")}
              className="widget-drag text-muted-foreground hover:text-foreground hover:bg-muted cursor-grab rounded-md p-1 touch-none active:cursor-grabbing"
            >
              <GripVertical className="size-4" />
            </button>
            <button
              type="button"
              onClick={onRemove}
              title={t("w.remove")}
              aria-label={t("w.remove")}
              className="text-muted-foreground hover:text-destructive hover:bg-muted rounded-md p-1"
            >
              <X className="size-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

const WIDGET_META: Record<WidgetId, { label: string; icon: ReactNode }> = {
  "stat-active": { label: "stat.active", icon: <FolderKanban /> },
  "stat-doing": { label: "stat.doing", icon: <ListChecks /> },
  "stat-due": { label: "stat.due", icon: <CalendarClock /> },
  "stat-notes": { label: "stat.notes", icon: <FileText /> },
  "stat-waiting": { label: "stat.waiting", icon: <Hourglass /> },
  active: { label: "sec.continue", icon: <History /> },
  projects: { label: "sec.projects", icon: <FolderOpen /> },
  quicknote: { label: "sec.quickNote", icon: <NotebookPen /> },
  notes: { label: "sec.notes", icon: <FileText /> },
  tasks: { label: "sec.tasks", icon: <ListTodo /> },
  intents: { label: "nav.intents", icon: <Zap /> },
  doing: { label: "sec.doing", icon: <ListChecks /> },
  due: { label: "sec.due", icon: <CalendarClock /> },
  attention: { label: "sec.attention", icon: <AlertTriangle /> },
  activity: { label: "sec.activity", icon: <Clock /> },
  planned: { label: "sec.planned", icon: <Lightbulb /> },
  waiting: { label: "sec.waiting", icon: <Hourglass /> },
  knowledge: { label: "sec.knowledge", icon: <Brain /> },
  paused: { label: "sec.paused", icon: <PauseCircle /> },
};

/* Restoring discards positions and sizes too, so it is its own action, and asks once more before doing it. */
function ResetLayoutButton({ onReset }: { onReset: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(id);
  }, [armed]);
  return (
    <Button
      size="sm"
      variant="ghost"
      className={cn(armed && "text-destructive hover:text-destructive")}
      onClick={() => {
        if (!armed) return setArmed(true);
        onReset();
        setArmed(false);
      }}
    >
      <RotateCcw />
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={armed ? "c" : "r"}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.12 }}
        >
          {t(armed ? "w.resetConfirm" : "w.reset")}
        </motion.span>
      </AnimatePresence>
    </Button>
  );
}

function AddWidgetMenu({ hidden, onAdd }: { hidden: WidgetId[]; onAdd: (id: WidgetId) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>
        <motion.span animate={{ rotate: open ? 45 : 0 }} transition={spring} className="inline-flex">
          <Plus />
        </motion.span>
        {t("w.add")}
        {hidden.length > 0 && (
          <span className="bg-primary text-primary-foreground rounded-full px-1.5 text-[0.65rem] leading-4">
            {hidden.length}
          </span>
        )}
      </Button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={spring}
            style={{ transformOrigin: "top right" }}
            className="bg-popover text-popover-foreground absolute right-0 z-40 mt-2 w-64 rounded-xl border p-1.5 shadow-lg"
          >
            {hidden.length === 0 ? (
              <p className="text-muted-foreground px-2.5 py-2 text-sm">{t("w.none")}</p>
            ) : (
              hidden.map((id) => (
                <button
                  type="button"
                  key={id}
                  onClick={() => {
                    onAdd(id);
                    setOpen(false);
                  }}
                  className="hover:bg-muted flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm [&>svg]:size-4"
                >
                  {WIDGET_META[id].icon}
                  <span className="flex-1">{t(WIDGET_META[id].label)}</span>
                  <Plus className="text-muted-foreground" />
                </button>
              ))
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* The grid measures its own width. It mounts only once the data is in, so the measuring starts with it. */
function HomeGrid({
  widgets,
  render,
  editing,
  onBreakpoint,
}: {
  widgets: ReturnType<typeof useGrid>;
  render: (id: WidgetId) => ReactNode;
  editing: boolean;
  onBreakpoint: (bp: Bp) => void;
}) {
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true });
  const bp = bpFor(width);
  useEffect(() => onBreakpoint(bp), [bp]);
  const save = (layout: Layout) => bp === "lg" && widgets.edited(layout);
  return (
    <div ref={containerRef} className="-mx-1">
      {mounted && (
        <Responsive
          className={cn("forge-grid", editing && "is-editing")}
          width={width}
          layouts={widgets.layouts}
          breakpoints={BREAKPOINTS}
          cols={COLS}
          rowHeight={ROW_HEIGHT}
          compactor={FLOW}
          margin={[GAP, GAP]}
          containerPadding={[4, 12]}
          dragConfig={{ enabled: editing, handle: ".widget-drag", threshold: 3 }}
          resizeConfig={{ enabled: editing, handles: ["sw", "w", "e", "se", "s"] }}
          onDragStop={save}
          onResizeStop={save}
        >
          {widgets.visible.map((id) => (
            <div key={id} className="group/w widget-cell relative">
              <WidgetChrome editing={editing} onRemove={() => widgets.remove(id)}>
                {render(id)}
              </WidgetChrome>
            </div>
          ))}
        </Responsive>
      )}
    </div>
  );
}

/* ---------- page ---------- */

export function App() {
  const [bp, setBp] = useState<Bp>("lg");
  useEffect(() => {
    if (bp !== "lg") setEditing(false);
  }, [bp]);
  const { data, error, live, reload } = useHome();
  const { dark, toggle } = useTheme();
  const { lang, change, locale } = useLang();
  const [showPaused, setShowPaused] = useState(false);
  const sidebar = useCollapsed();
  const profile = useProfile();
  const widgets = useGrid();
  const taskWidget = useTaskWidget();
  const {
    view,
    id: projectId,
    section: projectSection,
    task: taskId,
    note: notePath,
    file: filePath,
    intent: intentRef,
    go,
  } = useView();
  useUpdateNotice();
  const home = useHomeData(data, lang);
  /* projects with an alert, plus the intents stopped until the user answers */
  const attention = countAttention(data, home.waitingIntents);
  /* tab title follows the language; the count of things needing attention shows first, like an inbox */
  useEffect(() => {
    if (view === "project") return; // the project page names the tab after the project
    const n = attention;
    document.title = `${n ? `(${n}) ` : ""}${t(VIEW_TITLE[view])} · Forge`;
  }, [lang, attention, view]);
  useEffect(() => {
    if (view !== "home") setEditing(false);
  }, [view]);
  const [editing, setEditing] = useState(false);
  const [quickTask, setQuickTask] = useState<{ projectId: string; tid: string; from?: DOMRect | null } | null>(null);
  const [quickNote, setQuickNote] = useState<{
    projectId: string;
    path: string;
    from?: DOMRect | null;
    fresh?: string;
  } | null>(null);
  useEffect(() => {
    const onTask = (e: Event) => {
      const d = (e as CustomEvent<{ projectId: string; tid: string; from?: DOMRect | null }>).detail;
      if (d?.projectId && d?.tid) setQuickTask(d);
    };
    const onNote = (e: Event) => {
      const d = (e as CustomEvent<{ projectId: string; path: string; from?: DOMRect | null; fresh?: string }>).detail;
      if (d?.projectId && d?.path) setQuickNote(d);
    };
    /* leaving a quick view for an intent or the settings closes it ("Open full page" closes itself) */
    const onLeave = (e: Event) => {
      if (/\/(intents(\/|$)|settings$)/.test((e as CustomEvent<string>).detail)) setQuickTask(null);
    };
    window.addEventListener("forge:navigate", onLeave);
    window.addEventListener("forge:open-task", onTask);
    window.addEventListener("forge:open-note", onNote);
    return () => {
      window.removeEventListener("forge:navigate", onLeave);
      window.removeEventListener("forge:open-task", onTask);
      window.removeEventListener("forge:open-note", onNote);
    };
  }, []);
  /* Area switch: fade the content out, and once the new area is chosen, leave a page (or a quick view) that is not in it
     for the Home, fetch its data, and fade back in. Nothing on screen changes while it is visible. */
  const routeRef = useRef({ view, projectId });
  routeRef.current = { view, projectId };
  useEffect(() => {
    const switched = async (e: Event) => {
      const area = (e as CustomEvent<string>).detail;
      let moved = false;
      try {
        if (area && area !== "all") {
          const list = ((await fetch("/api/projects").then((r) => r.json())).data?.projects ?? []) as {
            id: string;
            area?: string;
          }[];
          const first =
            ((await fetch("/api/areas").then((r) => r.json())).data?.areas?.[0]?.id as string | undefined) ??
            "personal";
          const areaOf = (id: string) =>
            id.startsWith("_")
              ? id === "_general"
                ? "personal"
                : id.slice(1)
              : (list.find((p) => p.id === id)?.area ?? first);
          const r = routeRef.current;
          if (r.view === "project" && r.projectId && areaOf(r.projectId) !== area) {
            go("home");
            moved = true;
          }
          setQuickTask((q) => (q && areaOf(q.projectId) !== area ? null : q));
          setQuickNote((q) => (q && areaOf(q.projectId) !== area ? null : q));
        }
        await reload();
        /* leaving the page runs the view swap (out, then in); let it finish while hidden, or it shows as a second blink */
        if (moved) await new Promise((r) => setTimeout(r, (swapOut.duration! + swapIn.duration!) * 1000 + 40));
        /* let the new area's page mount and fetch while hidden, so the fade in has nothing else to do */
        await new Promise((r) =>
          "requestIdleCallback" in window ? requestIdleCallback(() => r(null), { timeout: 400 }) : setTimeout(r, 150),
        );
      } finally {
        window.dispatchEvent(new Event("forge:area-in"));
      }
    };
    window.addEventListener("forge:area", switched);
    return () => window.removeEventListener("forge:area", switched);
  }, []);
  useEffect(() => {
    if (!editing) return;
    const esc = (e: KeyboardEvent) =>
      e.key === "Escape" && !document.querySelector("[aria-expanded=true]") && setEditing(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [editing]);

  const ps = data?.projects ?? [];
  const active = ps.filter((p) => p.status === "active");
  const waiting = ps.filter((p) => p.status === "waiting");
  const paused = ps.filter((p) => p.status === "paused");
  const due = ps.filter((p) => p.deadline && p.signals.some((s) => s.kind === "due-soon" || s.kind === "overdue"));
  const horizon = data?.limits.deadlineHorizonDays ?? 14;
  const stats = homeStats(home);

  function renderWidget(id: WidgetId): ReactNode {
    if (!data) return null;
    switch (id) {
      case "stat-active": {
        const list = (home.d?.live ?? []).filter((p) => p.status === "active");
        const noteCounts = home.d?.noteCounts ?? {};
        return (
          <Stat
            icon={<FolderKanban />}
            label={t("stat.active")}
            value={data.summary.active}
            of={data.limits.wipEnabled ? data.limits.wipLimit : undefined}
            meter={
              data.limits.wipEnabled ? (
                <CapacityMeter used={data.summary.active} cap={data.limits.wipLimit} />
              ) : undefined
            }
            hint={
              data.summary.overWip
                ? t("stat.overFocus", { n: data.summary.active - data.limits.wipLimit })
                : t("stat.activeHint")
            }
            tone={data.summary.overWip ? "warning" : undefined}
          >
            {/* active projects styled like the Projects widget, with quick jump to tasks or notes on hover */}
            {list.length ? (
              <ul>
                {list.map((p) => {
                  const notes = noteCounts[p.id] ?? 0;
                  return (
                    <li key={p.id} className="group/p relative">
                      <button
                        type="button"
                        onClick={() => go("project", p.id)}
                        className={cn(statRowCls, "group-hover/p:pr-16 focus-within:pr-16")}
                      >
                        <ProjectImage p={p} className="size-8 shrink-0 rounded-lg text-[0.7rem]" />
                        <span className="min-w-0 flex-1">
                          <span className="group-hover:text-primary block truncate text-sm font-medium transition-colors">
                            {p.name}
                          </span>
                          <span className="text-muted-foreground block truncate text-xs">
                            {p.tasksOpen
                              ? t(p.tasksOpen === 1 ? "hw.openOne" : "hw.openN", { n: p.tasksOpen })
                              : t("hw.noOpenTasks")}{" "}
                            · {t(notes === 1 ? "hw.notesOne" : "hw.notesN", { n: notes })}
                          </span>
                        </span>
                      </button>
                      <span className="absolute top-1/2 right-1 flex -translate-y-1/2 gap-0.5 opacity-0 transition-opacity group-hover/p:opacity-100 focus-within:opacity-100">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title={t("tk.tab")}
                          aria-label={`${p.name} · ${t("tk.tab")}`}
                          onClick={() => go("project", p.id, "tasks")}
                        >
                          <ListChecks />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title={t("nt.tab")}
                          aria-label={`${p.name} · ${t("nt.tab")}`}
                          onClick={() => go("project", p.id, "notes")}
                        >
                          <NotebookPen />
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-muted-foreground px-2 py-1 text-xs">{t("hw.noActive")}</p>
            )}
          </Stat>
        );
      }
      case "stat-doing": {
        const list = home.d?.doing ?? [];
        const doingHint = stats?.doing
          ? stats.doingProjects === 0
            ? t("stat.doingGeneral")
            : stats.doingProjects === 1
              ? t("stat.doingOne")
              : t("stat.doingHint", { n: stats.doingProjects })
          : t("stat.doingNone");
        return (
          <Stat icon={<ListChecks />} label={t("stat.doing")} value={stats?.doing ?? "–"} hint={doingHint}>
            {list.length ? (
              <ul>
                {list.map(({ p, task }) => (
                  <li key={`${p.id}/${task.id}`}>
                    <button type="button" onClick={() => openTask(p.id, task.id)} className={statRowCls}>
                      <ProjectImage p={p} className="size-8 shrink-0 rounded-lg text-[0.7rem]" />
                      <span className="min-w-0 flex-1">
                        <span className="group-hover:text-primary block truncate text-sm font-medium transition-colors">
                          {taskName(task)}
                        </span>
                        <span className="text-muted-foreground block truncate text-xs">{p.name}</span>
                      </span>
                      <ChevronRight className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground px-2 py-1 text-xs">{t("hw.noDoing")}</p>
            )}
          </Stat>
        );
      }
      case "stat-due": {
        const list = home.d?.dated ?? [];
        return (
          <Stat
            icon={<CalendarClock />}
            label={t("stat.due")}
            value={stats?.dates ?? "–"}
            hint={
              stats?.late
                ? stats.late === 1
                  ? t("stat.lateOne")
                  : t("stat.late", { n: stats.late })
                : t("stat.dueHint", { days: horizon })
            }
            tone={stats?.late ? "warning" : undefined}
          >
            {list.length ? (
              <ul>
                {list.map((x) => (
                  <li key={x.key}>
                    <button
                      type="button"
                      onClick={() => (x.task ? openTask(x.p.id, x.task.id) : nav(`/projects/${x.p.id}`))}
                      className={statRowCls}
                    >
                      <ProjectImage p={x.p} className="size-8 shrink-0 rounded-lg text-[0.7rem]" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="group-hover:text-primary min-w-0 flex-1 truncate text-sm font-medium transition-colors">
                            {x.task ? taskName(x.task) : x.p.name}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 text-xs tabular-nums",
                              x.late ? "text-destructive font-medium" : "text-muted-foreground",
                            )}
                          >
                            {fmtDate(x.date, locale)}
                          </span>
                        </span>
                        <span className="text-muted-foreground block truncate text-xs">
                          {x.task ? x.p.name : t("hw.projectDeadline")}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground px-2 py-1 text-xs">{t("none.due", { days: horizon })}</p>
            )}
          </Stat>
        );
      }
      case "stat-notes": {
        const total = home.d ? Object.values(home.d.noteCounts).reduce((a, b) => a + b, 0) : undefined;
        const week = home.d ? home.d.recentNotes.filter((n) => Date.now() - n.mtime < 7 * 86_400_000).length : 0;
        const list = (home.d?.recentNotes ?? []).slice(0, 8);
        return (
          <Stat
            icon={<FileText />}
            label={t("stat.notes")}
            value={total ?? "–"}
            hint={week ? (week === 1 ? t("stat.notesWeekOne") : t("stat.notesWeek", { n: week })) : t("stat.notesHint")}
          >
            {list.length ? (
              <ul>
                {list.map((n) => {
                  const parts = n.path.replace(/\.md$/i, "").split("/");
                  return (
                    <li key={`${n.project}/${n.path}`}>
                      <button type="button" onClick={() => openNote(n.project, n.path)} className={statRowCls}>
                        <ProjectImage p={n.p} className="size-8 shrink-0 rounded-lg text-[0.7rem]" />
                        <span className="min-w-0 flex-1">
                          <span className="group-hover:text-primary block truncate text-sm font-medium transition-colors">
                            {n.title}
                          </span>
                          <span className="text-muted-foreground block truncate text-xs">
                            {[n.p.name, ...parts.slice(0, -1)].join(" / ")}
                          </span>
                        </span>
                        <ChevronRight className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-muted-foreground px-2 py-1 text-xs">{t("hw.noNotes")}</p>
            )}
          </Stat>
        );
      }
      case "stat-waiting":
        return (
          <Stat icon={<Hourglass />} label={t("stat.waiting")} value={waiting.length} hint={t("stat.waitingHint")} />
        );
      case "active":
        return (
          <Panel title={t("sec.continue")} icon={<History />}>
            <ContinueWidget home={home} locale={locale} />
          </Panel>
        );
      case "projects":
        return (
          <Panel title={t("sec.projects")} icon={<FolderOpen />} count={home.d?.live.length}>
            <ProjectsWidget home={home} />
          </Panel>
        );
      case "quicknote":
        return (
          <Panel title={t("sec.quickNote")} icon={<NotebookPen />} fill>
            <QuickNoteWidget home={home} locale={locale} />
          </Panel>
        );
      case "notes":
        return (
          <Panel
            title={t("sec.notes")}
            icon={<FileText />}
            count={home.d ? Object.values(home.d.noteCounts).reduce((a, b) => a + b, 0) : undefined}
          >
            <NotesWidget home={home} locale={locale} />
          </Panel>
        );
      case "tasks":
        return (
          <Panel
            title={t("sec.tasks")}
            icon={<ListTodo />}
            split
            action={<TasksWidgetOptions home={home} settings={taskWidget} />}
          >
            <TasksWidget home={home} settings={taskWidget} locale={locale} />
          </Panel>
        );
      case "intents":
        return (
          <Panel title={t("nav.intents")} icon={<Zap />} split action={<NewIntentAction home={home} locale={locale} />}>
            <IntentsWidget home={home} locale={locale} />
          </Panel>
        );
      case "doing":
        return (
          <Panel title={t("sec.doing")} icon={<ListChecks />} count={stats?.doing}>
            <DoingWidget home={home} locale={locale} />
          </Panel>
        );
      case "due":
        return (
          <Panel title={t("sec.due")} icon={<CalendarClock />} count={stats?.dates}>
            <DeadlinesWidget home={home} locale={locale} />
          </Panel>
        );
      case "attention":
        return (
          <Panel title={t("sec.attention")} icon={<AlertTriangle />} count={home.d?.needs.length}>
            <AttentionWidget home={home} />
          </Panel>
        );
      case "activity":
        return (
          <Panel title={t("sec.activity")} icon={<Clock />}>
            <ActivityWidget home={home} locale={locale} />
          </Panel>
        );
      case "planned":
        return (
          <Panel
            title={t("sec.planned")}
            icon={<Lightbulb />}
            count={home.d?.live.filter((p) => p.status === "planned").length}
          >
            <PlannedWidget home={home} />
          </Panel>
        );
      case "waiting":
        return (
          <Panel title={t("sec.waiting")} icon={<Hourglass />} count={waiting.length}>
            {waiting.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("none.waiting")}</p>
            ) : (
              <ul className="space-y-3">
                {waiting.map((p) => (
                  <li key={p.id}>
                    <div className="text-sm font-medium">{p.name}</div>
                    <div className="text-muted-foreground text-xs">
                      {p.waitingOn}
                      {p.lastSession ? ` · ${ago(p.lastSession.days)}` : ""}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        );
      case "knowledge":
        return (
          <Panel title={t("sec.knowledge")} icon={<Brain />}>
            <p className="text-muted-foreground text-sm">{t("knowledge.empty")}</p>
          </Panel>
        );
      case "paused":
        return (
          <Panel
            title={t("sec.paused")}
            icon={<PauseCircle />}
            count={paused.length}
            action={
              paused.length > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setShowPaused(!showPaused)}>
                  {showPaused ? t("hide") : t("show")}
                </Button>
              )
            }
          >
            {paused.length === 0 ? (
              <p className="text-muted-foreground text-sm">—</p>
            ) : (
              <AnimatePresence mode="wait" initial={false}>
                {showPaused ? (
                  <motion.div
                    key="cards"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    className="overflow-hidden"
                  >
                    <div className="grid gap-4 p-1 @2xl:grid-cols-2 @5xl:grid-cols-3 @7xl:grid-cols-4">
                      {paused.map((p) => (
                        <ProjectCard key={p.id} p={p} locale={locale} />
                      ))}
                    </div>
                  </motion.div>
                ) : (
                  <motion.div key="chips" {...fade} className="flex flex-wrap gap-2">
                    {paused.map((p) => (
                      <Badge key={p.id} variant="secondary">
                        {p.name}
                      </Badge>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            )}
          </Panel>
        );
    }
  }

  return (
    <MotionConfig reducedMotion="user" transition={soft}>
      <div className="flex h-screen overflow-hidden">
        <Sidebar
          machine={data?.machine.name}
          live={live}
          collapsed={sidebar.collapsed}
          onToggle={sidebar.toggle}
          view={view}
          go={go}
          profile={profile.profile}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <main className="min-h-0 flex-1 overflow-y-auto">
            <AreaFade>
              <AnimatePresence mode="wait" initial={false}>
                {view === "project" && projectId ? (
                  <motion.div key={`project-${projectId}`} className="p-6 lg:p-8" {...swapMotion}>
                    <ProjectPage
                      id={projectId}
                      section={projectSection}
                      taskId={taskId}
                      notePath={notePath}
                      filePath={filePath}
                      intentRef={intentRef}
                      onSection={(s) => go("project", projectId, s)}
                      tick={data}
                      locale={locale}
                      onBack={() => go("projects")}
                    />
                  </motion.div>
                ) : view === "projects" ? (
                  <motion.div key="projects" className="p-6 lg:p-8" {...swapMotion}>
                    <ProjectsPage tick={data} locale={locale} onOpen={(pid) => go("project", pid)} />
                  </motion.div>
                ) : view === "tasks" ? (
                  <motion.div key="tasks" className="p-6 lg:p-8" {...swapMotion}>
                    <GlobalTasksPage tick={data} locale={locale} />
                  </motion.div>
                ) : view === "notes" ? (
                  <motion.div key="notes" className="p-6 lg:p-8" {...swapMotion}>
                    <GlobalNotesPage tick={data} locale={locale} />
                  </motion.div>
                ) : view === "files" ? (
                  <motion.div key="files" className="p-6 lg:p-8" {...swapMotion}>
                    <GlobalFilesPage tick={data} locale={locale} />
                  </motion.div>
                ) : view === "intents" ? (
                  <motion.div key="intents" className="p-6 lg:p-8" {...swapMotion}>
                    <AreaIntentsPage tick={data} locale={locale} />
                  </motion.div>
                ) : view === "settings" ? (
                  <motion.div key="settings" className="p-6 lg:p-8" {...swapMotion}>
                    <SettingsPage
                      api={profile}
                      machine={data?.machine.name ?? null}
                      preferences={
                        <>
                          <div className="space-y-1.5">
                            <div className="text-sm font-medium">{t("set.language")}</div>
                            <Segmented
                              label={t("lang")}
                              value={lang}
                              options={[
                                ["en", "English"],
                                ["pt", "Português"],
                              ]}
                              onChange={change}
                            />
                          </div>
                          <div className="space-y-1.5">
                            <div className="text-sm font-medium">{t("set.theme")}</div>
                            <Segmented
                              label={t("theme")}
                              value={dark ? "dark" : "light"}
                              options={[
                                ["light", t("set.light")],
                                ["dark", t("set.dark")],
                              ]}
                              onChange={(v) => (v === "dark") !== dark && toggle()}
                            />
                          </div>
                        </>
                      }
                    />
                  </motion.div>
                ) : (
                  <motion.div key="home" className="space-y-6 p-6 lg:p-8" {...swapMotion}>
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <Greeting
                        name={profile.name}
                        onSave={profile.saveName}
                        summary={data ? { active: data.summary.active, attention, due: data.summary.dueSoon } : null}
                        date={
                          data
                            ? new Date(data.now).toLocaleDateString(locale, {
                                weekday: "long",
                                day: "numeric",
                                month: "long",
                              })
                            : undefined
                        }
                      />
                      <div className="flex items-center gap-2">
                        <AnimatePresence mode="popLayout" initial={false}>
                          {editing && (
                            <motion.div
                              key="add"
                              className="flex items-center gap-2"
                              initial={{ opacity: 0, x: 12 }}
                              animate={{ opacity: 1, x: 0 }}
                              exit={{ opacity: 0, x: 12 }}
                              transition={spring}
                            >
                              <ResetLayoutButton onReset={widgets.reset} />
                              <AddWidgetMenu hidden={widgets.hidden} onAdd={widgets.add} />
                            </motion.div>
                          )}
                        </AnimatePresence>
                        <motion.div layout transition={spring}>
                          {editing ? (
                            <Button size="sm" onClick={() => setEditing(false)}>
                              <Check />
                              {t("w.done")}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={bp !== "lg"}
                              title={bp !== "lg" ? t("w.widen") : undefined}
                              onClick={() => setEditing(true)}
                            >
                              <Pencil />
                              {t("w.edit")}
                            </Button>
                          )}
                        </motion.div>
                      </div>
                    </div>

                    <Collapse open={editing}>
                      <div className="border-primary/30 bg-primary/5 text-muted-foreground flex items-center gap-2 rounded-xl border border-dashed px-4 py-2.5 text-sm [&>svg]:size-4">
                        <Pencil className="text-primary shrink-0" />
                        <span className="flex-1">{t("w.editing")}</span>
                      </div>
                    </Collapse>

                    {error && (
                      <div className="border-destructive text-destructive rounded-xl border px-4 py-3 text-sm">
                        {error}
                      </div>
                    )}

                    {data && (
                      <motion.div variants={stagger} initial="hidden" animate="show" className="space-y-6">
                        {widgets.ready && (
                          <HomeGrid widgets={widgets} render={renderWidget} editing={editing} onBreakpoint={setBp} />
                        )}

                        {widgets.ready && widgets.visible.length === 0 && (
                          <motion.div
                            {...fade}
                            className="text-muted-foreground rounded-2xl border border-dashed py-16 text-center text-sm"
                          >
                            {t("w.empty")}
                          </motion.div>
                        )}
                      </motion.div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </AreaFade>
          </main>
          <TerminalDock />
        </div>
      </div>
      {/* global quick-view modals for tasks and notes, triggered from Home, Overview, Projects or Notes */}
      <AnimatePresence>
        {quickTask && (
          <TaskModal
            key={`${quickTask.projectId}/${quickTask.tid}`}
            projectId={quickTask.projectId}
            projectName={
              isGeneral(quickTask.projectId)
                ? t("scope.none")
                : (ps.find((p) => p.id === quickTask.projectId)?.name ?? quickTask.projectId)
            }
            taskId={quickTask.tid}
            from={quickTask.from}
            tick={data}
            locale={locale}
            onClose={() => setQuickTask(null)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {quickNote && (
          <NoteModal
            key={`${quickNote.projectId}/${quickNote.path}`}
            projectId={quickNote.projectId}
            projectName={
              isGeneral(quickNote.projectId)
                ? t("scope.none")
                : (ps.find((p) => p.id === quickNote.projectId)?.name ?? quickNote.projectId)
            }
            path={quickNote.path}
            fresh={quickNote.fresh}
            from={quickNote.from}
            tick={data}
            onClose={() => setQuickNote(null)}
          />
        )}
      </AnimatePresence>
      {/* every outcome notice (saved, failed, created, undo) shows here, bottom right, never inside the page */}
      <Toaster
        position="bottom-right"
        theme={dark ? "dark" : "light"}
        offset={20}
        toastOptions={{
          classNames: {
            toast: "!bg-card !text-foreground !border-border !rounded-xl !shadow-lg",
            description: "!text-muted-foreground",
            actionButton: "!bg-primary !text-primary-foreground !rounded-md",
            cancelButton: "!bg-transparent !text-muted-foreground hover:!text-foreground !rounded-md",
            success: "[&_[data-icon]]:!text-success",
            error: "[&_[data-icon]]:!text-destructive",
          },
        }}
      />
    </MotionConfig>
  );
}
