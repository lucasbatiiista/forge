/* The Home computed when read (D179, D184): groups, order, signals and summary. The clock is injected. */
import type { RawProject } from "./home.ts";
import { DEFAULT_LIMITS, type HomeData, type Limits, type ProjectView, type Signal } from "./types.ts";

const DAY = 86_400_000;

/* Calendar days from `from` to `to`, by the local calendar date of each. */
function calendarDays(from: Date, to: Date): number {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / DAY);
}

function localDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/* ISO timestamp with the local offset, so "now" reads like the dev's clock. */
export function isoLocal(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

export interface ComputeInput {
  projects: RawProject[];
  machine: string;
  now: Date;
  limits?: Limits;
  /* the Projects screen also lists archived projects; the Home does not */
  includeArchived?: boolean;
}

export function computeHome({
  projects,
  machine,
  now,
  limits = DEFAULT_LIMITS,
  includeArchived = false,
}: ComputeInput): HomeData {
  const views: ProjectView[] = [];
  for (const raw of projects) {
    const r = raw.result;
    const p = r.ok ? r.pulse : r.partial;
    const status = p.status ?? "active";
    if (status === "archived" && !includeArchived) continue;
    const signals: Signal[] = [];
    if (!r.ok) signals.push({ kind: "invalid-pulse", reason: r.reason });

    let lastSession: ProjectView["lastSession"] = null;
    if (p.updated && !Number.isNaN(Date.parse(p.updated))) {
      const days = Math.max(0, calendarDays(new Date(p.updated), now));
      lastSession = { at: p.updated, source: "pulse", days };
      if (status === "active" && days >= limits.coolingDays) signals.push({ kind: "cooling", days });
    }
    if (p.deadline && /^\d{4}-\d{2}-\d{2}$/.test(p.deadline) && status !== "paused" && status !== "archived") {
      const left = calendarDays(now, localDate(p.deadline));
      if (left < 0) signals.push({ kind: "overdue", days: -left });
      else if (left <= limits.deadlineHorizonDays) signals.push({ kind: "due-soon", days: left });
    }
    views.push({
      id: raw.id,
      name: p.name ?? raw.id,
      status,
      headline: p.headline ?? "",
      deadline: p.deadline ?? null,
      waitingOn: p.waitingOn ?? null,
      summary: p.summary ?? "",
      summaryAt: p.summaryAt ?? null,
      summaryMachine: p.summaryMachine ?? null,
      madeBy: p.madeBy ?? null,
      lastSession,
      signals,
      contributions: {},
    });
  }

  const rank = { active: 0, waiting: 1, planned: 2, paused: 3, archived: 4 } as const;
  const overdue = (v: ProjectView) => v.signals.find((s) => s.kind === "overdue")?.days ?? -1;
  views.sort((a, b) => {
    if (a.status !== b.status) return rank[a.status] - rank[b.status];
    if (a.status === "active") {
      const o = overdue(b) - overdue(a);
      if (o !== 0) return o;
      if (a.deadline !== b.deadline)
        return a.deadline === null ? 1 : b.deadline === null ? -1 : a.deadline < b.deadline ? -1 : 1;
      const la = a.lastSession?.at ? Date.parse(a.lastSession.at) : 0;
      const lb = b.lastSession?.at ? Date.parse(b.lastSession.at) : 0;
      if (la !== lb) return lb - la;
    }
    return a.name.localeCompare(b.name);
  });

  const active = views.filter((v) => v.status === "active").length;
  const has = (k: Signal["kind"]) => views.filter((v) => v.signals.some((s) => s.kind === k)).length;
  return {
    machine: { name: machine },
    now: isoLocal(now),
    limits,
    summary: {
      active,
      overWip: limits.wipEnabled !== false && active > limits.wipLimit, // absent means on (the D184 default)
      dueSoon: views.filter((v) => v.signals.some((s) => s.kind === "due-soon" || s.kind === "overdue")).length,
      cooling: has("cooling"),
      invalid: has("invalid-pulse"),
    },
    projects: views,
    /* Not faked (D190, D191): no hook capture yet, no modules installed, no sync. */
    unavailable: ["unclosed-session", "flow", "memory", "library", "sync"],
  };
}
