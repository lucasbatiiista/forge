"use client";
import { Check, ExternalLink, GitMerge, GitPullRequest, Loader2, RefreshCw, Undo2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { call } from "@/lib/engine";
import { cn } from "@/lib/utils";
/* The closing of an intent: what waits for the user after the last work unit. They try the whole, criterion by criterion,
   and take it to the main branch of each repo. */
import { t } from "@/model/i18n";
import type { BuildView, ClosingRecord, Criterion, IntentView, MergeMode, MergeWay } from "@/model/intents";
import { which } from "@/model/intents";
import { Ask, Output } from "./intent-build-parts";
import { type Changed, field, useWrite } from "./intent-split";
import { Card, CommandLine } from "./intents";
import { stageName } from "./stage-name";

export function ClosingCard({
  intent,
  view,
  criteria,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  criteria: Criterion[];
  onChanged: Changed;
}) {
  const { record: c } = view.closing;
  const { stage } = intent;
  if (!c || view.running || stage.id !== "closing" || intent.status !== "active") return null;
  if (c.block) return <Stuck intent={intent} c={c} onChanged={onChanged} />;
  if (stage.waitingFor === "evaluation")
    return (
      <Evaluate key={view.closing.head} intent={intent} view={view} c={c} criteria={criteria} onChanged={onChanged} />
    );
  if (stage.waitingFor === "merge") return <Merge intent={intent} view={view} c={c} onChanged={onChanged} />;
  return null;
}

/* ---------- the user tries it ---------- */

type Said = Record<string, { ok: boolean | null; note: string }>;

function Evaluate({
  intent,
  view,
  c,
  criteria,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  c: ClosingRecord;
  criteria: Criterion[];
  onChanged: Changed;
}) {
  const [said, setSaid] = useState<Said>({});
  const { busy, run } = useWrite(onChanged);
  const of = (id: string) => said[id] ?? { ok: null, note: "" };
  const set = (id: string, patch: Partial<Said[string]>) =>
    setSaid((all) => ({ ...all, [id]: { ...of(id), ...patch } }));
  const wrong = criteria.filter((k) => of(k.id).ok === false);
  const answered = criteria.every((k) => of(k.id).ok !== null);
  const ready = answered && wrong.every((k) => of(k.id).note.trim());
  const send = () =>
    run(
      () =>
        call("construction.evaluate", {
          ...which(intent),
          head: view.closing.head,
          criteria: criteria.map((k) => ({ id: k.id, ok: of(k.id).ok === true, note: of(k.id).note.trim() })),
        }),
      t(wrong.length ? "cl.sentBack" : "cl.evaluated"),
    );
  return (
    <Card tone="warning">
      <div>
        <h2 className="text-base font-semibold">{t("cl.try")}</h2>
        <p className="text-muted-foreground mt-1 text-sm leading-relaxed">{t("cl.tryHint")}</p>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{t(view.closing.folders.length > 1 ? "cl.folders" : "cl.folder")}</p>
        {view.closing.folders.map((f) => (
          <div key={f.path} className="space-y-1">
            {view.closing.folders.length > 1 && <p className="text-muted-foreground text-xs">{f.name}</p>}
            <CommandLine command={`cd ${/\s/.test(f.path) ? `"${f.path}"` : f.path}`} />
          </div>
        ))}
      </div>
      <ol className="bg-background divide-y overflow-hidden rounded-xl border">
        {criteria.map((k) => {
          const seen = c.seen.find((s) => s.id === k.id);
          const { ok, note } = of(k.id);
          return (
            <li key={k.id} className="space-y-2.5 px-4 py-3.5 text-sm">
              <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <span className="text-muted-foreground w-7 shrink-0 pt-0.5 font-mono text-xs">{k.id}</span>
                <div className="min-w-0 flex-1 basis-60 space-y-1">
                  <p className="leading-relaxed">{k.text}</p>
                  {seen?.how && <p className="text-muted-foreground text-xs leading-relaxed">{seen.how}</p>}
                </div>
                <fieldset className="flex shrink-0 gap-1.5">
                  <legend className="sr-only">{k.id}</legend>
                  {([true, false] as const).map((v) => (
                    <button
                      key={String(v)}
                      type="button"
                      aria-pressed={ok === v}
                      onClick={() => set(k.id, { ok: v })}
                      className={cn(
                        "focus-visible:ring-ring/40 flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium outline-none focus-visible:ring-2 [&>svg]:size-3.5",
                        ok !== v
                          ? "hover:bg-muted"
                          : v
                            ? "border-success/50 bg-success/10 text-success"
                            : "border-destructive/50 bg-destructive/10 text-destructive",
                      )}
                    >
                      {v ? <Check /> : <X />}
                      {t(v ? "cl.right" : "cl.wrong")}
                    </button>
                  ))}
                </fieldset>
              </div>
              {ok === false && (
                <textarea
                  // biome-ignore lint/a11y/noAutofocus: the user has just said that it is wrong
                  autoFocus
                  rows={2}
                  value={note}
                  maxLength={2000}
                  onChange={(e) => set(k.id, { note: e.target.value })}
                  placeholder={t("cl.wrongPh")}
                  aria-label={t("cl.wrongPh")}
                  className={cn(field, "py-2 sm:ml-10 sm:w-[calc(100%-2.5rem)]")}
                />
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy || !ready} onClick={send}>
          {busy ? <Loader2 className="animate-spin" /> : wrong.length ? <Undo2 /> : <Check />}
          {t(wrong.length ? "cl.sendBack" : "cl.allRight")}
        </Button>
        {!answered && <p className="text-muted-foreground text-xs">{t("cl.answerAll")}</p>}
      </div>
    </Card>
  );
}

/* ---------- into the main branch ---------- */

function Merge({
  intent,
  view,
  c,
  onChanged,
}: {
  intent: IntentView;
  view: BuildView;
  c: ClosingRecord;
  onChanged: Changed;
}) {
  const { ways } = view.closing;
  const [modes, setModes] = useState<Record<string, MergeMode>>({});
  const [push, setPush] = useState(false);
  const { busy, run } = useWrite(onChanged);
  const modeOf = (w: MergeWay) => modes[w.name] ?? c.merges.find((m) => m.repo === w.repo)?.mode ?? w.modes[0]!;
  const of = (w: MergeWay) => c.merges.find((m) => m.repo === w.repo);
  const left = ways.filter((w) => of(w)?.state !== "done");
  const open = left.some((w) => of(w)?.state === "open");
  const mr = left.some((w) => modeOf(w) === "mr" && of(w)?.state !== "open");
  const local = left.some((w) => modeOf(w) === "local" || of(w)?.state === "open");
  const stuck = left.find((w) => modeOf(w) === "local" && w.problem);
  const canPush = left.some((w) => modeOf(w) === "local" && w.remote);
  return (
    <Card tone="warning">
      <div>
        <h2 className="text-base font-semibold">{t("cl.merge")}</h2>
        <p className="text-muted-foreground mt-1 text-sm leading-relaxed">{t("cl.mergeHint")}</p>
      </div>
      <ul className="bg-background divide-y rounded-xl border text-sm">
        {ways.map((w) => {
          const m = of(w);
          const mode = modeOf(w);
          return (
            <li key={w.repo} className="space-y-1.5 px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="font-medium">{w.name}</span>{" "}
                  <span className="text-muted-foreground text-xs">{t("cl.into", { branch: w.into })}</span>
                </span>
                {m?.state === "done" ? (
                  <span className="text-success flex items-center gap-1.5 text-xs font-medium">
                    <Check className="size-3.5" />
                    {t(m.pushed ? "cl.mergedPushed" : "cl.merged")}
                  </span>
                ) : m?.state === "open" && m.url ? (
                  <a
                    href={m.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary flex items-center gap-1.5 text-xs font-medium underline-offset-2 hover:underline"
                  >
                    <GitPullRequest className="size-3.5" />
                    {t("cl.opened")}
                    <ExternalLink className="size-3" />
                  </a>
                ) : w.modes.length > 1 ? (
                  <Select
                    value={mode}
                    ariaLabel={t("cl.how")}
                    menuWidth={300}
                    onChange={(v) => setModes((all) => ({ ...all, [w.name]: v as MergeMode }))}
                    options={w.modes.map((x) => ({ value: x, label: t(`cl.mode.${x}`) }))}
                    triggerClassName="h-8"
                  />
                ) : (
                  <span className="text-muted-foreground text-xs">{t(`cl.mode.${mode}`)}</span>
                )}
              </div>
              {m?.error && m.state !== "done" && (
                <p className="text-destructive text-xs [overflow-wrap:anywhere]">
                  {m.error === "closed" ? t("cl.closed") : m.error}
                </p>
              )}
              {mode === "local" && w.problem && m?.state !== "done" && (
                <p className="text-warning text-xs">{t("cl.busy", { path: w.problem, branch: w.into })}</p>
              )}
            </li>
          );
        })}
      </ul>
      {canPush && (
        <label className="flex cursor-pointer items-center gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={push}
            onChange={(e) => setPush(e.target.checked)}
            className="accent-primary size-4"
          />
          {t("cl.push")}
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || !!stuck}
          onClick={() =>
            run(() =>
              call("construction.merge", {
                ...which(intent),
                push,
                modes: Object.fromEntries(ways.map((w) => [w.name, modeOf(w)])),
              }),
            )
          }
        >
          {busy ? <Loader2 className="animate-spin" /> : mr && !local ? <GitPullRequest /> : <GitMerge />}
          {t(!mr ? "cl.mergeButton" : local ? "cl.bothButton" : "cl.openButton")}
        </Button>
        {open && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run(() => call("construction.refresh", { ...which(intent) }))}
          >
            <RefreshCw />
            {t("cl.refresh")}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => run(() => call("construction.start", { ...which(intent) }))}
        >
          {t("cl.recheck")}
        </Button>
      </div>
    </Card>
  );
}

/* ---------- it stopped ---------- */

function Stuck({ intent, c, onChanged }: { intent: IntentView; c: ClosingRecord; onChanged: Changed }) {
  const [asking, setAsking] = useState(false);
  const { busy, run } = useWrite(onChanged);
  const { why, detail } = c.block!;
  const failed = why === "failed";
  return (
    <div className="border-destructive/40 bg-card space-y-3 rounded-xl border p-5 text-sm">
      <div>
        <h2 className="text-base font-semibold">{t(failed ? "cl.stuck" : `bd.why.${why}`)}</h2>
        <p className="text-muted-foreground mt-1 leading-relaxed">
          {t(failed ? "cl.stuckHint" : `bd.whyHint.${why}`, { stage: stageName(intent, "spec") })}
        </p>
      </div>
      {detail && <Output text={detail} />}
      {asking ? (
        <Ask
          label={t("bd.sendGo")}
          placeholder={t("bd.tellPh")}
          busy={busy}
          onSend={(text) => run(() => call("construction.start", { ...which(intent), text }))}
          onClose={() => setAsking(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => run(() => call("construction.start", { ...which(intent) }))}>
            {t(failed ? "cl.fixAgain" : "bd.again")}
          </Button>
          {failed && (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
                {t("cl.fixWith")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => run(() => call("construction.start", { ...which(intent), accept: true }))}
              >
                {t("cl.accept")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
