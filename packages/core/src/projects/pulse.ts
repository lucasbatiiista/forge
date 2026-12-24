/* pulse.md (D189): YAML frontmatter + "## Summary". The summary is a headline (frontmatter `headline`) and a markdown
   description (the "## Summary" section), written by the AI model from the project and its tasks; there is no "next
   step". Older files are read as they are (`next` as the headline, "## State" as the summary) and are
   converted on their next save; an "## Open questions" section is dropped then too. */
import { agentNow, madeByIn } from "./made-by.ts";
import { type Pulse, STATUSES, type Status } from "./types.ts";

export type PulseResult = { ok: true; pulse: Pulse } | { ok: false; reason: string; partial: Partial<Pulse> };

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).trim();
  return s === "" ? null : s;
}

function sections(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      current = h[1]!.toLowerCase();
      out[current] = "";
    } else if (current) {
      out[current] += `${line}\n`;
    }
  }
  for (const k of Object.keys(out)) out[k] = out[k]!.trim();
  return out;
}

export function parsePulse(text: string): PulseResult {
  const m = FRONTMATTER.exec(text);
  if (!m) return { ok: false, reason: "missing frontmatter", partial: {} };
  let fm: Record<string, unknown>;
  try {
    const parsed = Bun.YAML.parse(m[1]!);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a mapping");
    fm = parsed as Record<string, unknown>;
  } catch (e) {
    return { ok: false, reason: `invalid YAML: ${(e as Error).message}`, partial: {} };
  }
  const body = sections(m[2] ?? "");
  const partial: Partial<Pulse> = {
    name: str(fm.name) ?? undefined,
    headline: str(fm.headline) ?? str(fm.next) ?? "",
    deadline: str(fm.deadline),
    waitingOn: str(fm.waiting_on),
    updated: str(fm.updated),
    machine: str(fm.machine),
    /* older files did not date the summary by itself */
    summaryAt: str(fm.summary_updated) ?? str(fm.updated),
    summaryMachine: str(fm.summary_machine) ?? str(fm.machine),
    madeBy: madeByIn(fm.made_by),
    summary: body.summary ?? body.state ?? "",
  };
  const status = str(fm.status) ?? "active";
  if (!(STATUSES as readonly string[]).includes(status))
    return { ok: false, reason: `unknown status "${status}"`, partial };
  partial.status = status as Status;
  if (!partial.name) return { ok: false, reason: "missing name", partial };
  if (status === "waiting" && !partial.waitingOn)
    return { ok: false, reason: "a waiting project needs waiting_on", partial };
  if (partial.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(partial.deadline))
    return { ok: false, reason: "deadline must be an ISO date (YYYY-MM-DD)", partial };
  if (partial.updated && Number.isNaN(Date.parse(partial.updated)))
    return { ok: false, reason: "updated must be an ISO timestamp", partial };
  return { ok: true, pulse: partial as Pulse };
}

/* ---------- writing (one core path: the UI today, `forge pulse submit` and `forge project …` later) ----------
   Patches the pulse instead of regenerating it: unknown frontmatter keys and body sections other than
   "## Summary" stay as they were (people and agents may write them). */

export interface PulsePatch {
  name?: string;
  status?: Status;
  headline?: string;
  deadline?: string | null;
  waitingOn?: string | null;
  summary?: string;
}

const FM_KEYS: Record<string, keyof PulsePatch> = {
  name: "name",
  status: "status",
  headline: "headline",
  deadline: "deadline",
  waiting_on: "waitingOn",
};

/* Every string is written double-quoted (JSON is valid YAML), so text starting with !, -, #, : … stays text. */
const yamlValue = (v: unknown) => (typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

function splitSections(body: string): { preamble: string; sections: { title: string; text: string }[] } {
  const lines = body.split(/\r?\n/);
  const sections: { title: string; text: string }[] = [];
  const pre: string[] = [];
  for (const line of lines) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) sections.push({ title: h[1]!, text: "" });
    else if (sections.length) sections[sections.length - 1]!.text += `${line}\n`;
    else pre.push(line);
  }
  return { preamble: pre.join("\n").trim(), sections };
}

export function renderPulse(
  previous: string | null,
  patch: PulsePatch,
  stamp: { updated: string; machine: string },
  auto = false, // written by itself: nobody worked on the project
): string {
  let fm: Record<string, unknown> = {};
  let body = "";
  if (previous) {
    const m = FRONTMATTER.exec(previous);
    if (m) {
      const parsed = Bun.YAML.parse(m[1]!);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        fm = { ...(parsed as Record<string, unknown>) };
      body = m[2] ?? "";
    } else body = previous;
  }
  fm.schema ??= 1;
  if (previous === null && agentNow()) fm.made_by = agentNow();
  /* older files: `next` becomes the headline, "## State" the summary */
  if ("next" in fm) {
    if (!("headline" in fm) && typeof fm.next === "string" && fm.next.trim()) fm.headline = fm.next;
    delete fm.next;
  }
  for (const [key, field] of Object.entries(FM_KEYS)) {
    if (!(field in patch)) continue;
    const v = patch[field];
    if (v === null || v === undefined || v === "") delete fm[key];
    else fm[key] = v;
  }
  /* the summary has its own date, which no other change renews */
  if (patch.headline !== undefined || patch.summary !== undefined) {
    fm.summary_updated = stamp.updated;
    fm.summary_machine = stamp.machine;
  } else if (!fm.summary_updated && fm.headline && fm.updated) {
    fm.summary_updated = fm.updated;
    if (fm.machine) fm.summary_machine = fm.machine;
  }
  if (!auto) {
    fm.updated = stamp.updated;
    fm.machine = stamp.machine;
  }
  const order = [
    ...["schema", "name", "status", "headline", "deadline", "waiting_on"],
    ...["summary_updated", "summary_machine", "updated", "machine"],
  ];
  const keys = [...order.filter((k) => k in fm), ...Object.keys(fm).filter((k) => !order.includes(k))];
  const head = keys
    .map((k) => `${k}: ${yamlValue(fm[k] instanceof Date ? (fm[k] as Date).toISOString() : fm[k])}`)
    .join("\n");

  const { preamble, sections } = splitSections(body);
  const set = (title: string, text: string | undefined) => {
    if (text === undefined) return;
    const found = sections.find((s) => s.title.toLowerCase() === title.toLowerCase());
    if (found) found.text = text;
    else sections.push({ title, text });
  };
  const old = sections.findIndex((s) => s.title.toLowerCase() === "state");
  if (old !== -1) {
    if (sections.some((s) => s.title.toLowerCase() === "summary")) sections.splice(old, 1);
    else sections[old]!.title = "Summary";
  }
  set("Summary", patch.summary?.trim());
  const oq = sections.findIndex((s) => s.title.toLowerCase() === "open questions");
  if (oq !== -1) sections.splice(oq, 1);
  if (!sections.some((s) => s.title.toLowerCase() === "summary")) sections.unshift({ title: "Summary", text: "" });
  const out = [preamble, ...sections.map((s) => `## ${s.title}\n${s.text.trim()}`)]
    .filter((x) => x !== "")
    .join("\n\n");
  return `---\n${head}\n---\n\n${out}\n`;
}
