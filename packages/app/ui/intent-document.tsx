"use client";
import { ArrowDown, Check, Loader2, MessageSquareWarning, Pencil } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { call } from "@/lib/engine";
import { useLive } from "@/lib/live";
import { cn } from "@/lib/utils";
/* A document of an intent on its page, the requirements or the Spec: the text of a version, what changed since the one
   before, and the user's part: approving the version on screen, asking for changes, or editing it. */
import { t } from "@/model/i18n";
import {
  type Criterion,
  type Decision,
  type DocKind,
  type DocRead,
  type DocView,
  type IntentView,
  inReview,
  isShort,
  named,
  OUTSIDE,
  which,
} from "@/model/intents";
import { checkPrd, checkShort, checkSpec, type DiffLine, type DocProblem } from "@/model/prd-text";
import { DocumentReview } from "./intent-review";
import { type Changed, field, useWrite } from "./intent-split";
import { ago, InChat, PANEL } from "./intents";
import { viaName } from "./made-by";
import { RichEditor } from "./rich-editor";
import { stageName } from "./stage-name";

/* the page already has the intent's title */
const withoutTitle = (text: string) => text.replace(/^\s*# .*\n+/, "");
const maker = (via: string) => (via === OUTSIDE ? t("rq.byHand") : viaName(via));

/* what the user asked to change in a version */
const askedIn = (i: IntentView, kind: DocKind, version: number): Decision | undefined =>
  i.decisions.findLast((d) => d.what === kind && d.verdict === "changes" && d.version === version);

const docOf = (i: IntentView, kind: DocKind): DocView | null => (kind === "prd" ? i.requirements : i.spec);
/* the words that name the document: "rq" for the requirements, "sc" for the Spec */
/* the words of each document: requirements, Spec, diagnosis or mini-spec */
export const docKey = (i: IntentView, kind: DocKind, key: string) =>
  `${kind === "prd" ? "rq" : !isShort(i.profile) ? "sc" : i.profile === "bugfix" ? "dg" : "ms"}.${key}`;
const say = (i: IntentView, kind: DocKind, key: string, values?: Record<string, string | number>) =>
  t(docKey(i, kind, key), values);

/* The version on screen stays until the user picks another: what they approve is what they read. */
export function IntentDocument({
  intent,
  kind,
  criteria,
  tick,
  locale,
  onChanged,
  title,
}: {
  intent: IntentView;
  kind: DocKind;
  criteria: Criterion[]; // of the requirements, which a Spec answers to
  tick: unknown;
  locale: string;
  onChanged: Changed;
  title?: boolean; // the stage's record has its own
}) {
  const doc = docOf(intent, kind)!;
  const [version, setVersion] = useState(doc.version);
  const [changes, setChanges] = useState(!!askedIn(intent, kind, doc.version - 1));
  const [act, setAct] = useState<"edit" | "ask" | null>(null);
  const before = version > 1 ? version - 1 : null;
  const { data } = useLive(
    doc.missing ? null : "intent.document",
    { ...which(intent), document: named(kind), version, ...(before ? { compare: before } : {}) },
    tick,
  );
  const see = (n: number) => {
    setVersion(n);
    setChanges(n > 1 && !!askedIn(intent, kind, n - 1));
    setAct(null);
  };
  /* what answers their own request comes up by itself; any other new version only says it is there */
  const [known, setKnown] = useState(doc.version);
  if (known !== doc.version) {
    setKnown(doc.version);
    if (version === known && !act && askedIn(intent, kind, known)) see(doc.version);
  }
  const latest = version === doc.version;
  const waiting = intent.stage.waitingFor === kind;
  const inHands = inReview(doc); // of the agents: the text is about to change
  /* a diagnosis asks for no approval: it is settled when it is there, and can still be changed */
  const settled = !!doc.approved || intent.stages.find((s) => s.id === kind)?.state === "done";
  const closed = intent.stage.id === "closing" && intent.stage.state === "done";
  const canAct = latest && !inHands && intent.status === "active" && (waiting || settled) && !closed && !doc.missing;
  const made = doc.versions.find((v) => v.version === version);
  const asked = askedIn(intent, kind, version);
  const answered = before ? askedIn(intent, kind, before) : undefined;
  return (
    <section className={cn(PANEL, waiting && !inHands && "border-warning/50")}>
      <header className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1 basis-64">
            {title && <h2 className="text-base font-semibold">{stageName(intent, kind)}</h2>}
            {waiting && !inHands && !doc.missing && (
              <p className="text-muted-foreground mt-1 text-sm">{say(intent, kind, "hint")}</p>
            )}
            {doc.approved && latest && (
              <p className="flex items-center gap-2 text-sm">
                <Check className="text-success size-4 shrink-0" />
                <span>
                  {t("rq.approved", {
                    who: doc.approved.who || viaName(doc.approved.via),
                    when: ago(doc.approved.at, locale),
                    via: viaName(doc.approved.via),
                  })}
                </span>
              </p>
            )}
          </div>
        </div>
        {!act && !doc.missing && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {doc.versions.length > 1 ? (
              <Select
                className="w-60"
                ariaLabel={t("rq.versions")}
                value={String(version)}
                onChange={(v) => see(Number(v))}
                options={doc.versions
                  .map((v) => ({
                    value: String(v.version),
                    label: `${t("rq.version", { n: v.version })} · ${maker(v.via)}`,
                  }))
                  .reverse()}
              />
            ) : (
              made && (
                <p className="text-muted-foreground text-xs">
                  {t("rq.version", { n: version })} · {maker(made.via)} · {ago(made.at, locale)}
                </p>
              )
            )}
            {before && (
              <div className="bg-muted flex rounded-lg p-0.5" role="group" aria-label={t("rq.view")}>
                {[false, true].map((c) => (
                  <button
                    key={String(c)}
                    type="button"
                    aria-pressed={changes === c}
                    onClick={() => setChanges(c)}
                    className={cn(
                      "focus-visible:ring-ring/40 rounded-md px-3 py-1 text-xs font-medium outline-none focus-visible:ring-3",
                      changes === c ? "bg-card shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(c ? "rq.changes" : "rq.document")}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {!latest && (
          <Notice action={t("rq.seeVersion", { n: doc.version })} onAction={() => see(doc.version)}>
            {act === "edit" ? t("rq.newerEditing") : t("rq.older", { n: version, latest: doc.version })}
          </Notice>
        )}
        {!act && made?.requirements && (
          <p className="text-muted-foreground text-xs">{t("sc.from", { n: made.requirements })}</p>
        )}
        {!act && (asked || answered || made?.note) && (
          <dl className="space-y-3 text-sm">
            {answered && <Said label={t("rq.youAsked")}>{answered.comment}</Said>}
            {made?.note && <Said label={t("rq.whatChanged")}>{made.note}</Said>}
            {asked && <Said label={t("rq.askedHere")}>{asked.comment}</Said>}
          </dl>
        )}
      </header>
      {!act && !doc.missing && !(kind === "spec" && isShort(intent.profile)) && (
        <DocumentReview intent={intent} kind={kind} review={doc.review} locale={locale} onChanged={onChanged} />
      )}
      {doc.missing && (
        <div className="border-t px-5 py-6">
          <MissingText intent={intent} doc={doc} />
        </div>
      )}
      {!doc.missing && data === null && (
        <p className="text-muted-foreground border-t px-5 py-6 text-sm">{t("rq.noVersion")}</p>
      )}
      {data && act === "edit" ? (
        <EditText
          intent={intent}
          kind={kind}
          criteria={criteria}
          from={data}
          latest={latest}
          approved={settled}
          onChanged={onChanged}
          onSaved={(n) => {
            setVersion(n);
            setChanges(false);
            setAct(null);
          }}
          onCancel={() => setAct(null)}
        />
      ) : (
        data && (
          <>
            {data.problems.length > 0 && (
              <div className="px-5 pb-5">
                <Problems of={data.problems} intro={t("rq.problemsOutside")} />
              </div>
            )}
            <div className="border-t px-5 py-6">
              {changes && data.changes ? (
                <Changes key={`${data.compare}-${data.version}`} lines={data.changes} />
              ) : (
                <RichEditor readOnly imagesAsLinks className="forge-doc" value={withoutTitle(data.text)} />
              )}
            </div>
            {canAct && (
              <Decide
                intent={intent}
                kind={kind}
                shown={data}
                approved={settled}
                asking={act === "ask"}
                onAsk={(on) => setAct(on ? "ask" : null)}
                onEdit={() => setAct("edit")}
                onChanged={onChanged}
              />
            )}
          </>
        )
      )}
    </section>
  );
}

/* the text is in a repo, and not here: why, and what to do */
export function MissingText({ intent, doc }: { intent: IntentView; doc: DocView }) {
  if (!doc.missing || !doc.location) return null;
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">{t("rq.missing")}</p>
      <p className="text-muted-foreground">
        {t(doc.missing.why === "repo" ? "rq.missingRepo" : "rq.missingHow", {
          machine: doc.missing.machine,
          repo: doc.location.name,
        })}
      </p>
      {doc.missing.why === "commit" ? (
        <code className="block text-xs [overflow-wrap:anywhere]">{doc.location.branch}</code>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            window.dispatchEvent(new CustomEvent("forge:navigate", { detail: `/projects/${intent.project}/settings` }))
          }
        >
          {t("rq.openSettings")}
        </Button>
      )}
    </div>
  );
}

function Said({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-l-2 pl-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

function Notice({ children, action, onAction }: { children: ReactNode; action: string; onAction: () => void }) {
  return (
    <div className="border-info/40 bg-info/10 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
      <p className="min-w-0 flex-1 basis-56">{children}</p>
      <Button size="sm" variant="outline" onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}

/* something was already made from it, and goes back with it */
const dropsMore = (i: IntentView, kind: DocKind) => (kind === "prd" ? !!i.spec : !!i.plan && !isShort(i.profile));

/* always at hand under a long text */
function Decide({
  intent,
  kind,
  shown,
  approved,
  asking,
  onAsk,
  onEdit,
  onChanged,
}: {
  intent: IntentView;
  kind: DocKind;
  shown: DocRead;
  approved: boolean;
  asking: boolean;
  onAsk: (on: boolean) => void;
  onEdit: () => void;
  onChanged: Changed;
}) {
  const [comment, setComment] = useState("");
  const { busy, run } = useWrite(onChanged);
  const decide = (body: object, done: string) =>
    run(async () => {
      await call("intent.decide", { ...which(intent), what: kind, version: shown.version, hash: shown.hash, ...body });
      onAsk(false);
      setComment("");
      /* what comes next is at the top of the page */
      document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" });
    }, done);
  return (
    <footer className="bg-card sticky bottom-0 z-10 space-y-3 rounded-b-xl border-t px-5 py-4">
      {asking && (
        <label className="block space-y-2.5 text-sm">
          <span className="font-medium">{t("rq.askLabel")}</span>
          <textarea
            // biome-ignore lint/a11y/noAutofocus: opened by the user's own click
            autoFocus
            rows={4}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={say(intent, kind, "askPlaceholder")}
            className={cn(field, "resize-y py-2")}
          />
          {approved && (
            <span className="text-muted-foreground block text-xs">
              {say(intent, kind, dropsMore(intent, kind) ? "dropsMore" : "dropsApproval")}
            </span>
          )}
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {asking ? (
          <>
            <Button
              disabled={busy || !comment.trim()}
              onClick={() => decide({ verdict: "changes", comment }, t("rq.askedToast"))}
            >
              {busy ? <Loader2 className="animate-spin" /> : <MessageSquareWarning />}
              {t("rq.sendAsk")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => onAsk(false)}>
              {t("rq.cancel")}
            </Button>
          </>
        ) : (
          <>
            {!approved && (
              <Button
                disabled={busy || shown.problems.length > 0}
                onClick={() => decide({ verdict: "approved" }, say(intent, kind, "approvedToast"))}
              >
                {busy ? <Loader2 className="animate-spin" /> : <Check />}
                {shown.version > 1 ? say(intent, kind, "approveN", { n: shown.version }) : say(intent, kind, "approve")}
              </Button>
            )}
            {/* a diagnosis asks for no approval: what comes next is right below it */}
            {approved && intent.profile === "bugfix" && intent.stage.id === "construction" && !intent.construction && (
              <Button
                onClick={() => document.getElementById("start")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                <ArrowDown />
                {t("dg.next")}
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={onEdit}>
              <Pencil />
              {t("rq.edit")}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => onAsk(true)}>
              <MessageSquareWarning />
              {t("rq.ask")}
            </Button>
          </>
        )}
      </div>
      {!approved && <InChat intent={intent} />}
    </footer>
  );
}

/* The user's own words over the version they were reading. Whoever wrote it has read it, so saving can approve it at
   once; or it is only saved, to read again or to hand to the agent. */
function EditText({
  intent,
  kind,
  criteria,
  from,
  latest,
  approved,
  onChanged,
  onSaved,
  onCancel,
}: {
  intent: IntentView;
  kind: DocKind;
  criteria: Criterion[];
  from: DocRead;
  latest: boolean;
  approved: boolean;
  onChanged: Changed;
  onSaved: (version: number) => void;
  onCancel: () => void;
}) {
  /* as it was when the editing began: an update under it changes neither the text nor what it is based on */
  const [start] = useState(from);
  const [text, setText] = useState(start.text);
  const [tried, setTried] = useState(false);
  const check = (s: string) =>
    kind === "prd"
      ? checkPrd(s)
      : isShort(intent.profile)
        ? checkShort(s)
        : checkSpec(
            s,
            criteria.map((c) => c.id),
          );
  const problems = tried ? check(text) : [];
  const { busy, run } = useWrite(onChanged);
  const same = text.trim() === start.text.trim();
  const save = (approve: boolean) => {
    setTried(true);
    if (check(text).length) return;
    void run(
      async () => {
        const i = await call("intent.submit", {
          ...which(intent),
          document: named(kind),
          text,
          base: start.version,
          requirements: start.versions.find((v) => v.version === start.version)?.requirements,
        });
        const { version } = docOf(i, kind)!;
        try {
          if (approve) await call("intent.decide", { ...which(intent), what: kind, version });
        } finally {
          /* saved in any case: what is left to do is on that version */
          onSaved(version);
          document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" });
        }
      },
      t(approve ? "rq.savedApprovedToast" : "rq.savedToast"),
    );
  };
  return (
    <>
      <div className="px-5 pb-5">
        <RichEditor value={start.text} onChange={setText} className="forge-doc" />
      </div>
      <footer className="bg-card sticky bottom-0 z-10 space-y-3 rounded-b-xl border-t px-5 py-4">
        {problems.length > 0 && <Problems of={problems} intro={t("rq.problems")} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || same || !latest} onClick={() => save(true)}>
            {busy ? <Loader2 className="animate-spin" /> : <Check />}
            {t("rq.saveApprove")}
          </Button>
          <Button variant="outline" disabled={busy || same || !latest} onClick={() => save(false)}>
            {t("rq.save")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {t("rq.cancel")}
          </Button>
          {approved && <p className="text-muted-foreground min-w-0 text-xs">{say(intent, kind, "saveHint")}</p>}
        </div>
      </footer>
    </>
  );
}

function Problems({ of, intro }: { of: DocProblem[]; intro: string }) {
  return (
    <div className="border-destructive/40 bg-destructive/5 max-h-48 overflow-y-auto rounded-xl border px-4 py-3 text-sm">
      <p className="font-medium">{intro}</p>
      <ul className="text-muted-foreground mt-1.5 list-disc space-y-1 pl-5">
        {of.map((p) => (
          <li key={`${p.what}-${p.at}-${p.line}`}>{t(`rq.problem.${p.what}`, { at: p.at })}</li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- what changed ---------- */

const AROUND = 1; // lines kept around a change, to know where it is
const plain = (s: string) => s.replace(/[*`]/g, "");

type Stretch = { from: number; lines: DiffLine[]; folded: boolean };

/* the changes with a little around them; what stays the same is folded */
function stretches(lines: DiffLine[]): Stretch[] {
  const near = lines.map((_, i) => lines.slice(Math.max(0, i - AROUND), i + AROUND + 1).some((x) => x.kind !== "same"));
  const out: Stretch[] = [];
  lines.forEach((line, i) => {
    /* a heading says which section the change is in */
    const folded = !near[i] && !/^#{2,3} /.test(line.text);
    const last = out.at(-1);
    if (last && last.folded === folded) last.lines.push(line);
    else out.push({ from: i, lines: [line], folded });
  });
  return out;
}

function Changes({ lines }: { lines: DiffLine[] }) {
  const [open, setOpen] = useState<number[]>([]);
  const all = useMemo(() => {
    const text = lines.filter((x) => x.text.trim() && !/^# /.test(x.text));
    return stretches(text);
  }, [lines]);
  if (lines.every((x) => x.kind === "same" || !x.text.trim()))
    return <p className="text-muted-foreground text-sm">{t("rq.nothingChanged")}</p>;
  return (
    <div className="space-y-1 text-sm leading-relaxed">
      {all.map((s) =>
        s.folded && !open.includes(s.from) ? (
          <button
            key={s.from}
            type="button"
            onClick={() => setOpen((o) => [...o, s.from])}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 block rounded-md px-7 py-1 text-xs outline-none focus-visible:ring-3"
          >
            {t(s.lines.length === 1 ? "rq.foldedOne" : "rq.folded", { n: s.lines.length })}
          </button>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one comparison never move
          s.lines.map((x, i) => <Line key={`${s.from}-${i}`} line={x} />)
        ),
      )}
    </div>
  );
}

function Line({ line }: { line: DiffLine }) {
  const [, indent, mark, rest] = /^(\s*)(#{1,6}\s+|[-*+]\s+)?(.*)$/.exec(line.text)!;
  const heading = mark?.startsWith("#");
  /* the pieces cover the whole line: what the mark takes goes out of the first ones */
  let skip = line.text.length - rest!.length;
  const parts = (line.parts ?? [{ text: line.text, changed: false }]).flatMap((p) => {
    const text = p.text.slice(skip);
    skip = Math.max(0, skip - p.text.length);
    return text ? [{ ...p, text: plain(text) }] : [];
  });
  return (
    <div
      className={cn(
        "relative flex gap-2 rounded-md py-1 pr-3 pl-2",
        line.kind === "gone" && "bg-destructive/10",
        line.kind === "new" && "bg-success/10",
        heading && "pt-3 font-semibold first:pt-0",
      )}
    >
      <span aria-hidden className="text-muted-foreground w-3 shrink-0 text-center font-mono text-xs leading-[1.9]">
        {line.kind === "gone" ? "−" : line.kind === "new" ? "+" : ""}
      </span>
      {line.kind !== "same" && <span className="sr-only">{t(line.kind === "gone" ? "rq.gone" : "rq.new")}</span>}
      <p className={cn("min-w-0 flex-1", indent && "pl-5", line.kind === "gone" && "text-muted-foreground")}>
        {mark && !heading && <span className="text-muted-foreground mr-2">•</span>}
        {parts.map((p, i) =>
          p.changed ? (
            <mark
              // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one line never move
              key={i}
              className={cn(
                "text-foreground rounded-sm",
                line.kind === "gone" ? "bg-destructive/25 line-through" : "bg-success/30",
              )}
            >
              {p.text}
            </mark>
          ) : (
            p.text
          ),
        )}
      </p>
    </div>
  );
}
