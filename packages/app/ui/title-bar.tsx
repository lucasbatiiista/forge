/* The window's own bar: the app, the way back, where one is, and the window's buttons. The system does what only it can
   (src-tauri/src/frame.rs). A page inside another puts its path here with BarPath. */
import { ArrowLeft, ArrowRight, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { motion } from "motion/react";
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { t } from "@/model/i18n";
import { Button } from "./components/ui/button";
import { ForgeMark } from "./forge-mark";
import { maximizeAt, shell, windowAct } from "./lib/engine";

const PATH = "bar-path";

/** The path of a page, in the bar. */
export function BarPath({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById(PATH)), []);
  return (
    slot &&
    createPortal(
      <nav aria-label={t("bar.path")} className="flex min-w-0 items-center gap-2">
        {children}
      </nav>,
      slot,
    )
  );
}

function useWindow() {
  const [state, set] = useState({ maximized: false, fullscreen: false });
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    let live = true;
    const look = () => void windowAct("look").then((s) => live && s && set(s));
    const on = () => setFocused(true);
    /* the focus may only have gone into a frame of the page, as a PDF's */
    const off = () => setTimeout(() => live && setFocused(document.hasFocus()));
    look();
    window.addEventListener("resize", look);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => {
      live = false;
      window.removeEventListener("resize", look);
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  return { ...state, focused };
}

type Entries = EventTarget & { canGoBack: boolean; canGoForward: boolean };
/** Where one can go in what was already seen; both ways when the web view does not say. */
function useWays() {
  const entries = (window as { navigation?: Entries }).navigation;
  const read = () => ({ back: entries?.canGoBack ?? true, forward: entries?.canGoForward ?? true });
  const [ways, set] = useState(read);
  useEffect(() => {
    /* later: the address may change while React is drawing */
    const look = () => queueMicrotask(() => set(read()));
    entries?.addEventListener("currententrychange", look);
    return () => entries?.removeEventListener("currententrychange", look);
  }, [entries]);
  return ways;
}

/* what is not a button of the bar moves the window; twice, it maximizes, as in any window */
function grab(e: MouseEvent) {
  if (e.button !== 0 || (e.target as Element).closest("button, a")) return;
  e.preventDefault();
  void windowAct(e.detail === 2 ? "maximize" : "drag");
}

/** The app's mark and name, at the top of the sidebar. The mark sits on the center of the rail, as every icon under it. */
export function Brand({ collapsed, onHome }: { collapsed: boolean; onHome: () => void }) {
  const { fullscreen, focused } = useWindow();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: moving the window is the mouse's; the system has its own keys for it
    <div onMouseDown={grab} className={cn("shrink-0 select-none", shell.system === "macos" && !fullscreen && "pt-7")}>
      {/* on macOS the system's own buttons are above it */}
      <div className="flex h-[var(--bar)] items-center pl-5">
        {/* a real link: Ctrl and a click opens a window */}
        <a
          href="/"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onHome();
          }}
          aria-label={t("nav.home")}
          title={t("nav.home")}
          className={cn(
            "focus-visible:ring-ring/40 flex shrink-0 items-center gap-2 rounded-md outline-none transition-opacity focus-visible:ring-3",
            !focused && "opacity-60",
          )}
        >
          <span
            className={cn(
              "text-primary-foreground grid size-6 shrink-0 place-items-center rounded-md",
              shell.dev ? "bg-mark-dev" : "bg-mark",
            )}
          >
            <ForgeMark className="h-3.5 w-auto" />
          </span>
          <motion.span
            initial={false}
            animate={{ opacity: collapsed ? 0 : 1 }}
            transition={{ duration: collapsed ? 0.1 : 0.2 }}
            className="text-foreground font-bold tracking-tight whitespace-nowrap"
          >
            {/* the wordmark is lower case; Forge Dev says its name */}
            {shell.dev ? shell.name : "forge"}
          </motion.span>
        </a>
      </div>
    </div>
  );
}

/** Over the content, with no line of its own until the page scrolls under it. */
export function TitleBar({ collapsed, onToggle }: { collapsed?: boolean; onToggle?: () => void }) {
  const { maximized, fullscreen, focused } = useWindow();
  const ways = useWays();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const main = document.querySelector("main");
    const look = () => setScrolled(!!main && main.scrollTop > 0);
    main?.addEventListener("scroll", look, { passive: true });
    return () => main?.removeEventListener("scroll", look);
  }, []);
  const mac = shell.system === "macos";
  const toggle = collapsed ? t("sidebar.expand") : t("sidebar.collapse");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: moving the window is the mouse's; the system has its own keys for it
    <header
      onMouseDown={grab}
      className={cn(
        "flex h-[var(--bar)] shrink-0 items-center gap-4 border-b text-sm transition-colors select-none",
        !scrolled && "border-transparent",
      )}
    >
      {/* the first icon is on the left edge of the page's content */}
      <div
        className={cn(
          "text-muted-foreground flex min-w-0 flex-1 items-center pl-4 transition-opacity lg:pl-6",
          mac && !fullscreen && (collapsed ? "pl-8 lg:pl-10 max-md:pl-20" : "max-md:pl-20"),
          !focused && "opacity-60",
        )}
      >
        {onToggle && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggle}
            aria-label={toggle}
            aria-expanded={!collapsed}
            title={toggle}
            className="hidden md:inline-flex"
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!ways.back}
          onClick={() => history.back()}
          aria-label={t("bar.back")}
          title={t("bar.back")}
        >
          <ArrowLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!ways.forward}
          onClick={() => history.forward()}
          aria-label={t("bar.forward")}
          title={t("bar.forward")}
        >
          <ArrowRight />
        </Button>
        <div id={PATH} className="ml-3 flex min-w-0 items-center" />
      </div>
      {!mac && shell.system && <WindowButtons maximized={maximized} focused={focused} />}
    </header>
  );
}

const glyph = {
  width: 10,
  height: 10,
  viewBox: "0 0 10 10",
  fill: "none",
  stroke: "currentColor",
};

function WindowButtons({ maximized, focused }: { maximized: boolean; focused: boolean }) {
  const place = useRef<HTMLButtonElement>(null);
  /* the system has the pointer over this one, and says so */
  const [over, setOver] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setOver(!!(e as CustomEvent<boolean>).detail);
    const tell = () => {
      const r = place.current?.getBoundingClientRect();
      /* with the zoom of the page and of the screen */
      const px = (n: number) => Math.round(n * devicePixelRatio);
      if (r) maximizeAt(px(r.left), px(r.top), px(r.width), px(r.height));
    };
    tell();
    window.addEventListener("resize", tell);
    window.addEventListener("forge:over-maximize", on);
    return () => {
      window.removeEventListener("resize", tell);
      window.removeEventListener("forge:over-maximize", on);
    };
  }, [maximized]);
  const look = cn(
    "grid h-full w-[2.875rem] place-items-center transition-colors hover:bg-foreground/10 hover:text-foreground outline-none focus-visible:bg-foreground/10",
    !focused && "text-muted-foreground/60",
  );
  const middle = maximized ? t("bar.restore") : t("bar.maximize");
  return (
    <div className="flex h-full shrink-0">
      <button type="button" className={look} onClick={() => windowAct("minimize")} aria-label={t("bar.minimize")}>
        <svg {...glyph} aria-hidden="true">
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button
        ref={place}
        type="button"
        className={cn(look, over && "bg-foreground/10 text-foreground")}
        onClick={() => windowAct("maximize")}
        aria-label={middle}
      >
        <svg {...glyph} aria-hidden="true">
          {maximized ? <path d="M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2" /> : <path d="M.5.5h9v9h-9z" />}
        </svg>
      </button>
      <button
        type="button"
        className={cn(look, "hover:bg-close hover:text-close-foreground focus-visible:bg-close")}
        onClick={() => windowAct("close")}
        aria-label={t("bar.close")}
      >
        <svg {...glyph} aria-hidden="true">
          <path d="M0 0l10 10M10 0L0 10" />
        </svg>
      </button>
    </div>
  );
}
