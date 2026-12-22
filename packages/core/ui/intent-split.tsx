"use client";
/* A large idea divided into several intents (D210): the agent's questions, the list to adjust and confirm, the
   deliveries of a divided intent, and how intents relate. */
import { t } from "@forge/shared";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GitMerge,
  Loader2,
  Plus,
  Split as SplitIcon,
  Trash2,
  X,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { cycleIn, mergeItems, phasesOf, relationNodes, removeItem } from "../src/flow/graph.ts";
import {
  type IntentView,
  PROFILES,
  type Profile,
  type Question,
  type Round,
  type SplitItem,
  TYPES,
  unmet,
  type WorkType,
} from "../src/flow/types.ts";
import { navTo } from "./crumbs";
import {
  Block,
  Card,
  InChat,
  intentPath,
  NewIntent,
  PANEL,
  Row,
  RowLink,
  RowTitle,
  StateBadge,
  useLive,
  viaName,
} from "./intents";
import { RichEditor } from "./rich-editor";
import { api } from "./tasks";

type Changed = () => Promise<void>;
const base = (i: IntentView) => `/api/projects/${i.project}/intents/${i.ref}`;
const field =
  "bg-background focus-visible:ring-ring/40 focus-visible:border-ring w-full rounded-lg border px-3 text-sm outline-none focus-visible:ring-3";

/* one write at a time, with its error said */
function useWrite(onChanged: Changed) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      if (done) toast.success(done);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      /* after a refusal too: what is on screen may be old */
      await onChanged();
      setBusy(false);
    }
  };
  return { busy, run };
}

/* a way out while nothing was created */
export function KeepAsOne({ intent, onChanged }: { intent: IntentView; onChanged: Changed }) {
  const { busy, run } = useWrite(onChanged);
  return (
    <Button
      variant="ghost"
      disabled={busy}
      onClick={() =>
        run(() => api(`${base(intent)}/decisions`, "POST", { what: "split", verdict: "one" }), t("sp.keptToast"))
      }
    >
      {t("sp.keepOne")}
    </Button>
  );
}

/* ---------- the agent's questions ---------- */

type Given = { answer?: string; own?: boolean; out?: boolean };

export function Questions({ intent, rounds, onChanged }: { intent: IntentView; rounds: Round[]; onChanged: Changed }) {
  const open = rounds.flatMap((r) => r.questions).filter((q) => q.state === "open");
  const [given, setGiven] = useState<Record<string, Given>>({});
  const { busy, run } = useWrite(onChanged);
  const ready = open.filter((q) => given[q.id]?.out || given[q.id]?.answer?.trim());
  const send = (body: unknown) => run(() => api(`${base(intent)}/answers`, "POST", body), t("sp.answeredToast"));
  return (
    <Card tone="warning">
      <div>
        <h2 className="text-base font-semibold">{t("sp.questions")}</h2>
        <p className="text-muted-foreground mt-1 text-sm">
          {t("sp.questionsHint", { agent: viaName(rounds.at(-1)?.via ?? "") })}
        </p>
      </div>
      <ol className="space-y-6">
        {open.map((q) => (
          <QuestionField
            key={q.id}
            q={q}
            value={given[q.id] ?? {}}
            onChange={(v) => setGiven((all) => ({ ...all, [q.id]: v }))}
          />
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={busy || !ready.length}
          onClick={() =>
            send({
              answers: ready.map((q) =>
                given[q.id]!.out ? { id: q.id, out_of_scope: true } : { id: q.id, answer: given[q.id]!.answer },
              ),
            })
          }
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

function QuestionField({ q, value, onChange }: { q: Question; value: Given; onChange: (v: Given) => void }) {
  const options = [q.recommended, ...(q.options ?? []).filter((o) => o !== q.recommended)];
  const name = `question-${q.id}`;
  return (
    <li>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{q.text}</legend>
        <div className="bg-background divide-y overflow-hidden rounded-xl border">
          {options.map((o) => {
            const on = !value.own && !value.out && value.answer === o;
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
          <Choice name={name} on={!!value.own} onPick={() => onChange({ own: true, answer: "" })}>
            <span className="min-w-0 flex-1">
              {t("sp.other")}
              {value.own && (
                <textarea
                  autoFocus
                  rows={2}
                  value={value.answer ?? ""}
                  aria-label={q.text}
                  onChange={(e) => onChange({ own: true, answer: e.target.value })}
                  className={cn(field, "mt-2 py-2")}
                />
              )}
            </span>
          </Choice>
          <Choice name={name} on={!!value.out} onPick={() => onChange({ out: true })}>
            {t("sp.notNow")}
          </Choice>
        </div>
      </fieldset>
    </li>
  );
}

/* what was asked and answered, once there is something */
export function Answers({ rounds }: { rounds: Round[] }) {
  const settled = rounds.flatMap((r) => r.questions).filter((q) => q.state !== "open");
  if (!settled.length) return null;
  return (
    <Block title={t("sp.answers")}>
      <dl className={cn(PANEL, "divide-y text-sm")}>
        {settled.map((q) => (
          <div key={q.id} className="px-5 py-3.5">
            <dt className="text-muted-foreground">{q.text}</dt>
            <dd className="mt-0.5 font-medium whitespace-pre-wrap">
              {q.state === "answered" ? q.answer : t("sp.notNow")}
            </dd>
          </div>
        ))}
      </dl>
    </Block>
  );
}

/* ---------- the proposed list ---------- */

/* The user's copy of the list, sent whole with the version it came from. A list the agent sends meanwhile does not
   replace what is being edited: it is offered. */
export function SplitEditor({ intent, onChanged }: { intent: IntentView; onChanged: Changed }) {
  const split = intent.split!;
  const [from, setFrom] = useState(split.version);
  const [items, setItems] = useState<SplitItem[]>(split.items);
  const [open, setOpen] = useState<string | null>(null);
  const { busy, run } = useWrite(onChanged);
  const newer = split.version !== from;
  const phases = phasesOf(items);
  const change = (key: string, patch: Partial<SplitItem>) =>
    setItems((all) => all.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const move = (at: number, by: number) =>
    setItems((all) => {
      const next = [...all];
      const [x] = next.splice(at, 1);
      next.splice(at + by, 0, x!);
      return next;
    });
  const good = items.length > 0 && items.every((x) => x.title.trim() && x.description.trim());
  const create = () =>
    run(
      () => api(`${base(intent)}/decisions`, "POST", { what: "split", version: from, items }),
      t("sp.createdToast", { n: split.confirmed ? split.items.length : items.length }),
    );
  if (split.confirmed)
    return (
      <Card tone="warning">
        <h2 className="text-base font-semibold">{t("sp.cut")}</h2>
        <p className="text-muted-foreground text-sm">{t("sp.cutHint")}</p>
        <Button disabled={busy} onClick={create}>
          {busy ? <Loader2 className="animate-spin" /> : <SplitIcon />}
          {t("sp.finish")}
        </Button>
      </Card>
    );
  return (
    <Card tone="warning">
      <div>
        <h2 className="text-base font-semibold">{t("sp.list")}</h2>
        <p className="text-muted-foreground mt-1 text-sm">{t("sp.listHint", { agent: viaName(split.via) })}</p>
      </div>
      {newer && (
        <div className="border-info/40 bg-info/10 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
          <p className="min-w-0 flex-1 basis-56">{t("sp.newer", { agent: viaName(split.via) })}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setFrom(split.version);
              setItems(split.items);
              setOpen(null);
            }}
          >
            {t("sp.seeNewer")}
          </Button>
        </div>
      )}
      <Overview text={split.overview} />
      <ol className="space-y-2">
        {items.map((x, at) => (
          <Item
            key={x.key}
            item={x}
            items={items}
            at={at}
            phase={phases.get(x.key) ?? 1}
            open={open === x.key}
            onOpen={() => setOpen(open === x.key ? null : x.key)}
            onChange={(patch) => change(x.key, patch)}
            onMove={(by) => move(at, by)}
            onRemove={() => {
              const before = items;
              setItems(removeItem(items, x.key));
              toast(t("sp.removed", { title: x.title }), {
                action: { label: t("toast.undo"), onClick: () => setItems(before) },
              });
            }}
            onMerge={(into) => {
              const merged = mergeItems(items, x.key, into);
              if (!merged) return toast.error(t("sp.mergeCircle"));
              const before = items;
              setItems(merged);
              setOpen(into);
              toast(t("sp.merged"), { action: { label: t("toast.undo"), onClick: () => setItems(before) } });
            }}
          />
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || !good || newer} onClick={create}>
          {busy ? <Loader2 className="animate-spin" /> : <SplitIcon />}
          {t(items.length === 1 ? "sp.createOne" : "sp.create", { n: items.length })}
        </Button>
        <KeepAsOne intent={intent} onChanged={onChanged} />
        <p className="text-muted-foreground basis-full text-xs">{t("sp.createHint")}</p>
      </div>
      <InChat intent={intent} />
    </Card>
  );
}

function Overview({ text }: { text: string }) {
  return (
    <details className="bg-background group rounded-xl border text-sm">
      <summary className="focus-visible:ring-ring/40 flex cursor-pointer list-none items-center gap-2 rounded-xl px-4 py-2.5 font-medium outline-none focus-visible:ring-2 [&::-webkit-details-marker]:hidden">
        {t("sp.overview")}
        <ChevronDown className="text-muted-foreground ml-auto size-4 transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t px-4 py-3">
        <RichEditor readOnly imagesAsLinks value={text} />
      </div>
    </details>
  );
}

function Item({
  item: x,
  items,
  at,
  phase,
  open,
  onOpen,
  onChange,
  onMove,
  onRemove,
  onMerge,
}: {
  item: SplitItem;
  items: SplitItem[];
  at: number;
  phase: number;
  open: boolean;
  onOpen: () => void;
  onChange: (patch: Partial<SplitItem>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
  onMerge: (into: string) => void;
}) {
  const others = items.filter((o) => o.key !== x.key);
  const needs = x.depends_on.map((d) => items.find((o) => o.key === d)?.title ?? d);
  const label = "mb-1.5 block text-xs font-medium";
  return (
    <li className="bg-background rounded-xl border">
      <div className="flex items-center gap-2 p-2 pl-3">
        <span className="text-muted-foreground w-5 shrink-0 text-xs tabular-nums">{at + 1}</span>
        <button type="button" onClick={onOpen} aria-expanded={open} className="min-w-0 flex-1 cursor-pointer text-left">
          <span className="block text-sm font-medium">{x.title || t("sp.untitled")}</span>
          <span className="text-muted-foreground block text-xs">
            {t("sp.phase", { n: phase })}
            {needs.length ? ` · ${t("sp.needs", { list: needs.join(", ") })}` : ""}
          </span>
        </button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={at === 0}
          aria-label={t("sp.up")}
          title={t("sp.up")}
          onClick={() => onMove(-1)}
        >
          <ArrowUp />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={at === items.length - 1}
          aria-label={t("sp.down")}
          title={t("sp.down")}
          onClick={() => onMove(1)}
        >
          <ArrowDown />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={items.length === 1}
          aria-label={t("sp.remove")}
          title={t("sp.remove")}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t(open ? "sp.close" : "sp.edit")}
          title={t(open ? "sp.close" : "sp.edit")}
          onClick={onOpen}
        >
          <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </div>
      {open && (
        <div className="space-y-4 border-t p-4">
          <p className="text-muted-foreground text-xs">{x.reason}</p>
          <label className="block">
            <span className={label}>{t("in.titleLabel")}</span>
            <input
              value={x.title}
              maxLength={160}
              onChange={(e) => onChange({ title: e.target.value })}
              className={cn(field, "h-9")}
            />
          </label>
          <label className="block">
            <span className={label}>{t("sp.description")}</span>
            <textarea
              rows={4}
              value={x.description}
              maxLength={4000}
              onChange={(e) => onChange({ description: e.target.value })}
              className={cn(field, "py-2 leading-relaxed")}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <div>
              <span className={label}>{t("in.profileLabel")}</span>
              <Select
                value={x.profile}
                onChange={(v) => onChange({ profile: v as Profile })}
                ariaLabel={t("in.profileLabel")}
                options={PROFILES.map((p) => ({ value: p, label: t(`in.profile.${p}`) }))}
              />
            </div>
            <div>
              <span className={label}>{t("in.typeLabel")}</span>
              <Select
                value={x.type}
                onChange={(v) => onChange({ type: v as WorkType })}
                ariaLabel={t("in.typeLabel")}
                options={TYPES.map((p) => ({ value: p }))}
              />
            </div>
          </div>
          {others.length > 0 && (
            <fieldset>
              <legend className={label}>{t("sp.dependsOn")}</legend>
              <div className="flex flex-wrap gap-2">
                {others.map((o) => {
                  const on = x.depends_on.includes(o.key);
                  const next = on ? x.depends_on.filter((d) => d !== o.key) : [...x.depends_on, o.key];
                  const circle = !on && !!cycleIn(items.map((i) => (i.key === x.key ? { ...i, depends_on: next } : i)));
                  return (
                    <button
                      key={o.key}
                      type="button"
                      aria-pressed={on}
                      disabled={circle}
                      title={circle ? t("sp.circle") : undefined}
                      onClick={() => onChange({ depends_on: next })}
                      className={cn(
                        "focus-visible:ring-ring/40 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:size-3 [&>svg]:shrink-0",
                        on ? "border-primary bg-primary/10" : "hover:bg-muted",
                      )}
                    >
                      {on && <Check />}
                      <span className="truncate">{o.title}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          {others.length > 0 && (
            <Select
              value=""
              onChange={onMerge}
              ariaLabel={t("sp.merge")}
              menuWidth={360}
              options={others.map((o) => ({ value: o.key, label: o.title }))}
              trigger={
                <span className="inline-flex items-center gap-1.5 [&>svg]:size-3.5">
                  <GitMerge />
                  {t("sp.merge")}
                  <ChevronDown />
                </span>
              }
              triggerClassName="hover:bg-muted h-8 rounded-md border px-3 text-sm font-medium transition-colors"
            />
          )}
        </div>
      )}
    </li>
  );
}

/* ---------- a divided intent ---------- */

function IntentLink({ project, to, children }: { project: string; to: string; children: ReactNode }) {
  const path = intentPath(project, to);
  return (
    <a
      href={path}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navTo(path);
      }}
      className="hover:text-primary min-w-0 cursor-pointer underline-offset-2 hover:underline"
    >
      {children}
    </a>
  );
}

/* one intent of a divided one: the whole line opens it */
function Delivery({ intent: c }: { intent: IntentView }) {
  const waits = unmet(c);
  const s = standing(c);
  return (
    <RowLink intent={c} className="flex-wrap gap-x-4 gap-y-1 rounded-lg px-3 py-1.5">
      <span className="min-w-0 flex-1 basis-64">
        <RowTitle intent={c} className="font-medium" />
        {(waits.length > 0 || s === "ready") && s !== "done" && (
          <span className={cn("mt-0.5 block text-xs", s === "ready" ? "text-primary" : "text-muted-foreground")}>
            {s === "ready" ? t("sp.canStart") : t("sp.after", { list: waits.map((d) => d.id).join(", ") })}
          </span>
        )}
      </span>
      <StateBadge intent={c} quiet />
    </RowLink>
  );
}

/* On top of an intent that came from a divided one: which one that is, and going to the ones beside it */
export function Family({ intent, tick }: { intent: IntentView; tick: unknown }) {
  const { data } = useLive<IntentView[]>(`/api/projects/${intent.project}/intents`, tick);
  const { parent } = intent;
  if (!parent) return null;
  const all = (data ?? [])
    .filter((c) => c.parent?.ref === parent.ref && (c.status === "active" || c.ref === intent.ref))
    .sort((a, b) => a.phase - b.phase || (a.order ?? 1e9) - (b.order ?? 1e9) || a.ref.localeCompare(b.ref));
  const at = all.findIndex((c) => c.ref === intent.ref);
  const go = (c: IntentView) => navTo(intentPath(c.project, c.ref));
  const step = (c: IntentView | undefined, label: string, icon: ReactNode) => {
    const name = c ? `${t(label)}: ${c.id} ${c.title}` : t(label);
    return (
      <Button size="icon-sm" variant="ghost" disabled={!c} aria-label={name} title={name} onClick={() => c && go(c)}>
        {icon}
      </Button>
    );
  };
  return (
    <div className={cn(PANEL, "flex flex-wrap items-center gap-x-4 gap-y-1 py-1.5 pr-2 pl-4")}>
      <div className="flex min-w-0 flex-1 basis-64 items-center gap-3 py-1">
        <SplitIcon className="text-primary size-4 shrink-0" />
        <p className="min-w-0 truncate text-sm">
          <span className="text-muted-foreground mr-2">{t("sp.partOf")}</span>
          <span className="font-semibold">
            <IntentLink project={intent.project} to={parent.ref}>
              <Named {...parent} />
            </IntentLink>
          </span>
        </p>
      </div>
      {all.length > 1 && at >= 0 && (
        <nav aria-label={t("sp.siblings")} className="flex shrink-0 items-center gap-1">
          {step(all[at - 1], "sp.previous", <ChevronLeft />)}
          <Select
            value={intent.ref}
            onChange={(ref) => {
              const to = all.find((c) => c.ref === ref);
              if (to && ref !== intent.ref) go(to);
            }}
            ariaLabel={t("sp.siblings")}
            menuWidth={420}
            options={all.map((c) => ({
              value: c.ref,
              text: `${c.id} ${c.title}`,
              label: (
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    title={t(`sp.is.${standing(c)}`, { n: 1 })}
                    className={cn("size-2 shrink-0 rounded-full", STANDING_BAR[standing(c)])}
                  />
                  <span className="truncate">
                    <Named {...c} />
                  </span>
                </span>
              ),
            }))}
            trigger={
              <span className="flex items-center gap-1 text-sm font-medium tabular-nums">
                {t("sp.nOf", { n: at + 1, total: all.length })}
                <ChevronDown className="text-muted-foreground size-4" />
              </span>
            }
            triggerClassName="hover:bg-muted rounded-md px-2 py-1"
          />
          {step(all[at + 1], "sp.next", <ChevronRight />)}
        </nav>
      )}
    </div>
  );
}

type Standing = "done" | "waiting" | "running" | "ready" | "later";
/* what one of its intents is to the user now: in the order they are told */
const STANDINGS: Standing[] = ["waiting", "running", "ready", "later", "done"];
const STANDING_BAR: Record<Standing, string> = {
  done: "bg-success",
  waiting: "bg-warning",
  running: "bg-info",
  ready: "bg-primary/40",
  later: "bg-muted-foreground/25",
};
const isDone = (c: IntentView) => c.stages.some((s) => s.id === "closing" && s.state === "done");
const standing = (c: IntentView): Standing => {
  if (isDone(c)) return "done";
  if (c.needsYou) return "waiting";
  if (c.stage.state === "running") return "running";
  return c.stage.available && c.stage.state === "pending" && !unmet(c).length ? "ready" : "later";
};

const Pieces = ({ of }: { of: IntentView[] }) => (
  <span aria-hidden className="flex gap-1">
    {of.map((c) => (
      <span key={c.ref} className={cn("h-1.5 min-w-1 flex-1 rounded-full", STANDING_BAR[standing(c)])} />
    ))}
  </span>
);

/* the same, small, for a line of a list: the bar and what matters most now */
export function Progress({ of }: { of: IntentView[] }) {
  const s = STANDINGS.find((x) => of.some((c) => standing(c) === x));
  if (!s) return null;
  return (
    <span className="flex shrink-0 items-center gap-3">
      <span className="w-28">
        <Pieces of={of} />
      </span>
      <span className={cn("text-xs", s === "waiting" ? "text-warning font-medium" : "text-muted-foreground")}>
        {t(`sp.is.${s}`, { n: of.filter((c) => standing(c) === s).length })}
      </span>
    </span>
  );
}

export function Deliveries({ intent, all, locale }: { intent: IntentView; all: IntentView[]; locale: string }) {
  const [adding, setAdding] = useState(false);
  const children = all
    .filter((c) => c.status === "active")
    .sort((a, b) => a.phase - b.phase || (a.order ?? 1e9) - (b.order ?? 1e9));
  const phases = [...new Set(children.map((c) => c.phase))];
  const count = (s: Standing) => children.filter((c) => standing(c) === s).length;
  return (
    <>
      <section className={PANEL}>
        <header className="space-y-4 border-b p-5">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold">{t("sp.dividedIn", { n: children.length })}</h2>
              {children.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {STANDINGS.filter((s) => count(s)).map((s) => (
                    <span key={s} className="text-muted-foreground inline-flex items-center gap-1.5">
                      <span aria-hidden className={cn("size-2 rounded-full", STANDING_BAR[s])} />
                      {t(`sp.is.${s}`, { n: count(s) })}
                    </span>
                  ))}
                </p>
              )}
            </div>
            {intent.status === "active" && (
              <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                <Plus />
                {t("sp.addShort")}
              </Button>
            )}
          </div>
          {/* one piece for each intent, in their order */}
          {children.length > 0 && <Pieces of={children} />}
        </header>
        {children.length > 0 ? (
          <ol className="p-5 pb-3">
            {phases.map((phase, n) => {
              const here = children.filter((c) => c.phase === phase);
              const done = here.every(isDone);
              const now = here.some((c) => ["waiting", "running", "ready"].includes(standing(c)));
              return (
                <li key={phase} className="relative flex gap-3 pb-3">
                  {n < phases.length - 1 && (
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-8 -bottom-1 left-3.5 w-px -translate-x-1/2",
                        done ? "bg-success/50" : "bg-border",
                      )}
                    />
                  )}
                  <span
                    className={cn(
                      "bg-card mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border text-xs font-medium tabular-nums [&>svg]:size-3.5",
                      done
                        ? "border-success/40 text-success bg-success/10"
                        : now
                          ? "border-primary text-primary"
                          : "text-muted-foreground",
                    )}
                  >
                    {done ? <Check /> : n + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    {here.length > 1 && (
                      <p className="text-muted-foreground flex min-h-8 items-center px-3 text-xs">
                        {t("sp.together", { n: here.length })}
                      </p>
                    )}
                    <ul>
                      {here.map((c) => (
                        <li key={c.ref}>
                          <Delivery intent={c} />
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-muted-foreground p-5 text-sm">{t("sp.noDeliveries")}</p>
        )}
        {children.some((c) => unmet(c).length) && (
          <p className="text-muted-foreground border-t px-5 py-3.5 text-xs">{t("sp.laterHint")}</p>
        )}
      </section>
      {intent.split && (
        <Block title={t("sp.overview")}>
          <div className={cn(PANEL, "p-5 text-sm")}>
            <RichEditor readOnly imagesAsLinks value={intent.split.overview} />
          </div>
        </Block>
      )}
      <NewIntent
        open={adding}
        locale={locale}
        projectId={intent.project}
        parent={intent}
        onClose={() => setAdding(false)}
      />
    </>
  );
}

/* ---------- how an intent relates to the others ---------- */

export function Relations({ intent, tick, onChanged }: { intent: IntentView; tick: unknown; onChanged: Changed }) {
  const { data } = useLive<IntentView[]>(`/api/projects/${intent.project}/intents`, tick);
  const { busy, run } = useWrite(onChanged);
  const save = (body: unknown) => run(() => api(`${base(intent)}/relations`, "PUT", body));
  const refs = intent.dependsOn.map((d) => d.ref);
  const editable = intent.status === "active";
  const closes = (ref: string) =>
    !!cycleIn(
      relationNodes(
        (data ?? []).map((i) => (i.ref === intent.ref ? { ...i, dependsOn: [...i.dependsOn, { ref }] } : i)),
      ),
    );
  const free = (data ?? []).filter(
    (i) =>
      i.status === "active" &&
      !i.invalid &&
      i.ref !== intent.ref &&
      i.ref !== intent.parent?.ref &&
      !refs.includes(i.ref) &&
      !closes(i.ref),
  );
  const waiting = unmet(intent);
  const lost = intent.released ? [] : intent.dependsOn.filter((d) => d.status !== "active");
  return (
    <>
      {(refs.length > 0 || (editable && free.length > 0)) && (
        <Row label={t("sp.dependsOn")}>
          <ul className="space-y-1.5">
            {intent.dependsOn.map((d) => (
              <li key={d.ref} className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <IntentLink project={intent.project} to={d.ref}>
                    <Named {...d} gone={d.status !== "active"} />
                  </IntentLink>
                  {(d.done || d.status !== "active") && (
                    <span className={cn("block text-xs", d.done ? "text-success" : "text-muted-foreground")}>
                      {t(d.done ? "in.state.done" : `sp.dep.${d.status}`)}
                    </span>
                  )}
                </span>
                {editable && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t("sp.removeDep", { id: d.id })}
                    title={t("sp.removeDep", { id: d.id })}
                    onClick={() => save({ depends_on: refs.filter((x) => x !== d.ref) })}
                    className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring/40 grid size-5 shrink-0 cursor-pointer place-items-center rounded outline-none focus-visible:ring-2 [&>svg]:size-3.5"
                  >
                    <X />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {editable && lost.length > 0 && <p className="text-warning mt-1.5 text-xs">{t("sp.lost")}</p>}
          {editable && !lost.length && waiting.length > 0 && (
            <p className="text-muted-foreground mt-1.5 text-xs">{t("sp.waitHint")}</p>
          )}
          {intent.released && refs.length > 0 && (
            <p className="text-muted-foreground mt-1.5 text-xs">{t("sp.releasedHint")}</p>
          )}
          {editable && (
            <div className={cn("flex flex-col items-start gap-1", refs.length > 0 && "mt-2")}>
              {free.length > 0 && (
                <Select
                  value=""
                  onChange={(v) => save({ depends_on: [...refs, v] })}
                  ariaLabel={t("sp.addDep")}
                  search
                  menuWidth={360}
                  options={free.map((i) => ({ value: i.ref, text: `${i.id} ${i.title}`, label: `${i.id} ${i.title}` }))}
                  trigger={
                    <span className="inline-flex items-center gap-1 [&>svg]:size-3.5">
                      <Plus />
                      {t("sp.addShort")}
                    </span>
                  }
                  triggerClassName={QUIET}
                />
              )}
              {waiting.length > 0 && (
                <button type="button" disabled={busy} onClick={() => save({ release: true })} className={QUIET}>
                  {t("sp.release")}
                </button>
              )}
              {intent.released && refs.length > 0 && (
                <button type="button" disabled={busy} onClick={() => save({ release: false })} className={QUIET}>
                  {t("sp.hold")}
                </button>
              )}
            </div>
          )}
        </Row>
      )}
    </>
  );
}

const QUIET =
  "text-primary leading-5 focus-visible:ring-ring/40 cursor-pointer rounded text-xs font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2";

const Named = ({ id, title, gone }: { id: string; title: string; gone?: boolean }) => (
  <span className={cn(gone && "line-through")}>
    <span className="text-muted-foreground mr-1.5 font-mono text-xs tabular-nums">{id}</span>
    {title}
  </span>
);
