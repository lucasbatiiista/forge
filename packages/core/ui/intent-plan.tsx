"use client";
/* The Spec's first question (how much the user takes part in the technical decisions), an intent that waits for others
   before its Spec, and the work plan: the work units to read, adjust and approve. */
import { t } from "@forge/shared";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  FolderGit2,
  GitMerge,
  Hourglass,
  Loader2,
  MessageSquareWarning,
  Plus,
  Split as SplitIcon,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { cycleIn, phasesOf, removeItem } from "../src/flow/graph.ts";
import {
  checkRepos,
  folderOf,
  freeKey,
  fullPath,
  mergeUnits,
  renameRepo,
  sameRepos,
  sameUnits,
  splitUnit,
  uncovered,
} from "../src/flow/plan-list.ts";
import {
  type Criterion,
  type IntentView,
  LEVELS,
  type Level,
  type PlanRepo,
  type PlanUnit,
  unmet,
} from "../src/flow/types.ts";
import { base, type Changed, field, IntentLink, useWrite } from "./intent-split";
import { ago, Card, InChat, PANEL, useLive } from "./intents";
import { viaName } from "./made-by";
import { BrowseButton } from "./project-settings";
import { api } from "./tasks";

/* ---------- before the Spec ---------- */

export function LevelQuestion({ intent, onChanged }: { intent: IntentView; onChanged: Changed }) {
  const [level, setLevel] = useState<Level>("all");
  const { busy, run } = useWrite(onChanged);
  return (
    <Card tone="warning">
      <div>
        <h2 className="text-base font-semibold">{t("lv.question")}</h2>
        <p className="text-muted-foreground mt-1 text-sm">{t("lv.hint")}</p>
      </div>
      <fieldset className="bg-background divide-y overflow-hidden rounded-xl border">
        <legend className="sr-only">{t("lv.question")}</legend>
        {LEVELS.map((l) => (
          <label
            key={l}
            className={cn(
              "has-[:focus-visible]:ring-ring/40 flex cursor-pointer items-start gap-3 px-4 py-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset",
              level === l ? "bg-primary/10" : "hover:bg-muted/60",
            )}
          >
            <input
              type="radio"
              name="participation"
              checked={level === l}
              onChange={() => setLevel(l)}
              className="accent-primary mt-0.5 size-4 shrink-0 cursor-pointer outline-none"
            />
            <span className="min-w-0">
              <span className="block font-medium">{t(`lv.${l}`)}</span>
              <span className="text-muted-foreground block text-xs leading-relaxed">{t(`lv.${l}Hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Button
        disabled={busy}
        onClick={() => run(() => api(`${base(intent)}/decisions`, "POST", { what: "level", level }), t("lv.toast"))}
      >
        {busy ? <Loader2 className="animate-spin" /> : <ArrowRight />}
        {t("lv.start")}
      </Button>
      <InChat intent={intent} />
    </Card>
  );
}

/* the level already chosen, beside the intent; it can change while the Spec is being made */
export function LevelValue({ intent, onChanged }: { intent: IntentView; onChanged: Changed }) {
  const { run } = useWrite(onChanged);
  const level = intent.participation!;
  if (intent.status !== "active" || intent.stage.id !== "spec") return <>{t(`lv.${level}Short`)}</>;
  return (
    <Select
      value={level}
      ariaLabel={t("in.row.level")}
      menuWidth={260}
      onChange={(v) =>
        run(() => api(`${base(intent)}/decisions`, "POST", { what: "level", level: v }), t("lv.changedToast"))
      }
      options={LEVELS.map((l) => ({ value: l, label: t(`lv.${l}Short`) }))}
    />
  );
}

export function WaitsForOthers({ intent, onChanged }: { intent: IntentView; onChanged: Changed }) {
  const { busy, run } = useWrite(onChanged);
  return (
    <Card>
      <div className="flex gap-3">
        <Hourglass className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-2 text-sm">
          <p className="font-medium">{t("pl.waits")}</p>
          <ul className="space-y-1">
            {unmet(intent).map((d) => (
              <li key={d.ref}>
                <IntentLink project={intent.project} to={d.ref}>
                  <span className="text-muted-foreground mr-2 font-mono text-xs">{d.id}</span>
                  {d.title}
                </IntentLink>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => run(() => api(`${base(intent)}/relations`, "PUT", { release: true }))}
      >
        {busy ? <Loader2 className="animate-spin" /> : <ArrowRight />}
        {t("sp.release")}
      </Button>
    </Card>
  );
}

/* ---------- the work plan ---------- */

/* The user's copy of the list, sent whole with the version it came from. A plan the agent sends meanwhile does not
   replace what is being changed: it is offered. */
export function WorkPlan({
  intent,
  criteria,
  locale,
  onChanged,
  title,
}: {
  intent: IntentView;
  criteria: Criterion[];
  locale: string;
  onChanged: Changed;
  title?: boolean; // the stage's record has its own
}) {
  const plan = intent.plan!;
  const waiting = intent.stage.waitingFor === "plan";
  const approved = intent.planApproved;
  const active = intent.status === "active";
  const [from, setFrom] = useState(plan);
  const [units, setUnits] = useState<PlanUnit[]>(plan.units);
  const [making, setMaking] = useState<PlanRepo[]>(plan.repos ?? []);
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState("");
  const { busy, run } = useWrite(onChanged);
  const { data: settings } = useLive<{
    repos: { name: string; path: string | null }[];
    folder: { path: string } | null;
  }>(`/api/projects/${intent.project}/settings`, intent.ref);
  const own = settings?.repos ?? [];
  const known = own.map((r) => r.name);
  /* one of the plan that exists by now is the project's */
  const fresh = making.filter((r) => !known.includes(r.name));
  const repos = [...known, ...fresh.map((r) => r.name)];
  const changed = !sameUnits(units, from.units) || !sameRepos(making, from.repos);
  const take = () => {
    setFrom(plan);
    setUnits(plan.units);
    setMaking(plan.repos ?? []);
    setOpen(null);
  };
  /* nothing of the user's to lose: the new one takes its place at once */
  if (plan.version !== from.version && !changed) take();
  const newer = plan.version !== from.version;
  const phases = phasesOf(units);
  const last = Math.max(1, ...phases.values());
  const left = uncovered(units, criteria);
  const written = units.length > 0 && units.every((u) => u.title.trim() && u.description.trim());
  const placed = !repos.length || units.every((u) => u.repos.length > 0);
  const badRepos = settings ? checkRepos(fresh, known, units).length > 0 : false;
  const keep = (next: PlanUnit[], said: string) => {
    const before = units;
    setUnits(next);
    toast(said, { action: { label: t("toast.undo"), onClick: () => setUnits(before) } });
  };
  const change = (key: string, patch: Partial<PlanUnit>) =>
    setUnits((all) => all.map((u) => (u.key === key ? { ...u, ...patch } : u)));
  const move = (at: number, by: number) =>
    setUnits((all) => {
      const next = [...all];
      const [x] = next.splice(at, 1);
      next.splice(at + by, 0, x!);
      return next;
    });
  const decide = (body: object, done: string) =>
    run(async () => {
      await api(`${base(intent)}/decisions`, "POST", {
        what: "plan",
        version: from.version,
        ...(changed ? { units, repos: making } : {}),
        ...body,
      });
      setFrom({ ...from, units, repos: making }); // saved: nothing of theirs is waiting here, and the next version can take its place
      setAsking(false);
      setComment("");
      document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" });
    }, done);
  return (
    <section className={cn(PANEL, waiting && "border-warning/50")}>
      <header className="space-y-3 p-5">
        <div>
          {title && <h2 className="text-base font-semibold">{t("in.stage.plan")}</h2>}
          {waiting && <p className="text-muted-foreground mt-1 text-sm">{t("pl.hint")}</p>}
          {approved && (
            <p className="flex items-center gap-2 text-sm">
              <Check className="text-success size-4 shrink-0" />
              {t("rq.approved", {
                who: approved.who || viaName(approved.via),
                when: ago(approved.at, locale),
                via: viaName(approved.via),
              })}
            </p>
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          {t("rq.version", { n: from.version })} · {viaName(from.via)} · {ago(from.at, locale)} ·{" "}
          {t("pl.fromSpec", { n: from.spec })}
        </p>
        {(from.note || intent.planRequest) && !approved && (
          <dl className="space-y-3 text-sm">
            {from.note && (
              <div className="border-l-2 pl-3">
                <dt className="text-muted-foreground text-xs">{t("rq.whatChanged")}</dt>
                <dd className="mt-0.5">{from.note}</dd>
              </div>
            )}
            {intent.planRequest && (
              <div className="border-l-2 pl-3">
                <dt className="text-muted-foreground text-xs">{t("rq.askedHere")}</dt>
                <dd className="mt-0.5 whitespace-pre-wrap">{intent.planRequest.comment}</dd>
              </div>
            )}
          </dl>
        )}
        {newer && (
          <div className="border-info/40 bg-info/10 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
            <p className="min-w-0 flex-1 basis-56">{t("pl.newer", { agent: viaName(plan.via) })}</p>
            <Button size="sm" variant="outline" onClick={take}>
              {t("pl.seeNewer")}
            </Button>
          </div>
        )}
        {last < units.length && <p className="text-sm">{t("pl.sideBySide")}</p>}
      </header>
      {(making.length > 0 || (known.length > 1 && !approved)) && (
        <PlanRepos
          making={making}
          own={own}
          folder={settings?.folder?.path ?? null}
          editable={waiting && active}
          onChange={setMaking}
          onRename={(at, name) => {
            const was = making[at]!.name;
            setMaking(making.map((r, i) => (i === at ? { ...r, name } : r)));
            setUnits((all) => renameRepo(all, was, name));
          }}
          onRemove={(at) => {
            const [before, list] = [units, making];
            const gone = making[at]!.name;
            setMaking(making.filter((_, i) => i !== at));
            setUnits((all) => all.map((u) => ({ ...u, repos: u.repos.filter((r) => r !== gone) })));
            toast(t("sp.removed", { title: gone }), {
              action: {
                label: t("toast.undo"),
                onClick: () => {
                  setMaking(list);
                  setUnits(before);
                },
              },
            });
          }}
        />
      )}
      <ol className="divide-y border-t">
        {units.map((u, at) => (
          <Unit
            key={u.key}
            unit={u}
            units={units}
            criteria={criteria}
            repos={repos}
            at={at}
            phase={phases.get(u.key) ?? 1}
            editable={waiting && active}
            open={waiting && active && open === u.key}
            onOpen={() => setOpen(open === u.key ? null : u.key)}
            onChange={(patch) => change(u.key, patch)}
            onMove={(by) => move(at, by)}
            onRemove={() => keep(removeItem(units, u.key), t("sp.removed", { title: u.title || t("sp.untitled") }))}
            onMerge={(into) => {
              const merged = mergeUnits(units, u.key, into);
              if (!merged) return toast.error(t("sp.mergeCircle"));
              keep(merged, t("sp.merged"));
              setOpen(into);
            }}
            onSplit={() => {
              const parts = splitUnit(units, u.key);
              if (!parts) return;
              keep(parts.units, t("pl.splitDone"));
              setOpen(parts.made);
            }}
          />
        ))}
      </ol>
      {waiting && active && (
        <div className="border-t px-3 py-2">
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => {
              const key = freeKey(units);
              setUnits([
                ...units,
                {
                  key,
                  title: "",
                  description: "",
                  criteria: [],
                  repos: repos.length === 1 ? repos : [],
                  depends_on: [],
                },
              ]);
              setOpen(key);
            }}
          >
            <Plus />
            {t("pl.add")}
          </Button>
        </div>
      )}
      {active && (waiting || approved) && (
        <footer className="bg-card sticky bottom-0 z-10 space-y-3 rounded-b-xl border-t px-5 py-4">
          {left.length > 0 && (
            <div className="border-warning/50 bg-warning/10 max-h-40 overflow-y-auto rounded-xl border px-4 py-3 text-sm">
              <p className="font-medium">{t("pl.uncovered")}</p>
              <ul className="mt-1.5 space-y-1">
                {left.map((c) => (
                  <li key={c.id}>
                    <span className="text-muted-foreground mr-2 font-mono text-xs">{c.id}</span>
                    {c.text}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!asking && waiting && (!written || !placed) && (
            <p className="text-warning text-sm">{t(written ? "pl.noRepo" : "pl.unwritten")}</p>
          )}
          {!asking && waiting && written && placed && badRepos && (
            <p className="text-warning text-sm">{t("pl.badRepos")}</p>
          )}
          {asking && (
            <label className="block space-y-2.5 text-sm">
              <span className="font-medium">{t("rq.askLabel")}</span>
              <textarea
                // biome-ignore lint/a11y/noAutofocus: opened by the user's own click
                autoFocus
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={t("pl.askPlaceholder")}
                className={cn(field, "resize-y py-2")}
              />
              {(changed || approved) && (
                <span className="text-muted-foreground block text-xs">
                  {t(approved ? "pl.dropsApproval" : "pl.changesGo")}
                </span>
              )}
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {asking ? (
              <>
                <Button
                  disabled={busy || !comment.trim() || newer}
                  onClick={() => decide({ verdict: "changes", comment }, t("rq.askedToast"))}
                >
                  {busy ? <Loader2 className="animate-spin" /> : <MessageSquareWarning />}
                  {t("rq.sendAsk")}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
                  {t("rq.cancel")}
                </Button>
              </>
            ) : (
              <>
                {waiting && (
                  <Button
                    disabled={busy || newer || !written || !placed || badRepos || left.length > 0}
                    onClick={() => decide({ verdict: "approved" }, t("pl.approvedToast"))}
                  >
                    {busy ? <Loader2 className="animate-spin" /> : <Check />}
                    {t(changed ? "pl.approveMine" : "pl.approve")}
                  </Button>
                )}
                <Button variant="outline" disabled={busy} onClick={() => setAsking(true)}>
                  <MessageSquareWarning />
                  {t("rq.ask")}
                </Button>
                {changed && (
                  <Button variant="ghost" disabled={busy} onClick={take}>
                    {t("pl.discard")}
                  </Button>
                )}
              </>
            )}
          </div>
          {waiting && <InChat intent={intent} />}
        </footer>
      )}
    </section>
  );
}

const LABEL = "mb-1.5 block text-xs font-medium";

/* Where the code lives: the project's repos, and those that Forge makes when the construction starts */
function PlanRepos({
  making,
  own,
  folder,
  editable,
  onChange,
  onRename,
  onRemove,
}: {
  making: PlanRepo[];
  own: { name: string; path: string | null }[];
  folder: string | null;
  editable: boolean;
  onChange: (repos: PlanRepo[]) => void;
  onRename: (at: number, name: string) => void;
  onRemove: (at: number) => void;
}) {
  const known = new Set(own.map((r) => r.name));
  const patch = (at: number, p: Partial<PlanRepo>) => onChange(making.map((r, i) => (i === at ? { ...r, ...p } : r)));
  const add = () => {
    let n = making.length + 1;
    while (making.some((r) => r.name === `repo-${n}`) || known.has(`repo-${n}`)) n++;
    onChange([...making, { name: `repo-${n}`, folder: `repo-${n}` }]);
  };
  return (
    <div className="space-y-3 border-t px-5 py-4">
      <div>
        <h3 className="text-sm font-semibold">
          {t(editable && making.some((r) => !known.has(r.name)) ? "pl.where" : "pl.repos")}
        </h3>
        <p className="text-muted-foreground mt-0.5 text-xs">
          {t(!making.some((r) => !known.has(r.name)) ? "pl.reposThere" : editable ? "pl.reposAsk" : "pl.reposHint")}
        </p>
      </div>
      <ul className="space-y-2 text-sm">
        {own
          .filter((r) => !making.some((m) => m.name === r.name))
          .map((r) => (
            <li key={r.name} className="flex min-w-0 items-center gap-2">
              <FolderGit2 className="text-muted-foreground size-4 shrink-0" />
              <span className="font-medium">{r.name}</span>
              <span className="text-muted-foreground min-w-0 truncate font-mono text-xs">{r.path}</span>
            </li>
          ))}
        {making.map((r, at) => {
          const there = known.has(r.name);
          const path = fullPath(r.folder, folder);
          if (!editable || there)
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the name is what is being written
              <li key={at} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <FolderGit2 className="text-muted-foreground size-4 shrink-0" />
                <span className="font-medium">{r.name}</span>
                <span className="text-muted-foreground min-w-0 truncate font-mono text-xs">{path}</span>
                {!there && (
                  <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-xs">{t("pl.repoNew")}</span>
                )}
                {r.host && <span className="text-muted-foreground text-xs">{t(`pl.host.${r.host}`)}</span>}
              </li>
            );
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the name is what is being written
            <li key={at} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={r.name}
                  maxLength={60}
                  aria-label={t("pl.repoName")}
                  spellCheck={false}
                  onChange={(e) => onRename(at, e.target.value.replace(/\s/g, "-"))}
                  className={cn(field, "h-9 min-w-40 flex-1 font-medium")}
                />
                <HostSelect
                  value={r.host}
                  onChange={(host) => onChange(making.map((x, i) => (i === at ? withHost(x, host) : x)))}
                />
                {(making.length > 1 || own.length > 0) && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("sp.remove")}
                    title={t("sp.remove")}
                    onClick={() => onRemove(at)}
                  >
                    <Trash2 />
                  </Button>
                )}
              </div>
              <WhereField
                name={r.name}
                value={fullPath(r.folder, folder)}
                onChange={(v) => patch(at, { folder: folderOf(v, folder) ?? v })}
              />
            </li>
          );
        })}
      </ul>
      {editable && (
        <Button size="sm" variant="ghost" className="text-muted-foreground -ml-2.5" onClick={add}>
          <Plus />
          {t("pl.addRepo")}
        </Button>
      )}
    </div>
  );
}
export const withHost = ({ name, folder }: PlanRepo, host: string): PlanRepo => ({
  name,
  folder,
  ...(host === "github" || host === "gitlab" ? { host } : {}),
});
/* the folder a repo is created in: any of this machine, typed or chosen in its file explorer. What is being typed stays
   as it is written. */
export function WhereField({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange: (path: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const put = (v: string) => {
    setTyped(v);
    onChange(v.trim());
  };
  return (
    <div className="flex items-center gap-2">
      <input
        value={typed ?? value}
        aria-label={t("pl.repoFolder", { name })}
        placeholder={t("pl.repoFolderPh")}
        spellCheck={false}
        maxLength={200}
        onChange={(e) => put(e.target.value)}
        onBlur={() => setTyped(null)}
        className={cn(field, "h-9 min-w-0 flex-1 font-mono text-xs")}
      />
      <BrowseButton start={value} title={t("pl.repoFolder", { name })} onPick={put} />
    </div>
  );
}
/* only here, unless the user says where else */
export function HostSelect({ value, onChange }: { value: PlanRepo["host"]; onChange: (v: string) => void }) {
  return (
    <Select
      value={value ?? "here"}
      ariaLabel={t("pl.host")}
      menuWidth={260}
      onChange={onChange}
      options={["here", "github", "gitlab"].map((h) => ({ value: h, label: t(`pl.host.${h}`) }))}
      triggerClassName="h-9"
    />
  );
}

function Unit({
  unit: u,
  units,
  criteria,
  repos,
  at,
  phase,
  editable,
  open,
  onOpen,
  onChange,
  onMove,
  onRemove,
  onMerge,
  onSplit,
}: {
  unit: PlanUnit;
  units: PlanUnit[];
  criteria: Criterion[];
  repos: string[];
  at: number;
  phase: number;
  editable: boolean;
  open: boolean;
  onOpen: () => void;
  onChange: (patch: Partial<PlanUnit>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
  onMerge: (into: string) => void;
  onSplit: () => void;
}) {
  const others = units.filter((o) => o.key !== u.key);
  const nameOf = (key: string) => {
    const n = units.findIndex((o) => o.key === key);
    return units[n]?.title || (n < 0 ? key : t("pl.unitN", { n: n + 1 }));
  };
  const textOf = (id: string) => criteria.find((c) => c.id === id)?.text ?? "";
  const toggled = (all: string[], x: string) => (all.includes(x) ? all.filter((o) => o !== x) : [...all, x]);
  return (
    <li className="px-5 py-4">
      <div className="flex items-start gap-3">
        <span className="bg-muted text-muted-foreground mt-px grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium tabular-nums">
          {at + 1}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className={cn("text-sm font-semibold", !u.title && "text-muted-foreground")}>
            {u.title || t("sp.untitled")}
          </h3>
          {!open && u.description && (
            <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap">{u.description}</p>
          )}
          {!open && (
            <dl className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <div>
                <dt className="sr-only">{t("pl.order")}</dt>
                <dd>{t("sp.phase", { n: phase })}</dd>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <dt>{t(u.criteria.length ? "pl.covers" : "pl.prepares")}</dt>
                {u.criteria.map((c) => (
                  <dd key={c} title={textOf(c)} className="bg-muted text-foreground rounded px-1.5 py-0.5 font-mono">
                    {c}
                  </dd>
                ))}
              </div>
              {u.repos.length > 0 && (
                <div className="flex gap-1.5">
                  <dt>{t("pl.repos")}</dt>
                  <dd className="text-foreground font-mono">{u.repos.join(", ")}</dd>
                </div>
              )}
              {u.depends_on.length > 0 && (
                <div className="flex min-w-0 gap-1.5">
                  <dt className="shrink-0">{t("pl.after")}</dt>
                  <dd className="text-foreground min-w-0">{u.depends_on.map(nameOf).join(", ")}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
        {editable && (
          <div className="-mt-1 -mr-2 flex shrink-0">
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
              disabled={at === units.length - 1}
              aria-label={t("sp.down")}
              title={t("sp.down")}
              onClick={() => onMove(1)}
            >
              <ArrowDown />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={units.length === 1}
              aria-label={t("sp.remove")}
              title={t("sp.remove")}
              onClick={onRemove}
            >
              <Trash2 />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-expanded={open}
              aria-label={t(open ? "sp.close" : "sp.edit")}
              title={t(open ? "sp.close" : "sp.edit")}
              onClick={onOpen}
            >
              <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
            </Button>
          </div>
        )}
      </div>
      {open && (
        <div className="mt-4 space-y-4 sm:pl-9">
          <label className="block">
            <span className={LABEL}>{t("in.titleLabel")}</span>
            <input
              value={u.title}
              maxLength={160}
              onChange={(e) => onChange({ title: e.target.value })}
              className={cn(field, "h-9")}
            />
          </label>
          <label className="block">
            <span className={LABEL}>{t("pl.shows")}</span>
            <textarea
              rows={3}
              value={u.description}
              maxLength={4000}
              onChange={(e) => onChange({ description: e.target.value })}
              className={cn(field, "py-2 leading-relaxed")}
            />
          </label>
          {criteria.length > 0 && (
            <fieldset>
              <legend className={LABEL}>{t("pl.criteria")}</legend>
              <div className="bg-background max-h-56 divide-y overflow-y-auto rounded-lg border">
                {criteria.map((c) => {
                  const on = u.criteria.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className="hover:bg-muted/60 flex cursor-pointer items-start gap-3 px-3 py-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          onChange({
                            criteria: criteria.map((x) => x.id).filter((x) => toggled(u.criteria, c.id).includes(x)),
                          })
                        }
                        className="accent-primary mt-0.5 size-4 shrink-0 cursor-pointer"
                      />
                      <span className="text-muted-foreground w-8 shrink-0 font-mono text-xs leading-5">{c.id}</span>
                      <span className="min-w-0">{c.text}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}
          {repos.length > 0 && (
            <fieldset>
              <legend className={LABEL}>{t("pl.repos")}</legend>
              <div className="flex flex-wrap gap-2">
                {repos.map((r) => (
                  <Chip key={r} on={u.repos.includes(r)} onClick={() => onChange({ repos: toggled(u.repos, r) })}>
                    {r}
                  </Chip>
                ))}
              </div>
            </fieldset>
          )}
          {others.length > 0 && (
            <fieldset>
              <legend className={LABEL}>{t("sp.dependsOn")}</legend>
              <div className="flex flex-wrap gap-2">
                {others.map((o) => {
                  const on = u.depends_on.includes(o.key);
                  const depends_on = toggled(u.depends_on, o.key);
                  const circle = !on && !!cycleIn(units.map((x) => (x.key === u.key ? { ...x, depends_on } : x)));
                  return (
                    <Chip
                      key={o.key}
                      on={on}
                      disabled={circle}
                      title={circle ? t("sp.circle") : undefined}
                      onClick={() => onChange({ depends_on })}
                    >
                      {nameOf(o.key)}
                    </Chip>
                  );
                })}
              </div>
            </fieldset>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={onSplit}>
              <SplitIcon />
              {t("pl.split")}
            </Button>
            {others.length > 0 && (
              <Select
                value=""
                onChange={onMerge}
                ariaLabel={t("sp.merge")}
                menuWidth={360}
                options={others.map((o) => ({ value: o.key, label: nameOf(o.key) }))}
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
        </div>
      )}
    </li>
  );
}

function Chip({
  on,
  disabled,
  title,
  onClick,
  children,
}: {
  on: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        "focus-visible:ring-ring/40 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:size-3 [&>svg]:shrink-0",
        on ? "border-primary bg-primary/10" : "hover:bg-muted",
      )}
    >
      {on && <Check />}
      <span className="truncate">{children}</span>
    </button>
  );
}
