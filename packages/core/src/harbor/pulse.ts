/* pulse.md (D189): YAML frontmatter + "## State" and "## Open questions". */
import { STATUSES, type Pulse, type Status } from "./types.ts";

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
      out[current] += line + "\n";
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
  const openRaw = body["open questions"] ?? "";
  const partial: Partial<Pulse> = {
    name: str(fm.name) ?? undefined,
    next: str(fm.next) ?? "",
    deadline: str(fm.deadline),
    waitingOn: str(fm.waiting_on),
    updated: str(fm.updated),
    machine: str(fm.machine),
    state: body["state"] ?? "",
    openQuestions: openRaw
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
      .filter(Boolean),
  };
  const status = str(fm.status) ?? "active";
  if (!(STATUSES as readonly string[]).includes(status)) return { ok: false, reason: `unknown status "${status}"`, partial };
  partial.status = status as Status;
  if (!partial.name) return { ok: false, reason: "missing name", partial };
  if (status === "active" && !partial.next) return { ok: false, reason: "an active project needs a next step", partial };
  if (status === "waiting" && !partial.waitingOn) return { ok: false, reason: "a waiting project needs waiting_on", partial };
  if (partial.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(partial.deadline)) return { ok: false, reason: "deadline must be an ISO date (YYYY-MM-DD)", partial };
  if (partial.updated && Number.isNaN(Date.parse(partial.updated))) return { ok: false, reason: "updated must be an ISO timestamp", partial };
  return { ok: true, pulse: partial as Pulse };
}
