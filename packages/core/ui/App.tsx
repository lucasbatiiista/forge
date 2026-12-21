"use client";
/* Forge Home: the start screen (projects, software or not; knowledge; the software factory on top of them).
   Thin client of /api/harbor (D190), live through /api/events. Exploration phase: fast iterations, consolidate later. */
import { setLang, t, type Lang } from "@forge/shared";
import { Markdown, plain } from "./md";
import {
  AlertTriangle, BookOpen, CalendarClock, Check, GripVertical, Moon as MoonIcon, Pencil, Plus, RotateCcw, Sunrise, Sunset, X, ChevronDown, Clock, Factory, FolderKanban, Hourglass,
  Home, Library, MessageSquare, PanelLeftClose, PanelLeftOpen, PauseCircle, Settings, Zap,
 Sparkles, Activity, Lightbulb } from "lucide-react";
import { railFade, swapMotion } from "./swap";
import { ActivityWidget, AttentionWidget, ContinueWidget, DeadlinesWidget, DoingWidget, PlannedWidget, homeStats, useHomeData } from "./home-widgets";
import { AnimatePresence, LayoutGroup, MotionConfig, motion, type Transition, type Variants } from "motion/react";
import { Responsive, useContainerWidth, type Layout, type LayoutItem, type ResponsiveLayouts } from "react-grid-layout";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import type { Envelope } from "@forge/shared";
import type { HarborData, ProjectView, Signal } from "../src/harbor/types.ts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SyncButton } from "./sync";
import "./messages.ts";
import { Avatar, SettingsPage, useProfile, type Profile } from "./profile";
import { ProjectPage, ProjectsPage } from "./projects";
import { Toaster } from "sonner";

/* ---------- data, theme, language ---------- */

function useHarbor() {
  const [data, setData] = useState<HarborData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const apply = (env: Envelope<HarborData>) => (env.ok ? (setData(env.data), setError(null)) : setError(env.error.message));
    fetch("/api/harbor").then((r) => r.json()).then(apply).catch((e) => setError(String(e)));
    const es = new EventSource("/api/events");
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (m) => apply(JSON.parse(m.data));
    es.addEventListener("config", () => window.dispatchEvent(new Event("forge:config")));
    return () => es.close();
  }, []);
  return { data, error, live };
}

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try { localStorage.setItem("forge-theme", next ? "dark" : "light"); } catch {}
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
    try { localStorage.setItem("forge-lang", l); } catch {}
    document.documentElement.lang = l === "pt" ? "pt-BR" : "en";
    set(l);
  };
  return { lang, change, locale: lang === "pt" ? "pt-BR" : "en" };
}

/* The dev's name, from ~/.forge/config.toml through /api/profile. undefined = still loading. */
/* Two screens in one client: the Home and Settings. Real URLs (/ and /settings) so reload and back work. */
type View = "home" | "projects" | "project" | "settings";
/* /projects/<id> is a project's own page; the id is the folder name */
export type ProjectSection = "overview" | "tasks" | "settings";
const routeFrom = (path: string): { view: View; id?: string; section?: ProjectSection; task?: string } => {
  const p = path.replace(/\/+$/, "");
  const tm = /\/projects\/([a-z0-9][a-z0-9-]{0,63})\/tasks\/(t[a-z0-9]{4,24})$/.exec(p); // a task's own page
  if (tm) return { view: "project", id: tm[1], section: "tasks", task: tm[2] };
  const m = /\/projects\/([a-z0-9][a-z0-9-]{0,63})(?:\/(settings|tasks))?$/.exec(p);
  if (m) return { view: "project", id: m[1], section: (m[2] as ProjectSection | undefined) ?? "overview" };
  return { view: p.endsWith("/settings") ? "settings" : p.endsWith("/projects") ? "projects" : "home" };
};

const VIEW_TITLE: Record<View, string> = { home: "home.title", projects: "nav.projects", project: "nav.projects", settings: "nav.settings" };
function useView() {
  const [route, setRoute] = useState(() => routeFrom(location.pathname));
  useEffect(() => {
    const pop = () => setRoute(routeFrom(location.pathname));
    window.addEventListener("popstate", pop);
    /* other modules ask to navigate with a "forge:navigate" event carrying a path */
    const nav = (e: Event) => { const path = (e as CustomEvent<string>).detail; history.pushState(null, "", path); pop(); document.querySelector("main")?.scrollTo({ top: 0 }); };
    window.addEventListener("forge:navigate", nav);
    return () => { window.removeEventListener("popstate", pop); window.removeEventListener("forge:navigate", nav); };
  }, []);
  const go = (v: View, id?: string, section: ProjectSection = "overview") => {
    const path = v === "home" ? "/" : v === "project" ? `/projects/${id}${section === "overview" ? "" : `/${section}`}` : `/${v}`;
    if (path === location.pathname) return;
    const sameProject = v === "project" && route.view === "project" && route.id === id;
    history.pushState(null, "", path);
    setRoute({ view: v, id, section });
    if (!sameProject) document.querySelector("main")?.scrollTo({ top: 0 });
  };
  return { view: route.view, id: route.id, section: route.section ?? "overview", task: route.task, go };
}

/* Home widgets: which ones are on the Home and in what order. Exploration: kept in localStorage, later in ~/.forge. */
type WidgetId = "stat-active" | "stat-doing" | "stat-due" | "stat-waiting" | "active" | "doing" | "due" | "attention" | "activity" | "planned" | "waiting" | "knowledge" | "paused";
const ALL_WIDGETS: WidgetId[] = ["stat-active", "stat-doing", "stat-due", "stat-waiting", "active", "doing", "due", "attention", "activity", "planned", "waiting", "paused", "knowledge"];
/* Knowledge stays addable but is not on the Home by default until its module exists */
const DEFAULT_WIDGETS: WidgetId[] = ALL_WIDGETS.filter((w) => w !== "knowledge");
/* Grid: 12 columns on wide screens. Each widget has a position and a size in columns × rows; drag by the grip,
   resize from the right edge, the bottom edge or the corner. */
/* Industry pattern (Grafana, Datadog): one layout that scales with the width, and below a minimum it stacks
   into one column in reading order. Only the grid is editable. */
const BREAKPOINTS = { lg: 640, sm: 0 };
const COLS = { lg: 12, sm: 1 };
const ROW_HEIGHT = 32;
const GAP = 24;

const WIDGET_DEFAULT: Record<WidgetId, Omit<LayoutItem, "i">> = {
  "stat-active": { x: 0, y: 0, w: 3, h: 3 },
  "stat-doing": { x: 3, y: 0, w: 3, h: 3 },
  "stat-due": { x: 6, y: 0, w: 3, h: 3 },
  "stat-waiting": { x: 9, y: 0, w: 3, h: 3 },
  active: { x: 0, y: 3, w: 7, h: 8 },
  doing: { x: 7, y: 3, w: 5, h: 8 },
  due: { x: 0, y: 11, w: 4, h: 6 },
  attention: { x: 4, y: 11, w: 4, h: 6 },
  activity: { x: 8, y: 11, w: 4, h: 10 },
  planned: { x: 0, y: 17, w: 4, h: 4 },
  waiting: { x: 4, y: 17, w: 4, h: 4 },
  paused: { x: 0, y: 21, w: 8, h: 3 },
  knowledge: { x: 0, y: 24, w: 4, h: 4 },
};
const WIDGET_MIN: Record<WidgetId, { minW: number; minH: number }> = {
  "stat-active": { minW: 2, minH: 2 },
  "stat-doing": { minW: 2, minH: 2 },
  "stat-due": { minW: 2, minH: 2 },
  "stat-waiting": { minW: 2, minH: 2 },
  active: { minW: 3, minH: 5 },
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
const stackLayout = (wide: Layout): Layout => {
  let y = 0;
  return [...wide].sort((a, b) => a.y - b.y || a.x - b.x).map((it) => ({ i: it.i, x: 0, y: (y += it.h) - it.h, w: 1, h: it.h }));
};

/* The layout lives in ~/.forge/config.toml [ui.home] (synced): read through /api/layout, written on every change. */
const strip = (l: ResponsiveLayouts) =>
  Object.fromEntries(Object.entries(l).map(([bp, cells]) => [bp, (cells ?? []).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }))]));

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
          const l = env.ok && env.data.layout?.lg ? { lg: (env.data.layout.lg as Layout).map((it) => (RENAMED[it.i] ? { ...it, i: RENAMED[it.i]! } : it)) } : first ? defaultLayouts() : null;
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
        .then((env) => { if (env.ok) saved.current = body; })
        .catch(() => {});
    }, 400);
  };
  const current = layouts ?? { lg: [] };
  const visible = (current.lg ?? []).map((l) => l.i as WidgetId).filter((i) => ALL_WIDGETS.includes(i));
  const map = (fn: (l: Layout) => Layout) => Object.fromEntries(Object.entries(current).map(([bp, l]) => [bp, fn(l ?? [])])) as ResponsiveLayouts;
  /* min sizes always apply, also to layouts saved before a minimum changed */
  const full: ResponsiveLayouts = { lg: current.lg ?? [], sm: stackLayout(current.lg ?? []) };
  const withMins = Object.fromEntries(
    Object.entries(full).map(([bp, l]) => [bp, (l ?? []).map((it) => ({ ...it, ...WIDGET_MIN[it.i as WidgetId], minW: Math.min(WIDGET_MIN[it.i as WidgetId]?.minW ?? 1, COLS[bp as keyof typeof COLS] ?? 12) }))]),
  ) as ResponsiveLayouts;
  return {
    ready: layouts !== null,
    layouts: withMins,
    visible,
    hidden: ALL_WIDGETS.filter((w) => !visible.includes(w)),
    /* only the grid is edited; the stacked view is never saved */
    edited: (layout: Layout) => commit({ lg: layout }),
    add: (id: WidgetId) => commit(map((l) => [...l, { i: id, ...WIDGET_DEFAULT[id], x: 0, y: 9999 }])),
    remove: (id: WidgetId) => commit(map((l) => l.filter((it) => it.i !== id))),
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

/* Panel body that scrolls inside its widget; fades at the bottom only while there is more below. */
function ScrollBody({ children }: { children: ReactNode }) {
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
    return () => { ro.disconnect(); el.removeEventListener("scroll", check); };
  }, []);
  return (
    <div ref={ref} className={cn("-mt-1.5 min-h-0 flex-1 overflow-auto px-5 pb-5", more && "widget-scroll")}>
      {/* room on top so cards that lift on hover are not clipped by the scroll box */}
      <div className="pt-1.5">{children}</div>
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
      return <Badge className="h-6 rounded-md px-2" variant="warning"><AlertTriangle />{t("sig.cooling", { days: s.days })}</Badge>;
    case "overdue":
      return <Badge className="h-6 rounded-md px-2" variant="destructive"><CalendarClock />{t("sig.overdue", { days: s.days })}</Badge>;
    case "due-soon":
      return <Badge className="h-6 rounded-md px-2" variant="info"><CalendarClock />{s.days === 0 ? t("sig.dueToday") : t("sig.dueIn", { days: s.days })}</Badge>;
    case "invalid-pulse":
      return <Badge className="h-6 rounded-md px-2" variant="destructive" title={s.reason}><AlertTriangle />{t("sig.invalid")}</Badge>;
  }
}

function Panel({ title, icon, count, action, children, className }: {
  title: string; icon?: ReactNode; count?: string | number; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <motion.section initial="hidden" animate="show" variants={rise} className={cn("bg-card flex flex-col overflow-hidden rounded-2xl border shadow-xs", className)}>
      <header className="flex shrink-0 items-center justify-between gap-3 px-5 pt-4 pb-3">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold [&>span:first-child]:shrink-0">
          {icon && <span className="text-muted-foreground [&>svg]:size-4">{icon}</span>}
          {title}
          {count !== undefined && (
            <motion.span key={String(count)} initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={spring} className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs font-medium">
              {count}
            </motion.span>
          )}
        </h2>
        {action}
      </header>
      <ScrollBody>{children}</ScrollBody>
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
          key={i}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ ...spring, delay: i * 0.04 }}
          className={cn("h-1.5 flex-1 origin-left rounded-full", i >= cap ? "bg-warning" : i < used ? (used > cap ? "bg-warning/70" : "bg-primary/70") : "bg-muted")}
        />
      ))}
    </div>
  );
}

function Stat({ icon, label, value, hint, tone, of, meter }: { icon: ReactNode; label: string; value: ReactNode; hint: string; tone?: "warning"; of?: number; meter?: ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={soft} className="bg-card flex h-full flex-col overflow-hidden rounded-2xl border p-[clamp(0.75rem,6cqmin,1.5rem)] shadow-xs">
      <div className="text-muted-foreground flex items-center justify-between gap-2 text-sm">
        <span className="truncate">{label}</span>
        <span className={cn("widget-icon bg-muted size-8 shrink-0 place-items-center rounded-lg [&>svg]:size-4", tone === "warning" && "bg-warning/15 text-warning")}>{icon}</span>
      </div>
      <div className="flex flex-1 flex-col justify-end">
        <motion.div
          key={String(value)}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={spring}
          style={{ fontSize: "clamp(1.5rem, min(34cqh, 24cqw), 6rem)" }}
          className={cn("leading-none font-semibold tracking-tight tabular-nums", tone === "warning" && "text-warning")}
        >
          {value}
          {of !== undefined && <span className="text-muted-foreground/70 ml-0.5 text-[0.42em] font-medium">/{of}</span>}
        </motion.div>
        {meter}
        <div className="widget-hint text-muted-foreground mt-2 truncate text-xs">{hint}</div>
      </div>
    </motion.div>
  );
}

function ProjectCard({ p, locale }: { p: ProjectView; locale: string }) {
  const [open, setOpen] = useState(false);
  const invalid = p.signals.find((s): s is Extract<Signal, { kind: "invalid-pulse" }> => s.kind === "invalid-pulse");
  const hasDetails = Boolean(p.summary);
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
        <div className="flex flex-wrap justify-end gap-1"><AnimatePresence initial={false}>{p.signals.map((s) => (
          <motion.span key={s.kind} {...fade} layout><SignalBadge s={s} /></motion.span>
        ))}</AnimatePresence></div>
      </div>

      {(p.headline || p.summary) && (
        <div className="border-primary/20 bg-primary/[0.04] mt-3 space-y-0.5 rounded-lg border px-3 py-2.5">
          <div className="text-primary flex items-center gap-1 text-[0.68rem] font-semibold tracking-wide uppercase [&>svg]:size-3"><Sparkles />{t("ov.summary")}</div>
          {p.headline && <div className="text-sm leading-snug font-medium">{p.headline}</div>}
          {p.summary && !open && <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs leading-relaxed">{plain(p.summary)}</p>}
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
            <Clock className="size-3.5" />{t("lastPulse", { when: ago(p.lastSession.days) })}
          </span>
        )}
        {p.deadline && (
          <span className="inline-flex items-center gap-1"><CalendarClock className="size-3.5" />{t("dueOn", { date: fmtDate(p.deadline, locale) })}</span>
        )}
        {hasDetails && (
          <button className="hover:text-foreground inline-flex items-center gap-1" onClick={() => setOpen(!open)} aria-expanded={open}>
            <motion.span animate={{ rotate: open ? 180 : 0 }} transition={spring} className="inline-flex"><ChevronDown className="size-3.5" /></motion.span>
            {open ? t("hide") : t("ov.more")}
          </button>
        )}
      </div>

      {p.status === "active" && (
        <div className="mt-3 flex gap-2 border-t pt-3">
          <Button size="sm" className="flex-1" disabled title={t("continueSoon")}><MessageSquare />{t("continue")}</Button>
          <Button size="sm" variant="outline" className="flex-1" disabled title={t("factorySoon")}><Factory />{t("factory")}</Button>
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
      <g id="forge-mark"><g transform="rotate(45 12 12) translate(12 12) scale(0.92) translate(-12 -12)">
        <rect x="10.5" y="8.5" width="3" height="14" rx="1.5" />
        <path transform="translate(24 0) scale(-1 1)" d="M4 3.5a1 1 0 0 1 1-1h3v1h8.5L20 5v3l-3.5 1.5H8v1H5a1 1 0 0 1-1-1z" />
      </g></g>
    </svg>
  );
}


type NavItem = { id: string; icon: ReactNode; label: string; badge?: string; active?: boolean; onClick?: () => void };

function useCollapsed() {
  const [collapsed, set] = useState(() => {
    try { return localStorage.getItem("forge-sidebar") === "collapsed"; } catch { return false; }
  });
  const toggle = () => {
    const next = !collapsed;
    try { localStorage.setItem("forge-sidebar", next ? "collapsed" : "open"); } catch {}
    set(next);
  };
  return { collapsed, toggle };
}

function Sidebar({ machine, live, collapsed, onToggle, view, go, profile }: { machine?: string; live: boolean; collapsed: boolean; onToggle: () => void; view: View; go: (v: View) => void; profile: Profile | null }) {
  const groups: { label: string; items: NavItem[] }[] = [
    { label: t("nav.workspace"), items: [
      { id: "home", icon: <Home />, label: t("nav.home"), active: view === "home", onClick: () => go("home") },
      { id: "projects", icon: <FolderKanban />, label: t("nav.projects"), active: view === "projects" || view === "project", onClick: () => go("projects") },
      { id: "knowledge", icon: <BookOpen />, label: t("nav.knowledge"), badge: t("nav.notInstalled") },
    ] },
    { label: t("nav.build"), items: [{ id: "factory", icon: <Zap />, label: t("nav.factory"), badge: t("nav.notInstalled") }] },
    { label: t("nav.manage"), items: [{ id: "library", icon: <Library />, label: t("nav.library"), badge: t("nav.notInstalled") }] },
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
        <motion.span initial={false} animate={{ opacity: collapsed ? 0 : 1 }} transition={{ duration: collapsed ? 0.1 : 0.2, delay: collapsed ? 0 : 0.08 }}
          aria-hidden={collapsed} className={cn("text-foreground whitespace-nowrap text-xl font-bold tracking-tight", collapsed && "pointer-events-none")}>
          <ForgeMark className="mr-[0.3em] inline-block h-[0.72em] w-auto align-baseline" />
          forge
        </motion.span>
        <motion.div initial={false} animate={{ x: collapsed ? 16 : 256 - 12 - 32 }} transition={soft} className="absolute top-4 left-0">
        <Button variant="ghost" size="icon-sm" onClick={onToggle} aria-label={collapsed ? t("sidebar.expand") : t("sidebar.collapse")} title={collapsed ? t("sidebar.expand") : t("sidebar.collapse")}>
          <motion.span key={String(collapsed)} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} transition={spring} className="inline-flex">
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </motion.span>
        </Button>
        </motion.div>
      </div>
      <nav className="flex-1 space-y-5 overflow-x-hidden overflow-y-auto px-3 pt-3 pb-2">
        {groups.map((g, gi) => (
          <div key={g.label}>
            {/* the group's name, and in the rail a short line in its place: the same box, crossfaded, so nothing below moves */}
            <div className="relative pb-2">
              <motion.div initial={false} animate={{ opacity: collapsed ? 0 : 1 }} transition={railFade(collapsed)} aria-hidden={collapsed}
                className="text-muted-foreground whitespace-nowrap px-3 text-[0.68rem] leading-4 font-semibold uppercase tracking-wider">{g.label}</motion.div>
              {gi > 0 && <motion.div initial={false} animate={{ opacity: collapsed ? 1 : 0 }} transition={railFade(!collapsed)} className="bg-border absolute top-0.5 left-3 h-px w-4" /* in the rail, halfway between the groups: (gap 20 + box 24) / 2 - 20; none above the first group */ />}
            </div>
            <ul className="space-y-0.5">
              {g.items.map((it) => (
                <li key={it.id}>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    disabled={!it.onClick}
                    onClick={it.onClick}
                    title={collapsed ? (it.badge ? `${it.label} · ${it.badge}` : it.label) : it.badge ? `${it.label} · ${it.badge}` : undefined}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors [&>svg]:size-4 [&>svg]:shrink-0",
                      it.active ? "bg-sidebar-active text-foreground font-medium" : "hover:bg-sidebar-active/60 disabled:opacity-50 disabled:hover:bg-transparent",
                    )}
                    aria-current={it.active ? "page" : undefined}
                  >
                    {it.icon}
                    <motion.span initial={false} animate={{ opacity: collapsed ? 0 : 1 }} transition={railFade(collapsed)} aria-hidden={collapsed} className="min-w-0 flex-1 truncate whitespace-nowrap">{it.label}</motion.span>
                    {it.badge && <motion.span initial={false} animate={{ opacity: collapsed ? 0 : 1 }} transition={railFade(collapsed)} aria-hidden={collapsed} className="text-muted-foreground shrink-0 whitespace-nowrap text-[0.65rem]">{it.badge}</motion.span>}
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
          title={`${t("nav.settings")} · ${profile?.name ?? ""} · ${machine ?? ""} · ${live ? t("live") : t("offline")}`}
          aria-label={t("nav.settings")}
          aria-current={view === "settings" ? "page" : undefined}
          className={cn(
            "group/user flex w-full items-center gap-3 overflow-hidden rounded-xl p-1.5 text-left transition-colors",
            view === "settings" ? "bg-sidebar-active" : "hover:bg-sidebar-active/60",
          )}
        >
          <span className="relative">
            <Avatar profile={profile} className="size-9 text-sm" />
            <span className={cn("ring-sidebar absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2", live ? "bg-success" : "bg-warning")} />
          </span>
          <motion.span initial={false} animate={{ opacity: collapsed ? 0 : 1 }} transition={railFade(collapsed)} aria-hidden={collapsed} className="flex min-w-0 flex-1 items-center gap-3">
            <span className="min-w-0 flex-1 whitespace-nowrap">
              <span className="text-foreground block truncate text-sm font-medium">{profile?.name ?? t("set.noName")}</span>
              <span className="text-muted-foreground block truncate text-xs">{machine ?? "…"} · {live ? t("live") : t("offline")}</span>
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

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  const uid = useId(); // each instance has its own sliding pill, even with the same label
  return (
    <div role="group" aria-label={label} className="bg-muted flex rounded-lg p-0.5 text-xs font-medium">
      {options.map(([v, text]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={cn("relative rounded-md px-2.5 py-1 transition-colors", v === value ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {v === value && <motion.span layoutId={`seg-${uid}`} transition={spring} className="bg-background absolute inset-0 rounded-md shadow-xs" />}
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

function NameForm({ initial, onSave, onCancel }: { initial?: string; onSave: (name: string) => Promise<void>; onCancel?: () => void }) {
  const [value, setValue] = useState(initial ?? "");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    setError(false);
    try { await onSave(value.trim()); } catch { setError(true); } finally { setBusy(false); }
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
      <Button type="submit" size="sm" disabled={busy || !value.trim()}><Check />{t("setup.save")}</Button>
      {onCancel && <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{t("setup.cancel")}</Button>}
      {error && <span className="text-destructive text-sm">{t("setup.error")}</span>}
    </form>
  );
}

/* No page header (2026-12-21: it repeated each page's own title); the date lives here, over the greeting. */
function Greeting({ name, onSave, summary, date }: { name: string | null | undefined; onSave: (n: string) => Promise<void>; summary: { active: number; attention: number; due: number } | null; date?: string }) {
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
      <div className="text-muted-foreground mb-2 flex items-center gap-2 text-sm [&>svg]:size-4">{g.icon}<span className="first-letter:uppercase">{date ?? t("greet.lead")}</span></div>
      <h1 className="group/name flex flex-wrap items-center gap-x-2 text-3xl font-semibold tracking-tight">
        <span>{t(g.key)}{name ? "," : name === null ? "!" : ""}</span>
        <AnimatePresence mode="wait" initial={false}>
          {name && !editing && (
            <motion.span key={name} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={soft} className="text-primary">
              {name}
            </motion.span>
          )}
        </AnimatePresence>
        {name && !editing && (
          <button onClick={() => setEditing(true)} title={t("setup.edit")} aria-label={t("setup.edit")} className="text-muted-foreground hover:text-foreground rounded-md p-1 opacity-0 transition-opacity group-hover/name:opacity-100 focus-visible:opacity-100">
            <Pencil className="size-4" />
          </button>
        )}
      </h1>
      {summary && (
        <p className="text-muted-foreground mt-2 text-sm">
          {calm ? t("greet.calm") : t("greet.sum", summary)}
        </p>
      )}
      <Collapse open={name === null || editing}>
        <div className="bg-card mt-4 max-w-xl rounded-2xl border p-5 shadow-xs">
          <div className="font-medium">{t("setup.title")}</div>
          <p className="text-muted-foreground mt-1 mb-3 text-sm">{t("setup.hint")}</p>
          <NameForm initial={name ?? undefined} onSave={async (n) => { await onSave(n); setEditing(false); }} onCancel={editing ? () => setEditing(false) : undefined} />
        </div>
      </Collapse>
    </motion.div>
  );
}

/* The frame around each widget's content: grip to drag (".widget-drag"), X to remove. The grid positions it. */
function WidgetChrome({ editing, onRemove, children }: { editing: boolean; onRemove: () => void; children: ReactNode }) {
  return (
    <>
      <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={soft} className="widget-body h-full [&>*]:h-full">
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
        <button title={t("w.drag")} aria-label={t("w.drag")} className="widget-drag text-muted-foreground hover:text-foreground hover:bg-muted cursor-grab rounded-md p-1 touch-none active:cursor-grabbing">
          <GripVertical className="size-4" />
        </button>
        <button onClick={onRemove} title={t("w.remove")} aria-label={t("w.remove")} className="text-muted-foreground hover:text-destructive hover:bg-muted rounded-md p-1">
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
  "stat-doing": { label: "stat.doing", icon: <Activity /> },
  "stat-due": { label: "stat.due", icon: <CalendarClock /> },
  "stat-waiting": { label: "stat.waiting", icon: <Hourglass /> },
  active: { label: "sec.active", icon: <FolderKanban /> },
  doing: { label: "sec.doing", icon: <Activity /> },
  due: { label: "sec.due", icon: <CalendarClock /> },
  attention: { label: "sec.attention", icon: <AlertTriangle /> },
  activity: { label: "sec.activity", icon: <Clock /> },
  planned: { label: "sec.planned", icon: <Lightbulb /> },
  waiting: { label: "sec.waiting", icon: <Hourglass /> },
  knowledge: { label: "sec.knowledge", icon: <BookOpen /> },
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
      onClick={() => (armed ? (onReset(), setArmed(false)) : setArmed(true))}
    >
      <RotateCcw />
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={armed ? "c" : "r"} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.12 }}>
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
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>
        <motion.span animate={{ rotate: open ? 45 : 0 }} transition={spring} className="inline-flex"><Plus /></motion.span>
        {t("w.add")}
        {hidden.length > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 text-[0.65rem] leading-4">{hidden.length}</span>}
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
                <button key={id} onClick={() => { onAdd(id); setOpen(false); }} className="hover:bg-muted flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm [&>svg]:size-4">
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
function HomeGrid({ widgets, render, editing, onBreakpoint }: { widgets: ReturnType<typeof useGrid>; render: (id: WidgetId) => ReactNode; editing: boolean; onBreakpoint: (bp: Bp) => void }) {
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
          margin={[GAP, GAP]}
          containerPadding={[4, 12]}
          dragConfig={{ enabled: editing, handle: ".widget-drag", threshold: 3 }}
          resizeConfig={{ enabled: editing, handles: ["sw", "w", "e", "se", "s"] }}
          onDragStop={save}
          onResizeStop={save}
        >
          {widgets.visible.map((id) => (
            <div key={id} className="group/w widget-cell relative">
              <WidgetChrome editing={editing} onRemove={() => widgets.remove(id)}>{render(id)}</WidgetChrome>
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
  useEffect(() => { if (bp !== "lg") setEditing(false); }, [bp]);
  const { data, error, live } = useHarbor();
  const { dark, toggle } = useTheme();
  const { lang, change, locale } = useLang();
  const [showPaused, setShowPaused] = useState(false);
  const sidebar = useCollapsed();
  const profile = useProfile();
  const widgets = useGrid();
  const { view, id: projectId, section: projectSection, task: taskId, go } = useView();
  /* tab title follows the language; the count of things needing attention shows first, like an inbox */
  useEffect(() => {
    if (view === "project") return; // the project page names the tab after the project
    const n = data ? data.projects.filter((p) => p.signals.some((x) => x.kind !== "due-soon")).length : 0;
    document.title = `${n ? `(${n}) ` : ""}${t(VIEW_TITLE[view])} · Forge`;
  }, [lang, data, view]);
  useEffect(() => { if (view !== "home") setEditing(false); }, [view]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("[aria-expanded=true]") && setEditing(false);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [editing]);

  const ps = data?.projects ?? [];
  const active = ps.filter((p) => p.status === "active");
  const waiting = ps.filter((p) => p.status === "waiting");
  const paused = ps.filter((p) => p.status === "paused");
  const due = ps.filter((p) => p.deadline && p.signals.some((s) => s.kind === "due-soon" || s.kind === "overdue"));
  const attention = ps.filter((p) => p.signals.some((s) => s.kind !== "due-soon")).length;
  const horizon = data?.limits.deadlineHorizonDays ?? 14;
  const home = useHomeData(data);
  const stats = homeStats(home);

  function renderWidget(id: WidgetId): ReactNode {
    if (!data) return null;
    switch (id) {
      case "stat-active":
        return <Stat icon={<FolderKanban />} label={t("stat.active")} value={data.summary.active}
          of={data.limits.wipEnabled ? data.limits.wipLimit : undefined}
          meter={data.limits.wipEnabled ? <CapacityMeter used={data.summary.active} cap={data.limits.wipLimit} /> : undefined}
          hint={data.summary.overWip ? t("stat.overFocus", { n: data.summary.active - data.limits.wipLimit }) : t("stat.activeHint")}
          tone={data.summary.overWip ? "warning" : undefined} />;
      case "stat-doing":
        return <Stat icon={<Activity />} label={t("stat.doing")} value={stats?.doing ?? "–"} hint={stats && stats.doing ? (stats.doingProjects === 1 ? t("stat.doingOne") : t("stat.doingHint", { n: stats.doingProjects })) : t("stat.doingNone")} />;
      case "stat-due":
        return <Stat icon={<CalendarClock />} label={t("stat.due")} value={stats?.dates ?? "–"} hint={stats && stats.late ? (stats.late === 1 ? t("stat.lateOne") : t("stat.late", { n: stats.late })) : t("stat.dueHint", { days: horizon })} tone={stats && stats.late ? "warning" : undefined} />;
      case "stat-waiting":
        return <Stat icon={<Hourglass />} label={t("stat.waiting")} value={waiting.length} hint={t("stat.waitingHint")} />;
      case "active":
        return <Panel title={t("sec.continue")} icon={<FolderKanban />} count={data.limits.wipEnabled ? `${active.length}/${data.limits.wipLimit}` : active.length}><ContinueWidget home={home} locale={locale} /></Panel>;
      case "doing":
        return <Panel title={t("sec.doing")} icon={<Activity />} count={stats?.doing}><DoingWidget home={home} locale={locale} /></Panel>;
      case "due":
        return <Panel title={t("sec.due")} icon={<CalendarClock />} count={stats?.dates}><DeadlinesWidget home={home} locale={locale} /></Panel>;
      case "attention":
        return <Panel title={t("sec.attention")} icon={<AlertTriangle />} count={home.d?.needs.length}><AttentionWidget home={home} /></Panel>;
      case "activity":
        return <Panel title={t("sec.activity")} icon={<Clock />}><ActivityWidget home={home} locale={locale} /></Panel>;
      case "planned":
        return <Panel title={t("sec.planned")} icon={<Lightbulb />} count={home.d?.live.filter((p) => p.status === "planned").length}><PlannedWidget home={home} /></Panel>;
      case "waiting":
        return (
          <Panel title={t("sec.waiting")} icon={<Hourglass />} count={waiting.length}>
            {waiting.length === 0 ? <p className="text-muted-foreground text-sm">{t("none.waiting")}</p> : (
              <ul className="space-y-3">
                {waiting.map((p) => (
                  <li key={p.id}>
                    <div className="text-sm font-medium">{p.name}</div>
                    <div className="text-muted-foreground text-xs">{p.waitingOn}{p.lastSession ? ` · ${ago(p.lastSession.days)}` : ""}</div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        );
      case "knowledge":
        return (
          <Panel title={t("sec.knowledge")} icon={<BookOpen />}>
            <p className="text-muted-foreground text-sm">{t("knowledge.empty")}</p>
          </Panel>
        );
      case "paused":
        return (
          <Panel
            title={t("sec.paused")}
            icon={<PauseCircle />}
            count={paused.length}
            action={paused.length > 0 && <Button variant="ghost" size="sm" onClick={() => setShowPaused(!showPaused)}>{showPaused ? t("hide") : t("show")}</Button>}
          >
            {paused.length === 0 ? <p className="text-muted-foreground text-sm">—</p> : (
              <AnimatePresence mode="wait" initial={false}>
                {showPaused ? (
                  <motion.div key="cards" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                    <div className="grid gap-4 p-1 @2xl:grid-cols-2 @5xl:grid-cols-3 @7xl:grid-cols-4">{paused.map((p) => <ProjectCard key={p.id} p={p} locale={locale} />)}</div>
                  </motion.div>
                ) : (
                  <motion.div key="chips" {...fade} className="flex flex-wrap gap-2">{paused.map((p) => <Badge key={p.id} variant="secondary">{p.name}</Badge>)}</motion.div>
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
      <Sidebar machine={data?.machine.name} live={live} collapsed={sidebar.collapsed} onToggle={sidebar.toggle} view={view} go={go} profile={profile.profile} />

      <div className="flex min-w-0 flex-1 flex-col">
        <main className="flex-1 overflow-y-auto">
          <AnimatePresence mode="wait" initial={false}>
          {view === "project" && projectId ? (
            <motion.div key={`project-${projectId}`} className="p-6 lg:p-8" {...swapMotion}>
              <ProjectPage id={projectId} section={projectSection} taskId={taskId} onSection={(s) => go("project", projectId, s)} tick={data} locale={locale} onBack={() => go("projects")} />
            </motion.div>
          ) : view === "projects" ? (
            <motion.div key="projects" className="p-6 lg:p-8" {...swapMotion}>
              <ProjectsPage tick={data} locale={locale} onOpen={(pid) => go("project", pid)} />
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
                      <Segmented label={t("lang")} value={lang} options={[["en", "English"], ["pt", "Português"]]} onChange={change} />
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-sm font-medium">{t("set.theme")}</div>
                      <Segmented label={t("theme")} value={dark ? "dark" : "light"} options={[["light", t("set.light")], ["dark", t("set.dark")]]} onChange={(v) => (v === "dark") !== dark && toggle()} />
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
                date={data ? new Date(data.now).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" }) : undefined}
              />
              <div className="flex items-center gap-2">
                <AnimatePresence mode="popLayout" initial={false}>
                  {editing && (
                    <motion.div key="add" className="flex items-center gap-2" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 12 }} transition={spring}>
                      <ResetLayoutButton onReset={widgets.reset} />
                      <AddWidgetMenu hidden={widgets.hidden} onAdd={widgets.add} />
                    </motion.div>
                  )}
                </AnimatePresence>
                <motion.div layout transition={spring}>
                  {editing ? (
                    <Button size="sm" onClick={() => setEditing(false)}><Check />{t("w.done")}</Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={bp !== "lg"} title={bp !== "lg" ? t("w.widen") : undefined} onClick={() => setEditing(true)}><Pencil />{t("w.edit")}</Button>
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

            {error && <div className="border-destructive text-destructive rounded-xl border px-4 py-3 text-sm">{error}</div>}

            {data && (
              <motion.div variants={stagger} initial="hidden" animate="show" className="space-y-6">
                {widgets.ready && <HomeGrid widgets={widgets} render={renderWidget} editing={editing} onBreakpoint={setBp} />}

                {widgets.ready && widgets.visible.length === 0 && (
                  <motion.div {...fade} className="text-muted-foreground rounded-2xl border border-dashed py-16 text-center text-sm">{t("w.empty")}</motion.div>
                )}

              </motion.div>
            )}
          </motion.div>
          )}
          </AnimatePresence>
        </main>
      </div>
    </div>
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
          success: "[&_[data-icon]]:!text-success",
          error: "[&_[data-icon]]:!text-destructive",
        },
      }}
    />
    </MotionConfig>
  );
}
