"use client";
/* An intent's stages: the line on top of its page, which is also how to go through them, and what each one that is not
   the current shows: what was decided in it, only to read. */
import { t } from "@forge/shared";
import { ArrowRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type Criterion,
  canRetype,
  type Fact,
  type IntentView,
  type Round,
  reviewing,
  type StageId,
  type StageView,
} from "../src/flow/types.ts";
import { type Arc, Arcs, useWidth } from "./flow-arcs";
import { Construction } from "./intent-build";
import { IntentDocument } from "./intent-document";
import { Answers, Facts } from "./intent-interview";
import { WorkPlan } from "./intent-plan";
import { ago, ChangeType, PANEL, PROFILE_ICON, Row, STATE_CLS, STATE_ICON } from "./intents";
import { viaName } from "./made-by";
import { stageName } from "./stage-name";

const read = () => new URLSearchParams(location.search).get("stage");

const placeOf = (i: IntentView) => i.stages.findIndex((s) => s.id === i.stage.id);

/* the stage on screen, kept in the address (?stage=triage) so that "back" and a link work. None: the current one, also
   when the intent moves on. */
export function useStage(intent: IntentView | undefined): [StageView | null, (id: StageId) => void] {
  const [asked, setAsked] = useState(read);
  const ref = intent?.ref;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another intent came with its own address
  useEffect(() => {
    setAsked(read());
    const back = () => setAsked(read());
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [ref]);
  const current = intent?.stage.id;
  const pick = useCallback(
    (id: StageId) => {
      const to = id === current ? null : id;
      if (to === read()) return;
      history.pushState(null, "", `${location.pathname}${to ? `?stage=${to}` : ""}`);
      setAsked(to);
    },
    [current],
  );
  if (!intent) return [null, pick];
  /* one not reached has nothing to show */
  const at = intent.stages.findIndex((s) => s.id === asked);
  return [at >= 0 && at < placeOf(intent) ? intent.stages[at]! : intent.stage, pick];
}

/* the line is not one way: what the construction or the closing shows can send it back */
function stageWays(i: IntentView): Arc[] {
  const at = (id: StageId) => i.stages.findIndex((s) => s.id === id);
  const [ask, spec, build, close] = [at("interview"), at("spec"), at("construction"), at("closing")];
  const rounds: Arc[] = ask < 0 ? [] : [{ id: "rounds", from: ask, to: ask, label: t("fw.rounds") }];
  if (spec < 0 || build < 0 || close < 0) return rounds;
  const fixes = i.construction?.fixes?.length ?? 0;
  return [
    ...rounds,
    {
      id: "spec",
      from: build,
      to: spec,
      label: t("fw.notHold"),
      times: i.construction && i.stage.id === "spec" ? 1 : 0,
    },
    { id: "fix", from: close, to: build, label: t("fw.closingWrong"), times: fixes, live: false },
  ];
}

/* Where the intent is, in its header and only there: the first stage starts where the title does, the last one ends
   where the page does. The current one says its state, and so does the one on screen, marked with a ring. */
export function Stages({
  intent,
  shown,
  onPick,
}: {
  intent: IntentView;
  shown: StageView;
  onPick: (id: StageId) => void;
}) {
  const { stage, stages } = intent;
  const few = stages.length < 4;
  const reached = placeOf(intent);
  const [box, width] = useWidth();
  const line = useRef<HTMLOListElement>(null);
  /* the stages are as wide as their names let them be: where each circle is, as drawn */
  const [xs, setXs] = useState<number[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the width or the stages change
  useLayoutEffect(() => {
    const left = line.current?.getBoundingClientRect().left ?? 0;
    setXs(
      [...(line.current?.querySelectorAll("[data-dot]") ?? [])].map((d) => {
        const b = d.getBoundingClientRect();
        return b.left + b.width / 2 - left;
      }),
    );
  }, [width, stages.length, intent.profile]);
  const ways = stageWays(intent);
  return (
    <nav ref={box} aria-label={t("in.stages")} className="@container">
      <ol ref={line} className={cn("flex", few && "max-w-md")}>
        {stages.map((s, i) => {
          /* while agents have the document, it is not the user's turn */
          const at = s.id === stage.id && reviewing(intent) ? "running" : s.state;
          const Icon = STATE_ICON[at];
          const last = i === stages.length - 1;
          const current = intent.status === "active" && s.id === stage.id;
          const on = s.id === shown.id;
          const state = t(
            at !== s.state ? "in.state.reviewing" : s.available ? `in.state.${s.state}` : "in.notAvailable",
          );
          return (
            <li key={s.id} className={cn("min-w-0", last ? "flex-none" : "flex-1")}>
              <button
                type="button"
                onClick={() => onPick(s.id)}
                disabled={i > reached}
                aria-current={current ? "step" : undefined}
                aria-pressed={on}
                title={`${stageName(intent, s.id)}: ${state}`}
                className="group focus-visible:ring-ring/40 block w-full cursor-pointer rounded-lg disabled:cursor-default text-left outline-none focus-visible:ring-3"
              >
                <span className="flex items-center">
                  <span
                    data-dot
                    className={cn(
                      "bg-card grid size-7 shrink-0 place-items-center rounded-full border transition-shadow [&>svg]:size-3.5",
                      STATE_CLS[at],
                      !s.available && "border-dashed",
                      !s.available && !current && "opacity-60",
                      current && s.state === "pending" && "border-primary text-primary",
                      on
                        ? "ring-primary/25 ring-4"
                        : "group-enabled:group-hover:ring-muted group-enabled:group-hover:ring-4",
                    )}
                  >
                    <Icon />
                  </span>
                  {!last && (
                    <span
                      aria-hidden
                      className={cn("mx-2.5 h-px flex-1", s.state === "done" ? "bg-success/50" : "bg-border")}
                    />
                  )}
                </span>
                <span
                  className={cn(
                    "mt-2 block text-xs whitespace-nowrap @2xl:text-sm",
                    on ? "font-semibold" : "font-medium",
                    !on && !current && s.state !== "done" && "text-muted-foreground",
                    /* no room for every name: the others keep theirs for the pointer and the screen reader */
                    !on && !few && "@max-[30rem]:sr-only",
                  )}
                >
                  {stageName(intent, s.id)}
                </span>
                <span
                  className={cn(
                    "block text-xs whitespace-nowrap",
                    s.available && at === "waiting" ? "text-warning" : "text-muted-foreground",
                    !on && !current && "sr-only",
                    !on && !few && "@max-[30rem]:sr-only",
                  )}
                >
                  {state}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {xs.length === stages.length && (
        <div className="mt-1.5">
          <Arcs side="bottom" arcs={ways} xs={xs} width={width} labels={width >= 640} on="bg-background" />
        </div>
      )}
    </nav>
  );
}

/* What was asked belongs to the stage that asked. Questions of a split that was given up go to the stage that took its
   place. */
export function ofStage(intent: IntentView, id: StageId, rounds: Round[], facts: Fact[]) {
  const has = (x: StageId) => intent.stages.some((s) => s.id === x);
  const after = intent.stages.find((s) => s.id !== "triage")?.id;
  return {
    rounds: rounds.filter((r) => (has(r.stage) ? r.stage : after) === id),
    facts: facts.filter((f) => (f.stage && has(f.stage) ? f.stage : after) === id),
  };
}

/* a stage the intent has been through */
export function StageRecord({
  intent,
  stage,
  rounds,
  facts,
  criteria,
  tick,
  locale,
  onChanged,
  onCurrent,
}: {
  intent: IntentView;
  stage: StageView;
  rounds: Round[];
  facts: Fact[];
  criteria: Criterion[];
  tick: unknown;
  locale: string;
  onChanged: () => Promise<void>;
  onCurrent: () => void;
}) {
  const own = ofStage(intent, stage.id, rounds, facts);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{stageName(intent, stage.id)}</h2>
          <p className="text-muted-foreground text-sm">
            {t(stage.state === "skipped" ? "st.skipped" : "st.done")}
            {stage.at && ` · ${ago(stage.at, locale)}`}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={onCurrent}>
          {t("st.toCurrent", { stage: stageName(intent) })}
          <ArrowRight />
        </Button>
      </div>
      {stage.reason && <p className="text-sm">{stage.reason}</p>}
      {stage.id === "triage" && <Triaged intent={intent} locale={locale} />}
      {stage.id === "triage" && canRetype({ ...intent, split: !!intent.split }) && intent.status === "active" && (
        <ChangeType intent={intent} onChanged={onChanged} />
      )}
      {(stage.id === "prd" || stage.id === "spec") && (stage.id === "prd" ? intent.requirements : intent.spec) && (
        <IntentDocument
          key={stage.id}
          kind={stage.id}
          intent={intent}
          criteria={criteria}
          tick={tick}
          locale={locale}
          onChanged={onChanged}
        />
      )}
      {stage.id === "plan" && intent.plan && (
        <WorkPlan intent={intent} criteria={criteria} locale={locale} onChanged={onChanged} />
      )}
      {stage.id === "construction" && intent.construction && (
        <Construction intent={intent} criteria={criteria} tick={tick} locale={locale} onChanged={onChanged} />
      )}
      <Answers intent={intent} rounds={own.rounds} onChanged={async () => {}} />
      <Facts facts={own.facts} />
      {!["triage", "prd", "spec", "plan", "construction"].includes(stage.id) &&
        !own.rounds.length &&
        !own.facts.length && <p className="text-muted-foreground text-sm">{t("st.noRecord")}</p>}
    </>
  );
}

/* what the triage decided, and what the agent had suggested */
function Triaged({ intent, locale }: { intent: IntentView; locale: string }) {
  const { profile, type, proposal } = intent;
  const decided = intent.decisions.findLast((d) => d.what === "triage");
  const Icon = profile && PROFILE_ICON[profile];
  return (
    <section className={cn(PANEL, "divide-y text-sm")}>
      {profile && Icon ? (
        <div className="flex items-center gap-3 p-5">
          <span className="bg-primary/15 text-primary grid size-9 shrink-0 place-items-center rounded-lg [&>svg]:size-4">
            <Icon aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="font-semibold">{t(`in.profile.${profile}`)}</p>
            <p className="text-muted-foreground text-xs leading-relaxed">{t(`in.profileHelp.${profile}`)}</p>
          </div>
        </div>
      ) : (
        <p className="p-5 font-semibold">{t("st.choseSplit")}</p>
      )}
      <dl className="space-y-3 p-5">
        <Row label={t("in.titleLabel")}>{intent.title}</Row>
        {type && (
          <Row label={t("in.row.label")}>
            <span className="font-mono text-xs">{type}</span>
          </Row>
        )}
        {decided && (
          <Row label={t("st.decided")}>
            {[decided.who, ago(decided.at, locale)].filter(Boolean).join(" · ")}
            <span className="text-muted-foreground block text-xs">
              {viaName(decided.via)} · {decided.machine}
            </span>
          </Row>
        )}
        {proposal && (
          <Row label={t("st.suggestion")}>
            {proposal.profile !== profile && (
              <span className="block font-medium">{t(`in.profile.${proposal.profile}`)}</span>
            )}
            <span className="leading-relaxed">{proposal.reason}</span>
            <span className="text-muted-foreground block text-xs">{viaName(proposal.via)}</span>
          </Row>
        )}
      </dl>
    </section>
  );
}
