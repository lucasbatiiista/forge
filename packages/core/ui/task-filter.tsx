"use client";
/* Filtering the tasks (the Jira/Linear pattern): a "Filter" button opens a popover with every criterion (text, status,
   priority, due, labels); "Apply" applies them, and the active ones show as chips under the toolbar, each removable,
   with "Clear filters". Criteria combine with AND; the choices inside one criterion combine with OR (labels: the task
   has any of them). */
import { t } from "@forge/shared";
import { Check, ListFilter, Search, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { MAKERS, type Maker, madeByIs, makerName } from "./made-by";
import { type Board, CATEGORY_DOT, colName, LabelChip, PRIORITY_CLS, type Task } from "./tasks";

export type DueFilter = "late" | "week" | "none" | "any";
export type TaskFilter = {
  text: string;
  statuses: string[];
  priorities: string[];
  due: DueFilter | null;
  labels: string[];
  madeBy: Maker | null;
};
export const NO_FILTER: TaskFilter = { text: "", statuses: [], priorities: [], due: null, labels: [], madeBy: null };
export const NO_STATUS = ""; // a task's column when it has no status yet

export const filterCount = (f: TaskFilter) =>
  (f.text.trim() ? 1 : 0) +
  (f.statuses.length ? 1 : 0) +
  (f.priorities.length ? 1 : 0) +
  (f.due ? 1 : 0) +
  (f.labels.length ? 1 : 0) +
  (f.madeBy ? 1 : 0);

export function applyFilter(tasks: Task[], f: TaskFilter): Task[] {
  if (!filterCount(f)) return tasks;
  const q = f.text.trim().toLowerCase();
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const days = (d: string) => Math.round((new Date(`${d}T12:00:00`).getTime() - today.getTime()) / 86_400_000);
  return tasks.filter((x) => {
    if (q && !x.title.toLowerCase().includes(q) && !x.body.toLowerCase().includes(q)) return false;
    if (f.statuses.length && !f.statuses.includes(x.column)) return false;
    if (f.priorities.length && !f.priorities.includes(x.priority ?? "none")) return false;
    if (f.labels.length && !f.labels.some((l) => x.labels.includes(l))) return false;
    if (!madeByIs(f.madeBy, x.madeBy)) return false;
    if (f.due === "none" && x.due) return false;
    if (f.due === "any" && !x.due) return false;
    if (f.due === "late" && !(x.due && days(x.due) < 0)) return false;
    if (f.due === "week" && !(x.due && days(x.due) >= 0 && days(x.due) <= 7)) return false;
    return true;
  });
}

const PRIORITIES = ["high", "medium", "low", "none"] as const;
const DUES: DueFilter[] = ["late", "week", "any", "none"];
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export function FilterButton({
  board,
  value,
  onChange,
}: {
  board: Board;
  value: TaskFilter;
  onChange: (f: TaskFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const anchor = useRef<HTMLButtonElement>(null);
  const n = filterCount(value);
  const allLabels = [...new Set(board.tasks.flatMap((x) => x.labels))].sort((a, z) => a.localeCompare(z));
  const statuses = [
    { id: NO_STATUS, name: t("tk.noStatus"), dot: "border border-dashed border-muted-foreground/60" },
    ...board.columns.map((c) => ({ id: c.id, name: colName(c), dot: CATEGORY_DOT[c.category] })),
  ];
  const apply = () => {
    onChange({ ...draft, text: draft.text.trim() });
    setOpen(false);
  };

  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="outline"
        onClick={() => {
          setDraft(value);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        className={cn(n > 0 && "border-primary/50 text-primary")}
      >
        <ListFilter />
        {t("tf.filter")}
        {n > 0 && (
          <span className="bg-primary text-primary-foreground grid size-4.5 place-items-center rounded-full text-[0.65rem] tabular-nums">
            {n}
          </span>
        )}
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} width={340} align="end">
        <div
          className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.target as Element).tagName === "INPUT") {
              e.preventDefault();
              apply();
            }
          }}
        >
          <div className="relative">
            <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <input
              autoFocus
              value={draft.text}
              onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
              placeholder={t("tf.searchPh")}
              className="bg-background focus-visible:ring-ring/40 focus-visible:border-ring h-9 w-full rounded-lg border pr-3 pl-9 text-sm outline-none focus-visible:ring-3"
            />
          </div>
          <Group title={t("tf.status")}>
            {statuses.map((s) => (
              <Choice
                key={s.id || "none"}
                on={draft.statuses.includes(s.id)}
                onClick={() => setDraft({ ...draft, statuses: toggle(draft.statuses, s.id) })}
              >
                <span className={cn("size-2 shrink-0 rounded-full", s.dot)} />
                {s.name}
              </Choice>
            ))}
          </Group>
          <Group title={t("tk.priority")}>
            {PRIORITIES.map((p) => (
              <Choice
                key={p}
                on={draft.priorities.includes(p)}
                onClick={() => setDraft((d) => ({ ...d, priorities: toggle(d.priorities, p) }))}
              >
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[0.7rem] font-medium",
                    p === "none" ? "bg-muted text-muted-foreground" : PRIORITY_CLS[p],
                  )}
                >
                  {t(`tk.pr.${p}`)}
                </span>
              </Choice>
            ))}
          </Group>
          <Group title={t("tk.due")}>
            {DUES.map((d) => (
              <Choice
                key={d}
                on={draft.due === d}
                onClick={() => setDraft((x) => ({ ...x, due: x.due === d ? null : d }))}
              >
                {t(`tf.due.${d}`)}
              </Choice>
            ))}
          </Group>
          <Group title={t("tk.labels")}>
            {allLabels.length === 0 ? (
              <span className="text-muted-foreground text-xs">{t("tf.noLabels")}</span>
            ) : (
              allLabels.map((l) => (
                <Choice
                  key={l}
                  on={draft.labels.includes(l)}
                  onClick={() => setDraft((d) => ({ ...d, labels: toggle(d.labels, l) }))}
                >
                  <LabelChip name={l} />
                </Choice>
              ))
            )}
          </Group>
          <MakerGroup value={draft.madeBy} onChange={(madeBy) => setDraft((d) => ({ ...d, madeBy }))} />
        </div>
        <div className="bg-muted/30 flex shrink-0 items-center gap-2 border-t px-4 py-3">
          <button
            type="button"
            onClick={() => setDraft(NO_FILTER)}
            disabled={!filterCount(draft)}
            className="text-muted-foreground hover:text-foreground cursor-pointer text-sm disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("tf.clear")}
          </button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(false)}>
            {t("tc.cancel")}
          </Button>
          <Button size="sm" onClick={apply}>
            {t("tf.apply")}
          </Button>
        </div>
      </Popover>
    </>
  );
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-muted-foreground text-[0.68rem] font-semibold tracking-wide uppercase">{title}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

/* who created it: one or the other, or both when none is chosen */
export function MakerGroup({ value, onChange }: { value: Maker | null; onChange: (m: Maker | null) => void }) {
  return (
    <Group title={t("mb.title")}>
      {MAKERS.map((m) => (
        <Choice key={m} on={value === m} onClick={() => onChange(value === m ? null : m)}>
          {makerName(m)}
        </Choice>
      ))}
    </Group>
  );
}

export function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors",
        on ? "border-primary/60 bg-primary/8 text-foreground" : "hover:bg-muted text-foreground/85",
      )}
    >
      {on && <Check className="text-primary size-3" />}
      {children}
    </button>
  );
}

/* the active filters, under the toolbar: one chip per criterion, removable, and "Clear filters" */
export function ActiveFilters({
  board,
  value,
  onChange,
  shown,
  total,
}: {
  board: Board;
  value: TaskFilter;
  onChange: (f: TaskFilter) => void;
  shown: number;
  total: number;
}) {
  const status = (id: string) =>
    id === NO_STATUS
      ? t("tk.noStatus")
      : (() => {
          const c = board.columns.find((x) => x.id === id);
          return c ? colName(c) : id;
        })();
  const chips: { key: string; label: string; values: string; clear: Partial<TaskFilter> }[] = [];
  if (value.text.trim())
    chips.push({ key: "text", label: t("tf.text"), values: `“${value.text.trim()}”`, clear: { text: "" } });
  if (value.statuses.length)
    chips.push({
      key: "st",
      label: t("tf.status"),
      values: value.statuses.map(status).join(", "),
      clear: { statuses: [] },
    });
  if (value.priorities.length)
    chips.push({
      key: "pr",
      label: t("tk.priority"),
      values: value.priorities.map((p) => t(`tk.pr.${p}`)).join(", "),
      clear: { priorities: [] },
    });
  if (value.due) chips.push({ key: "due", label: t("tk.due"), values: t(`tf.due.${value.due}`), clear: { due: null } });
  if (value.labels.length)
    chips.push({ key: "lb", label: t("tk.labels"), values: value.labels.join(", "), clear: { labels: [] } });
  if (value.madeBy)
    chips.push({ key: "mb", label: t("mb.title"), values: makerName(value.madeBy), clear: { madeBy: null } });
  return (
    <AnimatePresence initial={false}>
      {chips.length > 0 && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className="overflow-hidden"
        >
          <div className="flex flex-wrap items-center gap-2 pb-1">
            <AnimatePresence initial={false}>
              {chips.map((c) => (
                <motion.span
                  key={c.key}
                  layout
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.15 }}
                  className="bg-card inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border pr-1 pl-2.5 text-xs shadow-xs"
                >
                  <span className="text-muted-foreground shrink-0">{c.label}:</span>
                  <span className="truncate font-medium">{c.values}</span>
                  <button
                    type="button"
                    aria-label={t("tf.remove", { name: c.label })}
                    onClick={() => onChange({ ...value, ...c.clear })}
                    className="text-muted-foreground hover:text-foreground hover:bg-muted grid size-5 shrink-0 cursor-pointer place-items-center rounded-md"
                  >
                    <X className="size-3" />
                  </button>
                </motion.span>
              ))}
            </AnimatePresence>
            <span className="text-muted-foreground text-xs tabular-nums">{t("tf.showing", { shown, total })}</span>
            <button
              type="button"
              onClick={() => onChange(NO_FILTER)}
              className="text-muted-foreground hover:text-foreground cursor-pointer text-xs underline-offset-2 hover:underline"
            >
              {t("tf.clearAll")}
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
