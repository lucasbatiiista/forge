"use client";
import { t } from "@forge/shared";
import { AlertTriangle, CloudUpload, Loader2, RefreshCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Field, SaveBar, Section, Stepper, Switch } from "./profile";
/* Git sync of ~/.forge (D185/D186), manual for now: the Settings card turns it on with the dev's own private remote,
   and "Sync now" (the card and the sidebar) commits this machine's changes, pulls and pushes. */
import { railFade } from "./swap";
import { MissingTool, useMissing } from "./tools";

type Status = {
  enabled: boolean;
  auto: boolean;
  intervalMinutes: number;
  intervalRange: [number, number];
  running: boolean;
  remote: string | null;
  changes: number;
  ahead: number;
  last: { at: string; ok: boolean; message?: string; conflict?: string[] } | null;
};
type Keep = "mine" | "theirs";
class SyncFail extends Error {
  constructor(
    public code: string,
    message: string,
    public files?: string[],
  ) {
    super(message);
  }
}

async function call<T>(url: string, body?: unknown, method?: string): Promise<T> {
  const r = await fetch(
    url,
    body === undefined
      ? undefined
      : { method: method ?? "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new SyncFail(j?.error?.code ?? "failed", j?.error?.message ?? r.statusText, j?.files);
  return j.data as T;
}

const reasonOf = (e: unknown) => {
  if (e instanceof SyncFail) {
    if (e.code === "conflict") return t("sync.conflict", { files: (e.files ?? []).join(", ") });
    if (e.code === "invalid-remote") return t("sync.badRemote");
    return t("sync.failed", { reason: e.message });
  }
  return String(e);
};

/* one shared status: the sidebar and the card refresh together */
let shared: Status | null = null;
const listeners = new Set<(s: Status) => void>();
const publish = (s: Status) => {
  shared = s;
  for (const f of listeners) f(s);
};
let inflight: Promise<void> | null = null;
let queued = false;
const refresh = () => {
  if (inflight) {
    queued = true;
    return inflight;
  }
  inflight = call<Status>("/api/sync")
    .then(publish)
    .catch(() => {})
    .finally(() => {
      inflight = null;
      if (queued) {
        queued = false;
        refresh();
      }
    });
  return inflight;
};
let busy = false;
let stopWatch: (() => void) | null = null;

function ensureWatch() {
  if (stopWatch) return;
  /* refresh immediately on any live home/config/sync event so pending changes show up without F5 */
  const onEvent = () => {
    refresh();
  };
  const timer = setInterval(onEvent, 30_000);
  window.addEventListener("focus", onEvent);
  window.addEventListener("forge:home", onEvent);
  window.addEventListener("forge:config", onEvent);
  window.addEventListener("forge:sync", onEvent);
  stopWatch = () => {
    clearInterval(timer);
    window.removeEventListener("focus", onEvent);
    window.removeEventListener("forge:home", onEvent);
    window.removeEventListener("forge:config", onEvent);
    window.removeEventListener("forge:sync", onEvent);
    stopWatch = null;
  };
}

export function useSync() {
  const [s, setS] = useState<Status | null>(shared);
  const [running, setRunning] = useState(busy);
  useEffect(() => {
    listeners.add(setS);
    ensureWatch();
    const onRun = () => setRunning(busy);
    window.addEventListener("forge:sync-run", onRun);
    refresh();
    return () => {
      listeners.delete(setS);
      window.removeEventListener("forge:sync-run", onRun);
      if (listeners.size === 0) stopWatch?.();
    };
  }, []);
  return { s, running };
}

const setBusy = (v: boolean) => {
  busy = v;
  window.dispatchEvent(new Event("forge:sync-run"));
};

export async function syncNow(keep?: Keep) {
  if (busy) return;
  setBusy(true);
  try {
    const r = await call<Status & { sent: boolean; received: boolean }>("/api/sync/run", keep ? { keep } : {});
    publish(r);
    toast.success(
      r.sent && r.received
        ? t("sync.doneBoth")
        : r.sent
          ? t("sync.doneSent")
          : r.received
            ? t("sync.doneReceived")
            : t("sync.doneNothing"),
    );
  } catch (e) {
    refresh();
    if (e instanceof SyncFail && e.code === "conflict") {
      /* nothing was lost: this machine's commit stays; the dev picks which side wins */
      toast.error(reasonOf(e), {
        duration: Infinity,
        action: {
          label: t("sync.keepMine"),
          onClick: () => {
            syncNow("mine");
          },
        },
        cancel: {
          label: t("sync.keepTheirs"),
          onClick: () => {
            syncNow("theirs");
          },
        },
      });
    } else toast.error(reasonOf(e));
  } finally {
    setBusy(false);
  }
}

function ago(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return t("sync.justNow");
  if (min < 60) return t("sync.minAgo", { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t("sync.hAgo", { n: h });
  return new Date(iso).toLocaleDateString();
}

/* Settings → Sync */
export function SyncSettings() {
  const { s, running } = useSync();
  const noGit = useMissing("git");
  const [remote, setRemote] = useState("");
  const [enabling, setEnabling] = useState(false);
  const [autoDraft, setAutoDraft] = useState<boolean | null>(null);
  const [intervalDraft, setIntervalDraft] = useState<number | null>(null);
  const enable = async () => {
    setEnabling(true);
    try {
      publish(await call<Status>("/api/sync/enable", { remote }));
      toast.success(t("sync.on"));
      setRemote("");
    } catch (e) {
      toast.error(reasonOf(e));
    } finally {
      setEnabling(false);
    }
  };
  if (!s) return null;
  const auto = autoDraft ?? s.auto;
  const interval = intervalDraft ?? s.intervalMinutes;
  const dirty = auto !== s.auto || interval !== s.intervalMinutes;
  const savePrefs = async () => {
    const updated = await call<Status>("/api/sync/prefs", { auto, intervalMinutes: interval }, "PUT");
    publish(updated);
    setAutoDraft(null);
    setIntervalDraft(null);
  };
  const discardPrefs = () => {
    setAutoDraft(null);
    setIntervalDraft(null);
  };
  const activeRun = running || s.running;
  return (
    <Section
      title={t("sync.title")}
      description={t("sync.desc")}
      footer={s.enabled ? <SaveBar dirty={dirty} onSave={savePrefs} onDiscard={discardPrefs} /> : undefined}
    >
      {noGit && <MissingTool tool={noGit} text={t("sync.noGit")} />}
      {s.enabled ? (
        <>
          {s.remote && (
            <Field label={t("sync.remote")}>
              <div className="bg-muted/50 truncate rounded-lg border px-3 py-2 font-mono text-xs">{s.remote}</div>
            </Field>
          )}
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-medium">{t("sync.auto")}</div>
              <p className="text-muted-foreground text-xs">{t("sync.autoHint")}</p>
            </div>
            <Switch checked={auto} onChange={setAutoDraft} label={t("sync.auto")} />
          </div>
          <AnimatePresence initial={false}>
            {auto && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="overflow-hidden"
              >
                <Field label={t("sync.interval")} hint={t("sync.intervalHint")}>
                  <Stepper
                    value={interval}
                    range={s.intervalRange ?? [1, 120]}
                    onChange={setIntervalDraft}
                    unit={t("sync.minutes")}
                  />
                </Field>
              </motion.div>
            )}
          </AnimatePresence>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SyncLine s={s} />
            <Button size="sm" onClick={() => syncNow()} disabled={activeRun || !!noGit}>
              {activeRun ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {t("sync.now")}
            </Button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            enable();
          }}
          className="space-y-4"
        >
          <Field label={t("sync.remote")} hint={t("sync.remoteHint")}>
            <input
              value={remote}
              disabled={!!noGit}
              onChange={(e) => setRemote(e.target.value)}
              placeholder="git@github.com:you/forge-sync.git"
              spellCheck={false}
              className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full rounded-lg border px-3 font-mono text-sm outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50"
            />
          </Field>
          <Button type="submit" size="sm" disabled={!remote.trim() || enabling || !!noGit}>
            {enabling ? <Loader2 className="animate-spin" /> : <CloudUpload />}
            {t("sync.turnOn")}
          </Button>
        </form>
      )}
    </Section>
  );
}

function SyncLine({ s }: { s: Status }) {
  const pending = s.changes + s.ahead;
  return (
    <div className="text-muted-foreground space-y-0.5 text-sm">
      <div>
        {s.last
          ? s.last.ok
            ? t("sync.lastOk", { when: ago(s.last.at) })
            : t("sync.lastFail", { when: ago(s.last.at) })
          : t("sync.never")}
      </div>
      <div className={cn("text-xs", pending > 0 && "text-warning")}>
        {pending > 0 ? (pending === 1 ? t("sync.pendingOne") : t("sync.pending", { n: pending })) : t("sync.upToDate")}
      </div>
    </div>
  );
}

function formatSyncDate(iso: string) {
  const locale = typeof document !== "undefined" ? document.documentElement.lang || undefined : undefined;
  return new Date(iso).toLocaleString(locale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/* the sidebar button, only when sync is on: a glance at the state, one click to sync */
export function SyncButton({ collapsed }: { collapsed: boolean }) {
  const { s, running } = useSync();
  const noGit = useMissing("git");
  if (!s?.enabled) return null;
  const activeRun = running || s.running;
  const pending = s.changes + s.ahead;
  const failed = s.last && !s.last.ok;
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.97 }}
      onClick={() => syncNow()}
      disabled={activeRun || !!noGit}
      title={noGit ? t("sync.noGit") : undefined}
      aria-label={t("sync.now")}
      className="disabled:cursor-not-allowed hover:bg-sidebar-active/60 text-muted-foreground hover:text-foreground mb-1 flex w-full items-center gap-3 overflow-hidden rounded-lg px-4 py-2 text-left text-sm transition-colors [&>svg]:size-4 [&>svg]:shrink-0"
    >
      {activeRun ? (
        <Loader2 className="animate-spin" />
      ) : failed ? (
        <AlertTriangle className="text-warning" />
      ) : (
        <RefreshCw />
      )}
      {/* stays mounted and fades, like the other sidebar texts; the icon keeps its x */}
      <motion.span
        initial={false}
        animate={{ opacity: collapsed ? 0 : 1 }}
        transition={railFade(collapsed)}
        aria-hidden={collapsed}
        className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="text-foreground/90 truncate text-sm leading-tight">
              {activeRun ? t("sync.running") : t("sync.now")}
            </span>
            {s.auto && (
              <span className="bg-primary/12 text-primary shrink-0 rounded px-1.5 py-0.5 text-[0.6rem] leading-none font-medium">
                {t("sync.autoBadge")}
              </span>
            )}
          </span>
          <span className="text-muted-foreground mt-0.5 flex items-center gap-1 truncate text-[0.7rem] leading-tight tabular-nums">
            {!activeRun && failed && (
              <span className="text-warning shrink-0 font-medium">{t("sync.lastFailShort")}</span>
            )}
            {!activeRun && !failed && pending > 0 && (
              <span className="text-warning shrink-0 font-medium">
                {pending === 1 ? t("sync.pendingShortOne") : t("sync.pendingShort", { n: pending })}
              </span>
            )}
            {!activeRun && (failed || pending > 0) && s.last && <span aria-hidden="true">·</span>}
            <span className="truncate">{s.last ? formatSyncDate(s.last.at) : t("sync.never")}</span>
          </span>
        </span>
      </motion.span>
    </motion.button>
  );
}
