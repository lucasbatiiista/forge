"use client";
import { AlertTriangle, Check, ChevronDown, Loader2, MessageSquare, ScanSearch } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/engine";
import { cn } from "@/lib/utils";
/* What another agent found in a document before the user reads it, and what became of each point. */
import { t } from "@/model/i18n";
import type { DocKind, Finding, IntentView, ReviewView } from "@/model/intents";
import { named, which } from "@/model/intents";
import { useLiveAgent } from "./intent-agent";
import { type Changed, useWrite } from "./intent-split";
import { ago } from "./intents";
import { viaName } from "./made-by";

const plain = (s: string) => s.replaceAll("`", "");
const time = (s: number) => (s < 60 ? t("rv.seconds", { n: s }) : t("rv.minutes", { n: Math.round(s / 60) }));
const WHY = ["not-signed-in", "not-installed", "bad-answer", "interrupted"];

/* "2 corrected, 1 kept"; what nobody has answered counts too */
function outcomes(of: Finding[], settled: boolean): string {
  const count = (s: string | undefined) => of.filter((f) => f.outcome?.state === s).length;
  return (
    [
      ["fixed", count("fixed")],
      ["kept", count("kept")],
      [settled ? "noAnswer" : "open", count(undefined)],
    ] as const
  )
    .flatMap(([k, n]) => (n ? [t(`rv.${k}${n === 1 ? "One" : ""}`, { n })] : []))
    .join(", ");
}

export function DocumentReview({
  intent,
  kind,
  review,
  locale,
  onChanged,
}: {
  intent: IntentView;
  kind: DocKind;
  review: ReviewView;
  locale: string;
  onChanged: Changed;
}) {
  const live = useLiveAgent();
  const { busy, run } = useWrite(onChanged);
  const { last, state } = review;
  const [open, setOpen] = useState(false);
  const waits = intent.status === "active" && intent.stage.waitingFor === kind;
  const going = state === "running" || state === "answering";
  /* nobody read it, and it is too late to ask */
  if (!last && !waits && !going) return null;
  /* the card above says it, with the button to stop */
  if (live?.view.review?.doc === kind) return null;
  const ask = (label: string) => (
    <Button
      size="sm"
      variant="outline"
      disabled={busy || live?.running}
      onClick={() => run(() => call("review.run", { ...which(intent), document: named(kind) }))}
    >
      {busy ? <Loader2 className="animate-spin" /> : <ScanSearch />}
      {label}
    </Button>
  );
  const failed = state === "failed" || state === "stopped";
  const found = last?.findings ?? [];
  return (
    <section aria-label={t("rv.title")} className="border-t px-5 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <p className="flex items-center gap-2 font-medium">
            {going ? (
              <Loader2 className="text-info size-4 shrink-0 animate-spin" />
            ) : failed ? (
              <AlertTriangle className="text-warning size-4 shrink-0" />
            ) : last ? (
              <Check className="text-success size-4 shrink-0" />
            ) : (
              <ScanSearch className="text-muted-foreground size-4 shrink-0" />
            )}
            {going
              ? t(state === "running" ? "rv.running" : "rv.answering", { agent: viaName(review.agent ?? "") })
              : failed
                ? t(state === "stopped" ? "rv.stopped" : "rv.failed")
                : last
                  ? found.length
                    ? t(found.length === 1 ? "rv.foundOne" : "rv.found", { n: found.length })
                    : t("rv.clean")
                  : t("rv.none")}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {going
              ? t(state === "running" ? "rv.runningHint" : "rv.answeringHint")
              : failed
                ? state === "failed" && review.failure
                  ? WHY.includes(review.failure)
                    ? t(`rv.why.${review.failure}`, { agent: viaName(review.agent ?? "") })
                    : review.failure
                  : t("rv.stoppedHint")
                : last
                  ? [
                      found.length ? outcomes(found, !review.open) : null,
                      viaName(last.agent),
                      t("rq.version", { n: last.version }),
                      time(last.seconds),
                      ago(last.at, locale),
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : t("rv.noneHint")}
          </p>
        </div>
        {found.length > 0 && !going && (
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t(open ? "rv.hide" : failed ? "rv.seeLast" : "rv.see")}
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
          </Button>
        )}
        {waits && !going && ask(t(failed ? "rv.retry" : last ? "rv.again" : "rv.ask"))}
      </div>
      {open && !going && (
        <ol className="mt-4 divide-y border-t">
          {found.map((f) => (
            <FindingRow key={f.id} finding={f} settled={!review.open} />
          ))}
        </ol>
      )}
    </section>
  );
}

function FindingRow({ finding: f, settled }: { finding: Finding; settled: boolean }) {
  const { outcome } = f;
  return (
    <li className="space-y-2 py-4 last:pb-0">
      <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
        {f.serious && <span className="text-warning font-medium">{t("rv.serious")}</span>}
        {f.section > 0 && <span>{t("rv.section", { n: f.section })}</span>}
      </p>
      <p className="leading-relaxed">{plain(f.problem)}</p>
      {f.evidence && (
        <p className="text-muted-foreground text-xs leading-relaxed [overflow-wrap:anywhere]">{plain(f.evidence)}</p>
      )}
      <p className="flex items-start gap-2">
        {outcome?.state === "fixed" ? (
          <Check className="text-success mt-0.5 size-4 shrink-0" />
        ) : (
          <MessageSquare className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        )}
        <span className="min-w-0">
          <span className="font-medium">
            {outcome
              ? outcome.state === "fixed"
                ? t("rv.fixedIn", { n: outcome.version ?? 0 })
                : t("rv.keptAs")
              : t(settled ? "rv.unanswered" : "rv.suggestion")}
          </span>{" "}
          {plain(outcome?.note ?? f.suggestion)}
        </span>
      </p>
    </li>
  );
}
