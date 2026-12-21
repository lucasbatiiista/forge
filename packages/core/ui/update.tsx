/* Updates (D193): Settings → General → Updates (version, "Check now", the automatic check and its interval) and the
   "Forge X is available" toast. The server decides when to ask GitHub (`updateStatus` in src/update/update.ts); the
   page only asks the server, on load and every few minutes, so a long-open page still hears about a new version. */

import { t } from "@forge/shared";
import { AlertTriangle, ArrowUpCircle, CheckCircle2, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Field, SaveBar, Section, Switch } from "./profile";

export type UpdateStatus = {
  current: string;
  compiled: boolean;
  check: boolean;
  intervalMinutes: number;
  latest: string | null;
  newer: boolean;
  page: string | null;
  checkedAt: string | null;
  error: string | null;
};

const INTERVALS = [30, 60, 360, 720, 1440, 10080];
const POLL_MS = 5 * 60_000;
const DISMISSED = "forge.update.dismissed";

async function call(url: string, method = "GET", body?: unknown): Promise<UpdateStatus> {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.error?.message ?? r.statusText);
  return j.data as UpdateStatus;
}

/* one shared state for the toast and the Settings card */
let shared: UpdateStatus | null = null;
const listeners = new Set<(s: UpdateStatus) => void>();
const publish = (s: UpdateStatus) => {
  shared = s;
  for (const l of listeners) l(s);
};

function useUpdateStatus() {
  const [s, setS] = useState(shared);
  useEffect(() => {
    listeners.add(setS);
    if (!shared) call("/api/update").then(publish, () => {});
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}

/* mounted once in App: polls the server, shows the toast once per version until dismissed (installed forge only) */
export function useUpdateNotice() {
  useEffect(() => {
    const refresh = () => call("/api/update").then(publish, () => {});
    refresh();
    const id = setInterval(refresh, POLL_MS);
    const notify = (s: UpdateStatus) => {
      if (!s.compiled || !s.newer || !s.latest || localStorage.getItem(DISMISSED) === s.latest) return;
      const latest = s.latest;
      toast(t("update.available", { version: latest }), {
        id: `update-${latest}`,
        description: t("update.howTo"),
        duration: Number.POSITIVE_INFINITY,
        action: { label: t("update.dismiss"), onClick: () => localStorage.setItem(DISMISSED, latest) },
      });
    };
    listeners.add(notify);
    return () => {
      clearInterval(id);
      listeners.delete(notify);
    };
  }, []);
}

function intervalLabel(m: number) {
  if (m < 60) return t("update.everyMin", { n: m });
  if (m < 1440) return m === 60 ? t("update.everyHour") : t("update.everyHours", { n: m / 60 });
  return m === 1440 ? t("update.everyDay") : t("update.everyWeek");
}

function ago(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return t("sync.justNow");
  if (min < 60) return t("sync.minAgo", { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t("sync.hAgo", { n: h });
  return new Date(iso).toLocaleString();
}

/* Settings → General → Updates */
export function UpdateSettings() {
  const s = useUpdateStatus();
  const [checking, setChecking] = useState(false);
  const [checkDraft, setCheckDraft] = useState<boolean | null>(null);
  const [intervalDraft, setIntervalDraft] = useState<number | null>(null);
  if (!s) return null;
  const check = checkDraft ?? s.check;
  const interval = intervalDraft ?? s.intervalMinutes;
  const dirty = check !== s.check || interval !== s.intervalMinutes;
  /* SaveBar shows the outcome */
  const save = async () => {
    publish(await call("/api/update/prefs", "PUT", { check, intervalMinutes: interval }));
    setCheckDraft(null);
    setIntervalDraft(null);
  };
  const discard = () => {
    setCheckDraft(null);
    setIntervalDraft(null);
  };
  const checkNow = async () => {
    setChecking(true);
    try {
      const next = await call("/api/update/check", "POST");
      publish(next);
      if (next.error) toast.error(t("update.checkFailed", { why: next.error }));
      else if (next.newer) toast.success(t("update.available", { version: next.latest ?? "" }));
      else toast.success(t("update.upToDate"));
    } catch (e) {
      toast.error(t("update.checkFailed", { why: (e as Error).message }));
    } finally {
      setChecking(false);
    }
  };
  return (
    <Section
      title={t("update.title")}
      description={t("update.desc")}
      footer={<SaveBar dirty={dirty} onSave={save} onDiscard={discard} />}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="text-sm font-medium">
            {t("update.version", { version: s.current })}
            {!s.compiled && <span className="text-muted-foreground font-normal"> · {t("update.fromSource")}</span>}
          </div>
          <StatusLine s={s} />
        </div>
        <Button size="sm" variant="outline" onClick={checkNow} disabled={checking}>
          {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          {t("update.checkNow")}
        </Button>
      </div>
      {s.newer && (
        <div className="border-primary/30 bg-primary/5 rounded-lg border px-3 py-2.5 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <ArrowUpCircle className="text-primary size-4" />
            {t("update.available", { version: s.latest ?? "" })}
          </div>
          <p className="text-muted-foreground mt-1 text-xs">
            {s.compiled ? t("update.howTo") : t("update.howToSource")}
            {s.page && (
              <>
                {" "}
                <a
                  href={s.page}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary inline-flex cursor-pointer items-center gap-1 hover:underline"
                >
                  {t("update.notes")}
                  <ExternalLink className="size-3" />
                </a>
              </>
            )}
          </p>
        </div>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <div className="text-sm font-medium">{t("update.auto")}</div>
          <p className="text-muted-foreground text-xs">{s.compiled ? t("update.autoHint") : t("update.autoSource")}</p>
        </div>
        <Switch checked={check} onChange={setCheckDraft} label={t("update.auto")} />
      </div>
      <AnimatePresence initial={false}>
        {check && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <Field label={t("update.interval")}>
              <Select
                value={String(interval)}
                ariaLabel={t("update.interval")}
                options={INTERVALS.map((m) => ({ value: String(m), label: intervalLabel(m) }))}
                onChange={(v) => setIntervalDraft(Number(v))}
              />
            </Field>
          </motion.div>
        )}
      </AnimatePresence>
    </Section>
  );
}

function StatusLine({ s }: { s: UpdateStatus }) {
  const when = s.checkedAt ? t("update.checkedAt", { when: ago(s.checkedAt) }) : t("update.never");
  if (s.error)
    return (
      <div className="text-warning flex items-center gap-1.5 text-xs">
        <AlertTriangle className="size-3.5" />
        {t("update.lastFailed", { when: s.checkedAt ? ago(s.checkedAt) : "" })}
      </div>
    );
  return (
    <div className={cn("text-muted-foreground flex items-center gap-1.5 text-xs")}>
      {s.latest && !s.newer && <CheckCircle2 className="text-success size-3.5" />}
      {s.latest && !s.newer ? `${t("update.upToDate")} · ${when}` : when}
    </div>
  );
}
