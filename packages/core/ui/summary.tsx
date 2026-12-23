"use client";
/* A project's AI summary past its validity is written again by itself while its page is open (D221). The server does it
   and says how it stands (`summaryState`): the page draws a skeleton for as long as it goes on, whoever started it, and
   never the text it replaces. How long a summary holds is set in Settings, for every project, and in each project's. */
import { t } from "@forge/shared";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { SummaryState } from "../src/projects/types.ts";
import { Field, SaveBar, Section } from "./profile";

type Answer = { ok: boolean; data?: any; error?: { code: string; message: string } };
const send = async (url: string, method: string, body?: unknown): Promise<Answer> => {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json();
};

type Written = { model: string; used: string[]; before: { headline: string; summary: string } };

/* `onChanged` reads the project again */
export function useSummary(
  id: string,
  state: SummaryState | undefined,
  locale: string,
  onChanged: () => Promise<void>,
) {
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false); // the server could not be asked: what there is stays on the page
  const url = `/api/projects/${id}/summary`;
  const lang = locale.startsWith("pt") ? "pt" : "en";
  const due = !!state?.due && !lost;

  useEffect(() => {
    if (!due) return;
    /* only for someone who is looking: it spends their model, or their subscription */
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      send(url, "POST", { lang }).then(
        (env) => (env.ok ? onChanged() : setLost(true)),
        () => setLost(true),
      );
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => document.removeEventListener("visibilitychange", ask);
  }, [due, url, lang]);
  /* it can expire while the page is open */
  const expiresAt = state?.expiresAt;
  useEffect(() => {
    const left = expiresAt ? Date.parse(expiresAt) - Date.now() : 0;
    if (left <= 0 || left > 2 ** 31 - 1) return;
    const timer = setTimeout(() => void onChanged(), left + 500);
    return () => clearTimeout(timer);
  }, [expiresAt]);

  /* asked for by hand: it waits for the answer, which can be undone */
  const write = async () => {
    setBusy(true);
    try {
      const env = await send(url, "POST", { lang, force: true });
      await onChanged();
      if (env.ok) done(env.data);
      else if (env.error?.code === "not-configured")
        toast(t("llm.notConfigured"), { action: { label: t("llm.configure"), onClick: openSettings } });
    } catch {
      toast.error(t("llm.draftFailed"));
    } finally {
      setBusy(false);
    }
  };
  const done = (d: Written) => {
    /* what the model chose to read beyond the tasks, so the user knows what the summary rests on */
    const looked = [...new Set(d.used)].map((u) => t(`llm.used.${u}`));
    toast.success(t("llm.summarySaved", { model: d.model }), {
      description: looked.length ? t("llm.usedList", { list: looked.join(", ") }) : t("llm.usedNone"),
      action: {
        label: t("toast.undo"),
        onClick: () => {
          send(`/api/projects/${id}`, "PATCH", { patch: d.before }).then(
            (env) => (env.ok ? onChanged() : void toast.error(env.error?.message ?? t("prj.failed"))),
            () => toast.error(t("prj.failed")),
          );
        },
      },
    });
  };
  return { writing: busy || due || !!state?.generating, write };
}

const openSettings = () => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: "/settings?tab=general" }));

/* why the last try failed, beside the summary that is still there */
export function SummaryFailure({ failure }: { failure: NonNullable<SummaryState["failure"]> }) {
  const { code, message } = failure;
  const text =
    code === "no-key"
      ? t("llm.keyMissing")
      : code === "not-signed-in"
        ? t("sum.notSignedIn")
        : code === "not-installed"
          ? t("sum.notInstalled")
          : code === "unreachable"
            ? t("llm.draftUnreachable", { why: message })
            : t("llm.draftFailed");
  return (
    <span className="text-warning basis-full [overflow-wrap:anywhere]">
      {text}{" "}
      <button type="button" onClick={openSettings} className="cursor-pointer underline underline-offset-2">
        {t("sum.openModel")}
      </button>
    </span>
  );
}

const Bar = ({ className }: { className: string }) => (
  <div className={cn("bg-foreground/10 h-3 rounded-full", className)} />
);
export function SummarySkeleton({ small = false }: { small?: boolean }) {
  return (
    <div
      role="status"
      aria-label={t("sum.writing")}
      className={cn("animate-pulse", small ? "space-y-2 py-1" : "pt-3.5")}
    >
      <Bar className={cn("w-3/5", !small && "h-5")} />
      {small ? (
        <Bar className="h-2.5 w-11/12" />
      ) : (
        <>
          <div className="mt-5 max-w-3xl space-y-3">
            <Bar className="w-full" />
            <Bar className="w-4/5" />
          </div>
          <div className="mt-5 max-w-3xl space-y-3 pl-4">
            <Bar className="w-3/4" />
            <Bar className="w-2/3" />
            <Bar className="w-1/2" />
          </div>
          <div className="mt-5 border-t pt-4 pb-1">
            <Bar className="h-2.5 w-48" />
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- how long it holds ---------- */

const CHOICES = [15, 30, 60, 120, 240, 480, 720, 1440, 10_080, 0]; // minutes
function ttlText(n: number): string {
  if (!n) return t("sum.never");
  const [unit, size] =
    n % 1440 === 0 ? (["day", 1440] as const) : n % 60 === 0 ? (["hour", 60] as const) : (["minute", 1] as const);
  const count = n / size;
  return t(`sum.${unit}${count === 1 ? "" : "s"}`, { n: count });
}
const INHERIT = "general";
function TtlSelect({
  value,
  general,
  onChange,
}: {
  value: number | null;
  general?: number; // what a project follows when it has none of its own
  onChange: (v: number | null) => void;
}) {
  /* one set by hand, by the terminal or by an agent, that is not in the list */
  const list = value !== null && !CHOICES.includes(value) ? [value, ...CHOICES] : CHOICES;
  const options = list.map((n) => ({ value: String(n), label: ttlText(n) }));
  if (general !== undefined)
    options.unshift({ value: INHERIT, label: t("sum.asGeneral", { value: ttlText(general).toLowerCase() }) });
  return (
    <Select
      className="max-w-sm"
      value={value === null ? INHERIT : String(value)}
      options={options}
      ariaLabel={t("sum.ttl")}
      onChange={(v) => onChange(v === INHERIT ? null : Number(v))}
    />
  );
}

function useGeneralTtl() {
  const [ttl, setTtl] = useState<number | null>(null);
  useEffect(() => {
    const load = () =>
      send("/api/summary/prefs", "GET").then(
        (e) => e.ok && setTtl(e.data.ttlMinutes),
        () => {},
      );
    load();
    window.addEventListener("forge:config", load);
    return () => window.removeEventListener("forge:config", load);
  }, []);
  return [ttl, setTtl] as const;
}

export function SummarySettings() {
  const [saved, setSaved] = useGeneralTtl();
  const [draft, setDraft] = useState<number | null>(null);
  if (saved === null) return null;
  const value = draft ?? saved;
  return (
    <Section
      title={t("sum.title")}
      description={t("sum.desc")}
      footer={
        <SaveBar
          dirty={value !== saved}
          onDiscard={() => setDraft(null)}
          onSave={async () => {
            const env = await send("/api/summary/prefs", "PUT", { ttlMinutes: value });
            if (!env.ok) throw new Error(env.error?.message);
            setSaved(env.data.ttlMinutes);
            setDraft(null);
          }}
        />
      }
    >
      <Field label={t("sum.ttl")} hint={t("sum.ttlHint")}>
        <TtlSelect value={value} onChange={setDraft} />
      </Field>
    </Section>
  );
}

export function ProjectSummarySettings({
  ttl,
  onSave,
}: {
  ttl: number | null;
  onSave: (ttl: number | null) => Promise<void>;
}) {
  const [general] = useGeneralTtl();
  const [value, setValue] = useState(ttl);
  if (general === null) return null;
  return (
    <Section
      title={t("sum.titleOne")}
      description={t("sum.descOne")}
      footer={<SaveBar dirty={value !== ttl} onSave={() => onSave(value)} onDiscard={() => setValue(ttl)} />}
    >
      <Field label={t("sum.ttl")}>
        <TtlSelect value={value} general={general} onChange={setValue} />
      </Field>
    </Section>
  );
}
