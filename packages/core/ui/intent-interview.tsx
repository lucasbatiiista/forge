"use client";
/* The agent's questions in rounds, what was answered, and the facts it found: the interview, and the questions before
   a large idea is split. */
import { t } from "@forge/shared";
import { Check, Loader2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Fact, IntentView, Question, Round } from "../src/flow/types.ts";
import { base, type Changed, field, useWrite } from "./intent-split";
import { Block, Card, InChat, PANEL, viaName } from "./intents";
import { api } from "./tasks";

/* what is picked for one question: one of the answers, their own, out of this intent, or not decided yet */
type Given = { answer?: string; own?: boolean; out?: boolean; later?: boolean };
const isGiven = (g: Given | undefined) => !!(g?.out || g?.later || g?.answer?.trim());
const answerOf = (id: string, g: Given) =>
  g.out ? { id, out_of_scope: true } : g.later ? { id, unspecified: true } : { id, answer: g.answer };

export function Questions({ intent, rounds, onChanged }: { intent: IntentView; rounds: Round[]; onChanged: Changed }) {
  const asked = rounds.filter((r) => r.stage === intent.stage.id);
  const open = asked.flatMap((r) => r.questions).filter((q) => q.state === "open");
  const interview = intent.stage.id === "interview";
  const [given, setGiven] = useState<Record<string, Given>>({});
  const { busy, run } = useWrite(onChanged);
  const ready = open.filter((q) => isGiven(given[q.id]));
  const send = (body: unknown) => run(() => api(`${base(intent)}/answers`, "POST", body), t("sp.answeredToast"));
  return (
    <Card tone="warning">
      <div>
        <h2 className="text-base font-semibold">
          {!interview
            ? t("sp.questions")
            : asked.length > 1
              ? t("iv.questionsN", { n: asked.length })
              : t("iv.questions")}
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          {t(interview ? "iv.questionsHint" : "sp.questionsHint", { agent: viaName(rounds.at(-1)?.via ?? "") })}
        </p>
      </div>
      <ol className="space-y-6">
        {open.map((q, n) => (
          <li key={q.id}>
            <QuestionField
              q={q}
              place={open.length > 1 ? `${n + 1}/${open.length}` : undefined}
              value={given[q.id] ?? {}}
              onChange={(v) => setGiven((all) => ({ ...all, [q.id]: v }))}
            />
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={busy || !ready.length}
          onClick={() => send({ answers: ready.map((q) => answerOf(q.id, given[q.id]!)) })}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
          {ready.length && ready.length < open.length
            ? t("sp.sendSome", { n: ready.length, total: open.length })
            : t("sp.send")}
        </Button>
        {!ready.length && (
          <Button variant="outline" disabled={busy} onClick={() => send({ all_recommended: true })}>
            {t("sp.allRecommended")}
          </Button>
        )}
      </div>
      <InChat intent={intent} />
    </Card>
  );
}

function Choice({
  name,
  on,
  onPick,
  children,
}: {
  name: string;
  on: boolean;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "has-[:focus-visible]:ring-ring/40 flex cursor-pointer items-start gap-3 px-3 py-1.5 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset",
        on ? "bg-primary/10" : "hover:bg-muted/60",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={on}
        onChange={onPick}
        className="accent-primary mt-0.5 size-4 shrink-0 cursor-pointer outline-none"
      />
      {children}
    </label>
  );
}

function QuestionField({
  q,
  place,
  value,
  onChange,
}: {
  q: Question;
  place?: string; // "2/6"
  value: Given;
  onChange: (v: Given) => void;
}) {
  const options = [q.recommended, ...(q.options ?? []).filter((o) => o !== q.recommended)];
  const name = `question-${q.id}`;
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">
        {place && <span className="text-muted-foreground mr-2 font-normal tabular-nums">{place}</span>}
        {q.text}
      </legend>
      <div className="bg-background divide-y overflow-hidden rounded-xl border">
        {options.map((o) => {
          const on = !value.own && value.answer === o;
          return (
            <Choice key={o} name={name} on={on} onPick={() => onChange({ answer: o })}>
              <span className="min-w-0 flex-1">
                {o}
                {o === q.recommended && (
                  <span className="text-muted-foreground block text-xs">
                    {t("sp.recommended")}
                    {q.why ? ` · ${q.why}` : ""}
                  </span>
                )}
              </span>
            </Choice>
          );
        })}
        {/* the ways out, the same on every question, on one line */}
        <div className="flex flex-wrap items-center">
          <Choice name={name} on={!!value.own} onPick={() => onChange({ own: true, answer: "" })}>
            {t("sp.other")}
          </Choice>
          <Choice name={name} on={!!value.out} onPick={() => onChange({ out: true })}>
            {t("sp.notNow")}
          </Choice>
          <Choice name={name} on={!!value.later} onPick={() => onChange({ later: true })}>
            {t("iv.later")}
          </Choice>
        </div>
        {value.own && (
          <div className="p-2">
            <textarea
              autoFocus
              rows={2}
              value={value.answer ?? ""}
              aria-label={q.text}
              onChange={(e) => onChange({ own: true, answer: e.target.value })}
              className={cn(field, "py-2")}
            />
          </div>
        )}
      </div>
    </fieldset>
  );
}

/* what was asked and answered, once there is something. An answer can change while its stage is open. */
export function Answers({ intent, rounds, onChanged }: { intent: IntentView; rounds: Round[]; onChanged: Changed }) {
  const settled = rounds.flatMap((r) =>
    r.questions
      .filter((q) => q.state !== "open")
      .map((q) => ({
        q,
        canChange:
          intent.status === "active" &&
          r.stage === intent.stage.id &&
          intent.stage.state !== "done" &&
          /* a list already proposed came from these answers: it is the list that changes now */
          intent.stage.waitingFor !== "split",
      })),
  );
  if (!settled.length) return null;
  return (
    <Block title={t("sp.answers")}>
      <ul className={cn(PANEL, "divide-y text-sm")}>
        {settled.map(({ q, canChange }) => (
          <Settled key={q.id} intent={intent} q={q} canChange={canChange} onChanged={onChanged} />
        ))}
      </ul>
    </Block>
  );
}

function Settled({
  intent,
  q,
  canChange,
  onChanged,
}: {
  intent: IntentView;
  q: Question;
  canChange: boolean;
  onChanged: Changed;
}) {
  const [edit, setEdit] = useState<Given | null>(null);
  const { busy, run } = useWrite(onChanged);
  const now: Given =
    q.state === "out-of-scope"
      ? { out: true }
      : q.state === "unspecified"
        ? { later: true }
        : { answer: q.answer, own: q.answer !== q.recommended && !q.options?.includes(q.answer ?? "") };
  if (edit && canChange)
    return (
      <li className="space-y-3 px-5 py-4">
        <QuestionField q={q} value={edit} onChange={setEdit} />
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy || !isGiven(edit)}
            onClick={() =>
              run(async () => {
                await api(`${base(intent)}/answers`, "POST", { answers: [answerOf(q.id, edit)] });
                setEdit(null);
              }, t("iv.changedToast"))
            }
          >
            {busy ? <Loader2 className="animate-spin" /> : <Check />}
            {t("iv.save")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEdit(null)}>
            {t("iv.cancel")}
          </Button>
        </div>
      </li>
    );
  return (
    <li className="flex items-start gap-3 px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground">{q.text}</p>
        {q.state === "answered" ? (
          <p className="mt-0.5 font-medium whitespace-pre-wrap">{q.answer}</p>
        ) : (
          <p className="text-muted-foreground mt-0.5 italic">
            {t(q.state === "unspecified" ? "iv.isLater" : "iv.isOut")}
          </p>
        )}
      </div>
      {canChange && (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground -my-1 -mr-2"
          aria-label={t("iv.changeOf", { question: q.text })}
          onClick={() => setEdit(now)}
        >
          {t("iv.change")}
        </Button>
      )}
    </li>
  );
}

/* what the agent found out by itself, each with where it saw it */
export function Facts({ facts }: { facts: Fact[] }) {
  if (!facts.length) return null;
  return (
    <Block title={t("iv.facts")}>
      <ul className={cn(PANEL, "divide-y text-sm")}>
        {facts.map((f) => (
          <li key={f.id} className="px-5 py-3.5">
            <p>{f.text}</p>
            <p className="text-muted-foreground mt-0.5 text-xs break-words">
              {f.source === "origin" ? (
                t("iv.fromOrigin")
              ) : /^https?:\/\//i.test(f.source) ? (
                <a
                  href={f.source}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-primary underline underline-offset-2"
                >
                  {f.source}
                </a>
              ) : (
                <span className="font-mono">{f.source}</span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </Block>
  );
}
