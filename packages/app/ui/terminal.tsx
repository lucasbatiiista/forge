"use client";
/* The agent's own terminal inside the page (D215): a panel under whatever page is open, since these programs need the
   width of a screen. It goes on while the user walks around Forge; the server keeps it until it ends. */
import { isAway, ownSession } from "@/lib/machine";
import { viaName } from "./made-by";
import "@xterm/xterm/css/xterm.css";
import type { FitAddon } from "@xterm/addon-fit";
import type { ITheme, Terminal } from "@xterm/xterm";
import { ExternalLink, Minus, PanelBottomOpen, SquareTerminal, X } from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call, EngineError, type Going, open } from "@/lib/engine";
import { cn } from "@/lib/utils";
import { t } from "@/model/i18n";
import { type IntentView, type TerminalEvent, which } from "@/model/intents";
import { navTo } from "./crumbs";
import { intentPath, type Opened, openOn } from "./intents";

/* ---------- which one is shown ---------- */

type Shown = { project: string; ref: string; code: string; title: string; agent: string; id: string };
type State = { shown: Shown | null; small: boolean };
const KEPT = "forge-terminal";
const NOTHING: State = { shown: null, small: false };
let state: State | null = null;
const readers = new Set<() => void>();

function current(): State {
  if (!state)
    try {
      state = { ...NOTHING, ...(JSON.parse(ownSession.getItem(KEPT) ?? "{}") as Partial<State>) };
    } catch {
      state = NOTHING;
    }
  return state;
}
function change(next: Partial<State>) {
  state = { ...current(), ...next };
  try {
    ownSession.setItem(KEPT, JSON.stringify(state));
  } catch {
    /* a private window: it is only not remembered after a reload */
  }
  for (const f of readers) f();
}
const useTerminalState = () =>
  useSyncExternalStore(
    (f) => {
      readers.add(f);
      return () => readers.delete(f);
    },
    current,
    () => NOTHING,
  );

/* whether that one is in view now */
export function useTerminalInView(id: string | null): boolean {
  const { shown, small } = useTerminalState();
  return !!id && shown?.id === id && !small;
}

/* Opens the agent in the panel, or shows it when it is already there. Where the system has no terminal for a page, a
   window of its own opens, and the answer says how that went. */
export async function openTerminal(intent: IntentView, agent: string): Promise<Opened | null> {
  try {
    const { id } = await call("terminal.open", { ...which(intent), agent });
    const { project, ref, id: code, title } = intent;
    change({ shown: { project, ref, code, title, agent, id }, small: false });
    return null;
  } catch (e) {
    if ((e as { code?: string }).code === "unsupported") return openOn(intent, agent);
    throw e;
  }
}

/* the triage may give the intent another title while it is shown */
export function titleInTerminal(i: IntentView) {
  const { shown } = current();
  if (shown?.project === i.project && shown.ref === i.ref && shown.title !== i.title)
    change({ shown: { ...shown, title: i.title } });
}

/* ---------- drawing ---------- */

/* the tokens may be in any notation; the terminal wants rgb */
function color(name: string, alpha = 1): string {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  c.fillRect(0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
const theme = (): ITheme => ({
  background: color("--card"),
  foreground: color("--foreground"),
  cursor: color("--foreground"),
  cursorAccent: color("--card"),
  selectionBackground: color("--primary", 0.3),
  red: color("--destructive"),
  green: color("--success"),
  yellow: color("--warning"),
  blue: color("--info"),
});

/* "away": the connection fell, and the agent goes on */
type Ending = { code: number | null } | "lost" | "taken" | "away";

function Screen({ shown, small, onEnd }: { shown: Shown; small: boolean; onEnd: (e: Ending | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const tools = useRef<{ term: Terminal; fit: () => void } | null>(null);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  const terminal = shown.id;

  useEffect(() => {
    let gone = false;
    let clean = () => {};
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (gone || !box.current) return;
      const el = box.current;
      const term = new Terminal({
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim(),
        fontSize: 13,
        lineHeight: 1.2,
        scrollback: 5000,
        minimumContrastRatio: 4.5, // the agent may have picked its colors for the other theme
        theme: theme(),
        linkHandler: {
          activate: (_, uri) => {
            if (/^https?:/.test(uri)) window.open(uri, "_blank", "noopener,noreferrer");
          },
        },
      });
      const addon: FitAddon = new FitAddon();
      term.loadAddon(addon);
      term.open(el);
      /* its keys are the agent's: a page under it must not take Esc or a shortcut */
      el.addEventListener("keydown", (e) => e.stopPropagation());
      if (term.textarea) term.textarea.setAttribute("aria-label", t("tm.screen", { agent: viaName(shown.agent) }));

      /* one request at a time, so that letters arrive in the order they were typed */
      let typed = "";
      let sending = false;
      const send = async () => {
        if (sending) return;
        sending = true;
        while (typed && !gone) {
          const data = typed;
          typed = "";
          await call("terminal.type", { terminal, data }).catch(() => {});
        }
        sending = false;
      };
      /* what it wrote before may hold questions to the terminal, already answered: the answers are not typed again */
      let replaying = true;
      const type = (data: string) => {
        if (replaying) return;
        typed += data;
        void send();
      };
      term.onData(type);
      term.attachCustomKeyEventHandler((e) => {
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        /* the browser's own paste, and copying when something is selected */
        if (mod && !e.altKey && key === "v") return false;
        if (mod && !e.altKey && key === "c" && term.hasSelection()) {
          if (e.type === "keydown") {
            void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
            term.clearSelection();
            e.preventDefault();
          }
          return false;
        }
        /* a new line in the message, as agents take it from a terminal */
        if (e.key === "Enter" && e.shiftKey) {
          if (e.type === "keydown") type("\x1b\r");
          e.preventDefault();
          return false;
        }
        return true;
      });

      const size = (cols: number, rows: number) => call("terminal.size", { terminal, cols, rows }).catch(() => {});
      let resizing: ReturnType<typeof setTimeout> | undefined;
      term.onResize(({ cols, rows }) => {
        clearTimeout(resizing);
        resizing = setTimeout(() => void size(cols, rows), 60);
      });
      const fit = () => {
        if (el.clientHeight > 20 && el.clientWidth > 40) addon.fit();
      };
      fit();
      const watch = new ResizeObserver(fit);
      watch.observe(el);
      const look = new MutationObserver(() => {
        term.options.theme = theme();
      });
      look.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

      let shownAny = false;
      let ending = false;
      let going: Going<unknown>;
      let again: ReturnType<typeof setTimeout> | undefined;
      const over = (e: Ending) => {
        ending = true;
        going.close();
        ended.current(e);
      };
      /* what was written before this page came, whole, before anything new */
      const start = (before: Uint8Array) => {
        term.reset();
        term.write(before, async () => {
          replaying = false;
          if (gone) return;
          /* what was kept may start in the middle of a drawing: another size and back makes the agent draw again */
          if (before.length) await size(term.cols, term.rows - 1);
          await size(term.cols, term.rows);
        });
      };
      let waiting = 0;
      const on = {
        event: (e: TerminalEvent) => {
          if (e.type === "all") {
            ended.current(null); // connected, or connected again
            shownAny = true;
            replaying = !e.first;
            waiting = e.size;
            if (!waiting) start(new Uint8Array());
          } else if (e.type === "taken") over("taken");
          else {
            if (e.stopped) change(NOTHING);
            over({ code: e.code });
          }
        },
        bytes: (b: Uint8Array) => {
          if (!waiting) return term.write(b);
          waiting = 0;
          start(b);
        },
      };
      const lost = (e?: unknown) => {
        if (gone || ending) return;
        /* the engine did not say it: it was not reached, or left for a newer one */
        if (e instanceof EngineError && e.code !== "not-found") {
          replaying = true;
          waiting = 0;
          ended.current("away");
          again = setTimeout(connect, 1500);
          return;
        }
        /* a page that was reloaded after it ended has nothing of it to show */
        if (!shownAny) change(NOTHING);
        over("lost");
      };
      const connect = () => {
        going = open("terminal.watch", { terminal }, on);
        going.done.then(() => lost(), lost);
      };
      connect();
      tools.current = { term, fit };
      term.focus();
      clean = () => {
        going.close();
        clearTimeout(again);
        clearTimeout(resizing);
        watch.disconnect();
        look.disconnect();
        term.dispose();
        tools.current = null;
      };
    })();
    return () => {
      gone = true;
      clean();
    };
  }, [terminal, shown.agent]);
  useEffect(() => {
    if (!small) tools.current?.term.focus();
  }, [small]);
  return <div ref={box} className="h-full overflow-hidden" />;
}

/* ---------- the panel ---------- */

const HEIGHT = "forge-terminal-height";
const least = 180;
const most = () => Math.max(least, window.innerHeight - 160);
const fits = (h: number) => Math.min(most(), Math.max(least, Math.round(h)));

export function TerminalDock() {
  const { shown, small } = useTerminalState();
  const [height, setHeight] = useState<number | null>(null);
  const [ending, setEnding] = useState<{ of: string; how: Ending } | null>(null);
  const [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false);
  /* the first click on what ends it, which has no way back */
  const [armed, setArmed] = useState<{ of: string; to: "end" | "window" } | null>(null);
  useEffect(() => {
    const kept = Number(localStorage.getItem(HEIGHT));
    setHeight(fits(kept || window.innerHeight * 0.45));
    const again = () => setHeight((h) => h && fits(h));
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, []);
  const id = shown?.id;
  const onEnd = useCallback((how: Ending | null) => id && setEnding(how && { of: id, how }), [id]);
  if (!shown || !height) return null;
  const how = ending?.of === shown.id ? ending.how : null;
  const over = how !== null && how !== "taken" && how !== "away";
  const sure = !how && armed?.of === shown.id ? armed.to : null;
  const agent = viaName(shown.agent);
  const keep = (h: number) => {
    setHeight(fits(h));
    localStorage.setItem(HEIGHT, String(fits(h)));
  };
  const drag = (e: PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const bar = e.currentTarget;
    bar.setPointerCapture(e.pointerId);
    const from = e.clientY + height;
    const move = (m: globalThis.PointerEvent) => setHeight(fits(from - m.clientY));
    const up = (m: globalThis.PointerEvent) => {
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
      bar.removeEventListener("pointercancel", up);
      keep(from - m.clientY);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
    bar.addEventListener("pointercancel", up);
  };
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const end = () => act(() => call("terminal.stop", { terminal: shown.id }));
  const reopen = () =>
    act(async () => {
      const { id } = await call("terminal.open", { ...which(shown), agent: shown.agent });
      change({ shown: { ...shown, id }, small: false });
    });
  const ownWindow = () =>
    act(async () => {
      const r = await openOn(shown, shown.agent);
      change(NOTHING);
      if (r.opened) toast.success(t("ag.opened", { agent }));
      else toast.warning(t("in.notOpened"), { description: r.command, duration: 20_000 });
    });
  const says =
    how === "taken"
      ? t("tm.taken")
      : how === "lost"
        ? t("tm.lost")
        : how === "away"
          ? t("tm.away", { agent })
          : how
            ? how.code
              ? t("tm.failed", { code: how.code })
              : t("tm.ended")
            : null;
  return (
    <section
      aria-label={t("tm.title", { agent })}
      className="bg-card relative flex shrink-0 flex-col border-t"
      style={{ height: small ? undefined : height }}
    >
      {!small && (
        // biome-ignore lint/a11y/useSemanticElements: a separator that moves; <hr> takes no focus
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("tm.height")}
          aria-valuenow={height}
          aria-valuemin={least}
          aria-valuemax={most()}
          tabIndex={0}
          onPointerDown={drag}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") keep(height + 32);
            else if (e.key === "ArrowDown") keep(height - 32);
            else return;
            e.preventDefault();
          }}
          className="hover:bg-primary/40 focus-visible:bg-primary/60 absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize touch-none outline-none"
        />
      )}
      <header className="flex h-11 shrink-0 items-center gap-2 pr-3 pl-5 text-sm">
        <SquareTerminal className="text-muted-foreground size-4 shrink-0" />
        <span className="shrink-0 font-semibold">{agent}</span>
        <button
          type="button"
          onClick={() => navTo(intentPath(shown.project, shown.ref))}
          title={shown.title}
          className="text-muted-foreground hover:text-foreground min-w-0 truncate"
        >
          <span className="mr-1.5 font-mono text-xs tabular-nums">{shown.code}</span>
          {shown.title}
        </button>
        <span className="flex-1" />
        {says && (
          <span aria-live="polite" className="text-muted-foreground hidden shrink-0 sm:inline">
            {says}
          </span>
        )}
        {how === "taken" && (
          <Button size="sm" variant="outline" onClick={() => (setEnding(null), setAgain(again + 1))}>
            {t("tm.bring")}
          </Button>
        )}
        {over && (
          <Button size="sm" variant="outline" disabled={busy} onClick={reopen}>
            {t("tm.again")}
          </Button>
        )}
        {sure && (
          <Button
            size="sm"
            variant="destructive"
            autoFocus
            disabled={busy}
            onClick={sure === "end" ? end : ownWindow}
            onBlur={() => setArmed(null)}
          >
            {t(sure === "end" ? "tm.endSure" : "tm.windowSure", { agent })}
          </Button>
        )}
        {!how && !small && !sure && !isAway && (
          <Tool label={t("tm.window")} onClick={() => setArmed({ of: shown.id, to: "window" })}>
            <ExternalLink />
          </Tool>
        )}
        <Tool label={t(small ? "tm.show" : "tm.hide")} onClick={() => change({ small: !small })}>
          {small ? <PanelBottomOpen /> : <Minus />}
        </Tool>
        {over ? (
          <Tool label={t("tm.close")} onClick={() => change(NOTHING)}>
            <X />
          </Tool>
        ) : (
          !sure && (
            <Tool label={t("tm.end")} onClick={() => setArmed({ of: shown.id, to: "end" })}>
              <X />
            </Tool>
          )
        )}
      </header>
      <div className={cn("min-h-0 flex-1 pr-1 pb-2 pl-5", small && "hidden", how && "opacity-60")}>
        <Screen key={`${shown.id}-${again}`} shown={shown} small={small} onEnd={onEnd} />
      </div>
    </section>
  );
}

function Tool({ label, children, ...props }: { label: string } & React.ComponentProps<typeof Button>) {
  return (
    <Button size="icon-sm" variant="ghost" aria-label={label} title={label} {...props}>
      {children}
    </Button>
  );
}
