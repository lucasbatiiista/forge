"use client";
/* Git sync of ~/.forge (D185/D186), manual for now: the Settings card turns it on with the dev's own private remote,
   and "Sync now" (the card and the sidebar) commits this machine's changes, pulls and pushes. */
import { railFade } from "./swap";
import { t } from "@forge/shared";
import { AlertTriangle, CloudUpload, Loader2, RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Field, Section } from "./profile";

type Status = { enabled: boolean; remote: string | null; changes: number; ahead: number; last: { at: string; ok: boolean; message?: string } | null };
type Keep = "mine" | "theirs";
class SyncFail extends Error {
  constructor(public code: string, message: string, public files?: string[]) { super(message); }
}

async function call<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
const publish = (s: Status) => { shared = s; listeners.forEach((f) => f(s)); };
const refresh = () => call<Status>("/api/sync").then(publish).catch(() => {});
let busy = false;

export function useSync() {
  const [s, setS] = useState<Status | null>(shared);
  const [running, setRunning] = useState(busy);
  useEffect(() => {
    listeners.add(setS);
    const onRun = () => setRunning(busy);
    window.addEventListener("forge:sync-run", onRun);
    refresh();
    /* local changes pile up as the dev works: a cheap git status now and then, and on focus */
    const timer = setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("forge:config", refresh);
    return () => { listeners.delete(setS); clearInterval(timer); window.removeEventListener("focus", refresh); window.removeEventListener("forge:config", refresh); window.removeEventListener("forge:sync-run", onRun); };
  }, []);
  return { s, running };
}

const setBusy = (v: boolean) => { busy = v; window.dispatchEvent(new Event("forge:sync-run")); };

export async function syncNow(keep?: Keep) {
  if (busy) return;
  setBusy(true);
  try {
    const r = await call<Status & { sent: boolean; received: boolean }>("/api/sync/run", keep ? { keep } : {});
    publish(r);
    toast.success(r.sent && r.received ? t("sync.doneBoth") : r.sent ? t("sync.doneSent") : r.received ? t("sync.doneReceived") : t("sync.doneNothing"));
  } catch (e) {
    refresh();
    if (e instanceof SyncFail && e.code === "conflict") {
      /* nothing was lost: this machine's commit stays; the dev picks which side wins */
      toast.error(reasonOf(e), {
        duration: Infinity,
        action: { label: t("sync.keepMine"), onClick: () => { syncNow("mine"); } },
        cancel: { label: t("sync.keepTheirs"), onClick: () => { syncNow("theirs"); } },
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
  const [remote, setRemote] = useState("");
  const [enabling, setEnabling] = useState(false);
  const enable = async () => {
    setEnabling(true);
    try { publish(await call<Status>("/api/sync/enable", { remote })); toast.success(t("sync.on")); setRemote(""); }
    catch (e) { toast.error(reasonOf(e)); }
    finally { setEnabling(false); }
  };
  if (!s) return null;
  return (
    <Section title={t("sync.title")} description={t("sync.desc")}>
      {s.enabled ? (
        <>
          <Field label={t("sync.remote")}>
            <div className="bg-muted/50 truncate rounded-lg border px-3 py-2 font-mono text-xs">{s.remote}</div>
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SyncLine s={s} />
            <Button size="sm" onClick={() => syncNow()} disabled={running}>{running ? <Loader2 className="animate-spin" /> : <RefreshCw />}{t("sync.now")}</Button>
          </div>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); enable(); }} className="space-y-4">
          <Field label={t("sync.remote")} hint={t("sync.remoteHint")}>
            <input value={remote} onChange={(e) => setRemote(e.target.value)} placeholder="git@github.com:you/forge-sync.git" spellCheck={false}
              className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-10 w-full rounded-lg border px-3 font-mono text-sm outline-none focus-visible:ring-3" />
          </Field>
          <Button type="submit" size="sm" disabled={!remote.trim() || enabling}>{enabling ? <Loader2 className="animate-spin" /> : <CloudUpload />}{t("sync.turnOn")}</Button>
        </form>
      )}
    </Section>
  );
}

function SyncLine({ s }: { s: Status }) {
  const pending = s.changes + s.ahead;
  return (
    <div className="text-muted-foreground space-y-0.5 text-sm">
      <div>{s.last ? (s.last.ok ? t("sync.lastOk", { when: ago(s.last.at) }) : t("sync.lastFail", { when: ago(s.last.at) })) : t("sync.never")}</div>
      <div className={cn("text-xs", pending > 0 && "text-warning")}>{pending > 0 ? (pending === 1 ? t("sync.pendingOne") : t("sync.pending", { n: pending })) : t("sync.upToDate")}</div>
    </div>
  );
}

/* the sidebar button, only when sync is on: a glance at the state, one click to sync */
export function SyncButton({ collapsed }: { collapsed: boolean }) {
  const { s, running } = useSync();
  if (!s?.enabled) return null;
  const pending = s.changes + s.ahead;
  const failed = s.last && !s.last.ok;
  const label = running ? t("sync.running") : failed ? t("sync.lastFailShort") : pending > 0 ? (pending === 1 ? t("sync.pendingOne") : t("sync.pending", { n: pending })) : s.last ? t("sync.lastOk", { when: ago(s.last.at) }) : t("sync.never");
  return (
    <motion.button type="button" whileTap={{ scale: 0.97 }} onClick={() => syncNow()} disabled={running} title={`${t("sync.now")} · ${label}`} aria-label={t("sync.now")}
      className="hover:bg-sidebar-active/60 text-muted-foreground hover:text-foreground mb-1 flex w-full items-center gap-3 overflow-hidden rounded-lg px-4 py-2 text-left text-sm transition-colors [&>svg]:size-4 [&>svg]:shrink-0">
      {running ? <Loader2 className="animate-spin" /> : failed ? <AlertTriangle className="text-warning" /> : <RefreshCw />}
      {/* stays mounted and fades, like the other sidebar texts; the icon keeps its x */}
      <motion.span initial={false} animate={{ opacity: collapsed ? 0 : 1 }} transition={railFade(collapsed)} aria-hidden={collapsed} className="flex min-w-0 flex-1 items-center gap-3 whitespace-nowrap">
        <span className="min-w-0 flex-1 truncate">{t("sync.now")}</span>
        <span className={cn("shrink-0 text-[0.68rem]", pending > 0 || failed ? "text-warning" : "text-muted-foreground")}>{running ? "" : pending > 0 ? pending : ""}</span>
      </motion.span>
    </motion.button>
  );
}
