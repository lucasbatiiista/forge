"use client";
/* The agent working inside the page (D211): its conversation beside the intent, what it does right now, and stopping it. */
import { t } from "@forge/shared";
import {
  Bot,
  ChevronDown,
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
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { IntentView, LiveItem, LiveView } from "../src/flow/types.ts";
import { agentOptions, Card, TERMINAL, useAgents } from "./intents";
import { viaName } from "./made-by";
import { RichEditor } from "./rich-editor";
import { api } from "./tasks";
import { openTerminal, titleInTerminal, useTerminalInView } from "./terminal";

type Change = { type: "item"; item: LiveItem } | { type: "partial"; text: string } | { type: "view"; view: LiveView };
export type Live = {
  view: LiveView;
  items: LiveItem[];
  partial: string;
  running: boolean;
  start: (body?: { agent?: string; message?: string }) => Promise<boolean>;
  stop: () => Promise<void>;
  choose: (agent: string) => Promise<void>;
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
  useEffect(() => titleInTerminal(intent), [intent]);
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
  const choose = useCallback(
    async (agent: string) => {
      try {
        const view = (await api(base, "PUT", { agent })) as LiveView;
        setState((s) => s && { ...s, view });
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [base],
  );
  const live = useMemo(
    () =>
      state && {
        ...state,
        running: state.view.state === "running" || state.view.state === "stopping",
        start,
        stop,
        choose,
      },
    [state, start, stop, choose],
  );
  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

/* what the agent did, in the user's words */
function actionText(x: LiveItem): string {
  const known = [
    "read",
    "search",
    "next_step",
    "propose_profile",
    "ask_questions",
    "record_fact",
    "close_interview",
    "propose_split",
    "submit_prd",
    "read_prd",
    "record_decision",
    "answer_findings",
  ];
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
  const { activity, review } = live.view;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-56" aria-live="polite">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Loader2 className="text-info size-4 shrink-0 animate-spin" />
            {review
              ? t(review.phase === "running" ? "rv.running" : "rv.answering", { agent: viaName(review.agent) })
              : t("in.working", { agent: viaName(live.view.agent ?? "") })}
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

/* the agent is in the terminal of this page: where to follow it, and taking the intent back to the conversation */
export function InTerminal({ intent, live }: { intent: IntentView; live: Live }) {
  const id = live.view.chosen?.replace(TERMINAL, "") ?? "";
  const inView = useTerminalInView(live.view.terminal);
  const show = () => openTerminal(intent, id).catch((e) => toast.error((e as Error).message));
  return (
    <Card>
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("ag.termTitle", { agent: viaName(id) })}</p>
        <p className="text-muted-foreground text-sm">{t("ag.termHint")}</p>
      </div>
      {!inView && (
        <Button onClick={show}>
          <SquareTerminal />
          {t("ag.termShow")}
        </Button>
      )}
    </Card>
  );
}

const SIGN_IN: Record<string, string> = {
  antigravity: "agy login",
  codex: "codex login",
  "claude-code": "claude /login",
};
const whyFailed = (detail: string, agent: string | null) =>
  detail === "not-signed-in"
    ? t("ag.notSignedIn", { agent: viaName(agent ?? ""), command: SIGN_IN[agent ?? ""] ?? "" })
    : detail === "acted-alone"
      ? t("ag.actedAlone", { agent: viaName(agent ?? "") })
      : detail;

function noteText(x: LiveItem, agent: string | null): string {
  if (x.text === "reviewed" || x.text === "review-clean") {
    const [by = "", n = "0"] = (x.detail ?? "").split(" ");
    return t(`ag.note.${x.text}${n === "1" ? "-one" : ""}`, { agent: viaName(by), n });
  }
  return `${t(`ag.note.${x.text}`)}${x.detail ? ` ${whyFailed(x.detail, agent)}` : ""}`;
}

/* it ended without delivering: why, and going on */
export function Paused({ live, children }: { live: Live; children?: ReactNode }) {
  const { state } = live.view;
  const failure = state === "failed" ? live.items.findLast((x) => x.kind === "note")?.detail : null;
  return (
    <Card tone={state === "idle" ? undefined : "warning"}>
      <p className="text-sm font-medium">{t(`ag.paused.${state}`, { agent: viaName(live.view.agent ?? "") })}</p>
      <p className="text-muted-foreground text-sm">{t(children ? "ag.pausedOther" : "ag.pausedHint")}</p>
      {failure && <p className="text-destructive text-sm break-words">{whyFailed(failure, live.view.agent)}</p>}
      {children || (
        <Button onClick={() => live.start()}>
          <Bot />
          {t("ag.goOn")}
        </Button>
      )}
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

/* the same agent, in its own CLI: every agent has it (D203) */
function TerminalButton({ intent, agent, live }: { intent: IntentView; agent: AgentOf; live: Live }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const r = await openTerminal(intent, agent!.id);
      if (!r) return;
      if (r.opened) toast.success(t("ag.opened", { agent: agent!.name }));
      else toast.warning(t("in.notOpened"), { description: r.command, duration: 20_000 });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const noServer = agent?.registered === false;
  const label = !agent
    ? t("in.pickAgent")
    : live.running
      ? t("ag.stopFirst")
      : noServer
        ? `${t("in.noServer", { agent: agent.name })} forge mcp install`
        : t("ag.openTerminal", { agent: agent.name });
  return (
    <span title={label}>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        disabled={busy || !agent || noServer || live.running}
        onClick={open}
      >
        {busy ? <Loader2 className="animate-spin" /> : <SquareTerminal />}
      </Button>
    </span>
  );
}
type AgentOf = ReturnType<typeof useAgents>["agent"];

export function AgentPanel({ intent }: { intent: IntentView }) {
  const live = useLiveAgent();
  const { known, agent, pick } = useAgents(intent.project, live);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true); // the end is in view: keep it there
  useEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [live?.items, live?.partial, live?.view]);
  if (!live || !known.length) return null;
  const { view, items, partial, running } = live;
  if (view.state === "none" && (!intent.stage.available || intent.children || intent.status === "canceled"))
    return null;
  const closed = intent.status === "canceled";
  const inTerminal = !!view.chosen?.endsWith(TERMINAL);
  const groups: LiveItem[][] = [];
  for (const x of items) {
    if (x.kind === "tool" && groups.at(-1)?.[0]?.kind === "tool") groups.at(-1)!.push(x);
    else groups.push([x]);
  }
  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    follow.current = true;
    if (await live.start({ message: text.trim(), agent: agent?.id })) setText("");
    setSending(false);
  };
  const { usage } = view;
  return (
    <section
      id="agent"
      aria-label={t("ag.title")}
      className="bg-card flex max-h-[min(32rem,calc(100dvh-3rem))] flex-col overflow-hidden rounded-xl lg:max-h-[min(32rem,calc(100dvh-20rem))] border shadow-xs"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 pr-3 pl-5">
        {running ? (
          <Loader2 className="text-info size-4 shrink-0 animate-spin" />
        ) : (
          <Bot className="text-muted-foreground size-4 shrink-0" />
        )}
        <h2 className="min-w-0 flex-1">
          {closed ? (
            <span className="block truncate text-sm font-semibold">{viaName(view.agent ?? "claude-code")}</span>
          ) : (
            <Select
              value={agent?.id ?? ""}
              onChange={(id) => id !== agent?.id && void pick(id)}
              ariaLabel={t("ag.change")}
              options={agentOptions(known)}
              trigger={
                <span className="flex min-w-0 items-center gap-1 text-sm font-semibold">
                  <span className="truncate">{agent?.name ?? t("in.pickAgent")}</span>
                  <ChevronDown className="text-muted-foreground size-4 shrink-0" />
                </span>
              }
              triggerClassName="hover:bg-muted -ml-1 max-w-full rounded-md px-1.5 py-1"
            />
          )}
        </h2>
        {running && <StopButton live={live} small />}
        {!closed && <TerminalButton intent={intent} agent={agent} live={live} />}
      </header>
      <div
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        /* what is said now is in the terminal */
        className={cn("min-h-0 flex-1 space-y-3 overflow-y-auto border-t px-5 py-4", view.terminal && "hidden")}
      >
        {!items.length && !running && (
          <p className="text-muted-foreground text-sm">
            {t(!agent ? "in.pickAgentHint" : agent.inside ? "ag.empty" : "ag.emptyTerminal", {
              agent: agent?.name ?? "",
            })}
          </p>
        )}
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
              {noteText(x, view.agent)}
            </p>
          );
        })}
        {partial && <p className="text-sm whitespace-pre-wrap">{partial}</p>}
        {view.state === "interrupted" && <p className="text-warning text-xs">{t("ag.note.interrupted")}</p>}
        {view.queued.map((q) => (
          <Mine key={q} text={q} waiting />
        ))}
      </div>
      {!closed && inTerminal && agent?.inside && (
        <footer className="text-muted-foreground flex shrink-0 items-center gap-3 border-t px-5 py-4 text-sm">
          {!view.terminal && <span className="min-w-0 flex-1">{t("ag.isInTerminal", { agent: agent.name })}</span>}
          <Button
            size="sm"
            variant="outline"
            className={cn(view.terminal && "flex-1")}
            onClick={() => live.choose(agent.id)}
          >
            {t(view.terminal ? "ag.backToChat" : "ag.backHere")}
          </Button>
        </footer>
      )}
      {!closed && !view.terminal && agent && !agent.inside && items.length > 0 && (
        <footer className="text-muted-foreground shrink-0 border-t px-5 py-4 text-sm">
          {t("ag.goesOnIn", { agent: agent.name })}
        </footer>
      )}
      {!closed && !inTerminal && agent?.inside && (
        <footer className="shrink-0 border-t p-4">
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
