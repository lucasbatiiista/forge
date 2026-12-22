"use client";
/* The agent working inside the page (D211): its conversation beside the intent, what it does right now, and stopping it. */
import { t } from "@forge/shared";
import {
  Bot,
  FileText,
  Loader2,
  Search,
  SendHorizontal,
  Square,
  SquareTerminal,
  TriangleAlert,
  Zap,
} from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { IntentView, LiveItem, LiveView } from "../src/flow/types.ts";
import { Card, openOn, TERMINAL, useAgents, viaName } from "./intents";
import { RichEditor } from "./rich-editor";
import { api } from "./tasks";

type Change = { type: "item"; item: LiveItem } | { type: "partial"; text: string } | { type: "view"; view: LiveView };
export type Live = {
  view: LiveView;
  items: LiveItem[];
  partial: string;
  running: boolean;
  start: (body?: { agent?: string; message?: string }) => Promise<boolean>;
  stop: () => Promise<void>;
};

const LiveContext = createContext<Live | null>(null);
/* null outside an intent's page, and until the conversation arrives */
export const useLiveAgent = () => useContext(LiveContext);

export function LiveAgent({ intent, children }: { intent: IntentView; children: ReactNode }) {
  const [state, setState] = useState<{ view: LiveView; items: LiveItem[]; partial: string } | null>(null);
  const base = `/api/projects/${intent.project}/intents/${intent.ref}/agent`;
  useEffect(() => {
    /* a hidden tab lets go of its connection: a browser allows only a few to the same address */
    let source: EventSource | null = null;
    const connect = () => {
      if (document.hidden) {
        source?.close();
        source = null;
      } else if (!source) {
        source = new EventSource(`${base}/events`);
        source.addEventListener("all", (e) => setState(JSON.parse(e.data)));
        source.addEventListener("change", (e) => {
          const c = JSON.parse(e.data) as Change;
          setState((s) =>
            !s
              ? s
              : c.type === "item"
                ? { ...s, items: [...s.items, c.item] }
                : c.type === "partial"
                  ? { ...s, partial: c.text }
                  : { ...s, view: c.view, partial: c.view.state === "running" ? s.partial : "" },
          );
        });
      }
    };
    connect();
    document.addEventListener("visibilitychange", connect);
    return () => {
      document.removeEventListener("visibilitychange", connect);
      source?.close();
    };
  }, [base]);
  /* a terminal that takes the intent over changes the intent, not the conversation: look again */
  useEffect(() => {
    void api(base).then(
      (view) => setState((s) => s && { ...s, view: view as LiveView }),
      () => {},
    );
  }, [base, intent.last.at, intent.stage.state]);
  const start = useCallback(
    async (body: { agent?: string; message?: string } = {}) => {
      const send = (force: boolean) => api(base, "POST", { ...body, ...(force ? { force } : {}) });
      try {
        await send(false);
      } catch (e) {
        const { code, message } = e as { code?: string; message: string };
        if (code !== "exists") {
          toast.error(message);
          return false;
        }
        toast.warning(t("ag.elsewhere"), {
          duration: 12_000,
          action: { label: t("ag.startAnyway"), onClick: () => send(true).catch((x) => toast.error(x.message)) },
        });
        return false;
      }
      return true;
    },
    [base],
  );
  const stop = useCallback(async () => {
    await api(`${base}/stop`, "POST").catch((e) => toast.error((e as Error).message));
  }, [base]);
  const live = useMemo(
    () =>
      state && { ...state, running: state.view.state === "running" || state.view.state === "stopping", start, stop },
    [state, start, stop],
  );
  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

/* what the agent did, in the user's words */
function actionText(x: LiveItem): string {
  const known = ["read", "search", "next_step", "propose_profile", "ask_questions", "propose_split", "record_decision"];
  if (known.includes(x.tool ?? "")) return t(`ag.tool.${x.tool}`, { what: x.text });
  return t("ag.tool.other", { what: (x.tool ?? "").replaceAll("_", " ") });
}

function StopButton({ live, small }: { live: Live; small?: boolean }) {
  const stopping = live.view.state === "stopping";
  return (
    <Button size={small ? "sm" : undefined} variant="outline" disabled={stopping} onClick={live.stop}>
      {stopping ? <Loader2 className="animate-spin" /> : <Square className="fill-current" />}
      {t(stopping ? "ag.stopping" : "ag.stop")}
    </Button>
  );
}

/* in place of the stage's action while the agent is on it */
export function Working({ live }: { live: Live }) {
  const { activity } = live.view;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-56" aria-live="polite">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Loader2 className="text-info size-4 shrink-0 animate-spin" />
            {t("in.working", { agent: viaName(live.view.agent ?? "") })}
          </p>
          <p className="text-muted-foreground mt-1 truncate text-sm">
            {activity ? actionText(activity) : t("ag.startingUp")}
          </p>
        </div>
        <StopButton live={live} />
      </div>
    </Card>
  );
}

/* it ended without delivering: why, and going on */
export function Paused({ live }: { live: Live }) {
  const { state } = live.view;
  const failure = state === "failed" ? live.items.findLast((x) => x.kind === "note")?.detail : null;
  return (
    <Card tone={state === "idle" ? undefined : "warning"}>
      <p className="text-sm font-medium">{t(`ag.paused.${state}`, { agent: viaName(live.view.agent ?? "") })}</p>
      <p className="text-muted-foreground text-sm">{t("ag.pausedHint")}</p>
      {failure && <p className="text-destructive text-sm break-words">{failure}</p>}
      <Button onClick={() => live.start()}>
        <Bot />
        {t("ag.goOn")}
      </Button>
    </Card>
  );
}

const TOOL_ICON: Record<string, typeof Zap> = { read: FileText, search: Search };

/* a run of actions is one line: the last, and how many came before */
function Actions({ items }: { items: LiveItem[] }) {
  const last = items.at(-1)!;
  const line = (x: LiveItem) => {
    const Icon = TOOL_ICON[x.tool ?? ""] ?? Zap;
    return (
      <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
        <Icon className="size-3 shrink-0" />
        <span className="truncate">{actionText(x)}</span>
      </span>
    );
  };
  if (items.length === 1) return line(last);
  return (
    <details>
      <summary className="focus-visible:ring-ring/40 flex cursor-pointer list-none items-center gap-2 rounded outline-none focus-visible:ring-2 [&::-webkit-details-marker]:hidden">
        {line(last)}
        <span className="text-muted-foreground shrink-0 text-xs">+{items.length - 1}</span>
      </summary>
      <div className="mt-1.5 space-y-1 border-l pl-3">
        {items.slice(0, -1).map((x) => (
          <div key={x.id}>{line(x)}</div>
        ))}
      </div>
    </details>
  );
}

function Said({ text }: { text: string }) {
  return (
    <div className="text-sm">
      <RichEditor readOnly imagesAsLinks compact value={text} />
    </div>
  );
}
const Mine = ({ text, waiting }: { text: string; waiting?: boolean }) => (
  <div
    className={cn(
      "bg-primary/10 ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md px-3 py-2 text-sm break-words whitespace-pre-wrap",
      waiting && "opacity-60",
    )}
  >
    {text}
    {waiting && <span className="text-muted-foreground mt-0.5 block text-xs">{t("ag.queued")}</span>}
  </div>
);

export function AgentPanel({ intent }: { intent: IntentView }) {
  const live = useLiveAgent();
  const { agents } = useAgents(intent.project);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true); // the end is in view: keep it there
  useEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [live?.items, live?.partial, live?.view]);
  const inside = agents.find((a) => a.inside);
  if (!live || !inside) return null;
  const { view, items, partial, running } = live;
  if (view.state === "none" && (!intent.stage.available || intent.children)) return null;
  const closed = intent.status === "canceled";
  const groups: LiveItem[][] = [];
  for (const x of items) {
    if (x.kind === "tool" && groups.at(-1)?.[0]?.kind === "tool") groups.at(-1)!.push(x);
    else groups.push([x]);
  }
  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    follow.current = true;
    if (await live.start({ message: text.trim(), agent: view.agent ?? inside.id })) setText("");
    setSending(false);
  };
  const toTerminal = async () => {
    try {
      const r = await openOn(intent, `${view.agent ?? inside.id}${TERMINAL}`);
      if (r.opened) toast.success(t("ag.opened"));
      else toast.warning(t("in.notOpened"), { description: r.command, duration: 20_000 });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const { usage } = view;
  return (
    <section
      id="agent"
      aria-label={t("ag.title")}
      className="bg-card flex max-h-[min(38rem,calc(100dvh-3rem))] flex-col overflow-hidden rounded-2xl border shadow-xs"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        {running ? (
          <Loader2 className="text-info size-4 shrink-0 animate-spin" />
        ) : (
          <Bot className="text-muted-foreground size-4 shrink-0" />
        )}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {view.agent ? viaName(view.agent) : inside.name}
        </h2>
        {running ? (
          <StopButton live={live} small />
        ) : (
          !closed && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("ag.terminal")}
              title={t("ag.terminal")}
              onClick={toTerminal}
            >
              <SquareTerminal />
            </Button>
          )
        )}
      </header>
      <div
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
      >
        {!items.length && !running && <p className="text-muted-foreground text-sm">{t("ag.empty")}</p>}
        {groups.map((g) => {
          const x = g[0]!;
          if (x.kind === "tool") return <Actions key={x.id} items={g} />;
          if (x.kind === "user") return <Mine key={x.id} text={x.text} />;
          if (x.kind === "text") return <Said key={x.id} text={x.text} />;
          return (
            <p
              key={x.id}
              className={cn("text-xs break-words", x.text === "failed" ? "text-destructive" : "text-muted-foreground")}
            >
              {t(`ag.note.${x.text}`)}
              {x.detail ? ` ${x.detail}` : ""}
            </p>
          );
        })}
        {partial && <p className="text-sm whitespace-pre-wrap">{partial}</p>}
        {view.state === "interrupted" && <p className="text-warning text-xs">{t("ag.note.interrupted")}</p>}
        {view.queued.map((q) => (
          <Mine key={q} text={q} waiting />
        ))}
      </div>
      {!closed && (
        <footer className="shrink-0 border-t p-3">
          <div className="bg-background focus-within:border-ring focus-within:ring-ring/40 flex items-end gap-1 rounded-xl border p-1 focus-within:ring-3">
            <textarea
              value={text}
              rows={Math.min(6, Math.max(1, text.split("\n").length))}
              placeholder={t(view.state === "none" ? "ag.firstMessage" : "ag.message")}
              aria-label={t("ag.message")}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void send();
              }}
              className="max-h-40 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none"
            />
            <Button
              size="icon-sm"
              disabled={!text.trim() || sending}
              aria-label={t("ag.send")}
              title={t("ag.send")}
              onClick={send}
            >
              <SendHorizontal />
            </Button>
          </div>
          {view.apiKey ? (
            <p className="text-warning mt-2 flex items-center gap-1.5 text-xs">
              <TriangleAlert className="size-3 shrink-0" />
              {t("ag.apiKey")}
            </p>
          ) : (
            usage &&
            usage.session !== null && (
              <p className="text-muted-foreground mt-2 text-xs">
                {t("ag.usage", { session: usage.session, week: usage.week ?? 0 })}
              </p>
            )
          )}
        </footer>
      )}
    </section>
  );
}
