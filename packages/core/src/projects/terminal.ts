/* Terminal view of the Home (FL-HOME-01). Colors only on a TTY, NO_COLOR respected. */
import { t } from "@forge/shared";
import type { HomeData, ProjectView, Signal } from "./types.ts";

export function useColor(stream: { isTTY?: boolean } = process.stdout, env = process.env): boolean {
  return Boolean(stream.isTTY) && !env.NO_COLOR;
}

export function signalText(s: Signal): string {
  switch (s.kind) {
    case "cooling":
      return `⚠ ${t("signal.cooling")} (${s.days}d)`;
    case "overdue":
      return `⚠ ${t("signal.overdue", { days: s.days })}`;
    case "due-soon":
      return s.days === 0 ? t("signal.dueToday") : t("signal.dueSoon", { days: s.days });
    case "invalid-pulse":
      return `⚠ ${t("signal.invalid", { reason: s.reason })}`;
  }
}

export function renderTerminal(d: HomeData, color = useColor()): string {
  const c = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const bold = (s: string) => c("1", s);
  const dim = (s: string) => c("2", s);
  const amber = (s: string) => c("33", s);
  const date = new Date(d.now).toLocaleDateString("en", { month: "short", day: "numeric" });
  const width =
    Math.max(
      12,
      ...d.projects.filter((p) => p.status !== "paused" && p.status !== "planned").map((p) => p.name.length),
    ) + 2;
  const pad = (s: string) => s.padEnd(width);
  const warn = (p: ProjectView) => p.signals.some((s) => s.kind !== "due-soon");
  const sigs = (p: ProjectView) => p.signals.map(signalText).join(" · ");
  const ago = (p: ProjectView) =>
    !p.lastSession ? "—" : p.lastSession.days === 0 ? "today" : `${p.lastSession.days}d`;

  const out: string[] = [];
  out.push(`${bold(`⌂ ${t("home.title")}`)} · ${d.machine.name} · ${date}`);
  const active = d.projects.filter((p) => p.status === "active");
  out.push(
    "",
    bold(`${t("home.active")} (${d.limits.wipEnabled ? `${active.length}/${d.limits.wipLimit}` : active.length})`) +
      (d.summary.overWip ? amber("  over the WIP limit") : ""),
  );
  for (const p of active) {
    const line = `  ${pad(p.name)}${p.headline || dim("—")} · ${ago(p)}`;
    out.push(warn(p) ? amber(line) : line);
    if (p.signals.length) out.push(`  ${pad("")}${warn(p) ? amber(sigs(p)) : sigs(p)}`);
  }
  const waiting = d.projects.filter((p) => p.status === "waiting");
  if (waiting.length) {
    out.push("", bold(t("home.waiting")));
    for (const p of waiting) out.push(`  ${pad(p.name)}${p.waitingOn ?? ""}`);
  }
  const due = d.projects.filter(
    (p) => p.deadline && p.signals.some((s) => s.kind === "due-soon" || s.kind === "overdue"),
  );
  if (due.length) {
    out.push("", bold(t("home.dueSoon")));
    for (const p of due) out.push(`  ${p.deadline}  ${p.name}`);
  }
  const paused = d.projects.filter((p) => p.status === "paused");
  const planned = d.projects.filter((p) => p.status === "planned");
  out.push(
    "",
    dim(`${planned.length ? `${t("home.planned")}: ${planned.length} · ` : ""}${t("home.paused")}: ${paused.length}`),
    "",
    dim(t("home.tip")),
  );
  return out.join("\n");
}
