/* The activity log: every change leaves a trace, deletions included.
   One JSON Lines file per day per machine, in the scope's own folder: projects/<id>/activity/<YYYY-MM-DD>-<machine>.jsonl
   (loose scopes: <looseRoot>/activity/). A machine only ever writes its own files, so git sync never conflicts on it.
   Kept forever. Repeated edits of the same item on the same machine within 10 minutes merge into one event. */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAgent } from "../flow/types.ts";
import { isLoose, looseRoot } from "./areas.ts";
import { readMachineName } from "./home.ts";
import { agentNow } from "./made-by.ts";
import { taskLabel } from "./title.ts";

export type ActivityKind =
  | "project.created"
  | "project.renamed" // the id (folder) changed: from → to
  | "project.name" // the display name changed: from → to
  | "project.status" // from → to
  | "project.deadline" // to (null = removed)
  | "project.waiting" // to: on whom
  | "project.summary" // the summary (headline + description) was written
  | "project.settings" // fields: description, repos, sync, folder
  | "project.image" // to: "set" | "removed"
  | "project.area" // from → to
  | "board.statuses" // the board's statuses changed
  | "task.created"
  | "task.edited" // fields: title, body, priority, due, labels (merged within 10 min)
  | "task.status" // from → to (status names)
  | "task.deleted"
  | "task.restored"
  | "comment.added"
  | "comment.edited"
  | "comment.deleted"
  | "comment.restored"
  | "note.created"
  | "note.edited" // merged within 10 min
  | "note.renamed" // from → to (same folder)
  | "note.moved" // from → to (another folder, or another project with `project`)
  | "note.deleted"
  | "note.restored"
  | "file.added" // merged within 10 min in the same folder: n files
  | "file.renamed"
  | "file.moved"
  | "file.deleted"
  | "file.restored"
  | "folder.created" // of notes or of files
  | "folder.renamed"
  | "folder.moved"
  | "folder.deleted"
  | "folder.restored"
  | "intent.created"
  | "intent.canceled"
  | "intent.reopened"
  | "intent.proposed"
  | "intent.profile"
  | "intent.dividing" // the user chose to split it
  | "intent.kept_one" // and changed their mind
  | "intent.asked"
  | "intent.answered"
  | "intent.commented" // beside the answers
  | "intent.facts" // what the agent found by itself
  | "intent.interviewed" // the interview is over
  | "intent.level" // how much of the technical decisions goes through the user
  | "intent.submitted" // a version of the requirements, the Spec or the work plan
  | "intent.reviewed" // by another agent; `to`: how many findings
  | "intent.approved"
  | "intent.building" // the construction started; `to`: its mode
  | "intent.built" // every work unit is done; `to`: the branch
  | "unit.done"
  | "unit.waiting" // for the user to read its change
  | "unit.commands" // for the user to confirm what checks a repo that it started
  | "unit.blocked"
  | "unit.approved"
  | "unit.changes"
  | "repo.created" // for the construction; `to`: its name
  | "closing.waiting" // for the user to try what was built
  | "closing.merging" // for the user to merge it
  | "closing.blocked"
  | "closing.approved" // the user tried it and it is right
  | "closing.changes" // or not
  | "intent.closed" // it is in the main branch; `to`: its name
  | "intent.changes" // asked for on them
  | "intent.split_proposed"
  | "intent.split"
  | "intent.related"
  | "intent.released"
  | "intent.held";

export interface ActivityRef {
  task?: string; // task id
  title?: string; // task or intent title at the time
  path?: string; // note, file or folder path at the time
  intent?: string; // the intent's folder name, e.g. "0012-monthly-transactions"
  unit?: string; // the title of a work unit of the intent
  via?: string; // what made the change on an intent: "ui", "cli" or the agent's name
  project?: string; // the other project of a cross-project move
  doc?: "spec" | "plan" | "diagnosis" | "mini"; // what was submitted, approved or asked to change; without it, an intent's requirements
  way?: "to" | "from"; // a cross-project move: went to `project`, or came from it
}

export interface ActivityEvent {
  at: string; // ISO timestamp
  machine: string;
  by?: string; // the agent that did it; without it, the user
  kind: ActivityKind;
  ref?: ActivityRef;
  from?: string | null;
  to?: string | null;
  fields?: string[];
  n?: number; // how many changes merged into this event (absent = 1)
}

/* the scope id the event belongs to, added when reading */
export type ScopedEvent = ActivityEvent & { scope: string };

const USERS = new Set<ActivityKind>([
  "intent.building",
  "unit.approved",
  "unit.changes",
  "repo.created",
  "closing.approved",
  "closing.changes",
  "intent.closed",
  "intent.profile",
  "intent.dividing",
  "intent.kept_one",
  "intent.answered",
  "intent.commented",
  "intent.level",
  "intent.approved",
  "intent.changes",
  "intent.split",
  "intent.canceled",
  "intent.reopened",
  "intent.released",
  "intent.held",
]);
const MERGE_MS = 10 * 60_000;
const MERGES = new Set<ActivityKind>(["task.edited", "note.edited", "comment.edited", "file.added"]);

const scopeRoot = (home: string, id: string) => (isLoose(id) ? looseRoot(home, id) : join(home, "projects", id));
export const activityDir = (home: string, id: string) => join(scopeRoot(home, id), "activity");

const machineSlug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "machine";

const localDay = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const sameRef = (a?: ActivityRef, b?: ActivityRef) => (a?.task ?? a?.path) === (b?.task ?? b?.path);

const folderOf = (r?: ActivityRef) => r?.path?.split("/").slice(0, -1).join("/");

/* Writes one event. Never throws: a failed log must never undo or block the change it describes. */
export function logActivity(
  home: string,
  id: string,
  ev: Omit<ActivityEvent, "at" | "machine" | "by">,
  now = new Date(),
) {
  try {
    const machine = readMachineName(home);
    const dir = activityDir(home, id);
    if (!isLoose(id) && !existsSync(scopeRoot(home, id))) return;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${localDay(now)}-${machineSlug(machine)}.jsonl`);
    /* what the user decides on an intent may come through an agent's chat: its `via` says so, and it is not the agent's */
    const by = USERS.has(ev.kind) ? null : (agentNow() ?? (ev.ref?.via && isAgent(ev.ref.via) ? ev.ref.via : null));
    const event: ActivityEvent = { at: now.toISOString(), machine, ...(by ? { by } : {}), ...clean(ev) };
    if (MERGES.has(ev.kind) && existsSync(file)) {
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      const last = parse(lines.at(-1));
      if (
        last &&
        last.kind === ev.kind &&
        (last.by ?? null) === by &&
        (sameRef(last.ref, ev.ref) || (ev.kind === "file.added" && folderOf(last.ref) === folderOf(ev.ref))) &&
        now.getTime() - Date.parse(last.at) < MERGE_MS
      ) {
        const fields = [...new Set([...(last.fields ?? []), ...(ev.fields ?? [])])];
        const merged: ActivityEvent = {
          ...last,
          at: event.at,
          ref: { ...last.ref, ...ev.ref },
          ...(fields.length ? { fields } : {}),
          n: (last.n ?? 1) + 1,
        };
        lines[lines.length - 1] = JSON.stringify(merged);
        writeFileSync(file, `${lines.join("\n")}\n`);
        return;
      }
    }
    appendFileSync(file, `${JSON.stringify(event)}\n`);
  } catch {
    /* see above */
  }
}

/* drops empty keys so the lines stay short */
function clean(ev: Omit<ActivityEvent, "at" | "machine" | "by">): Omit<ActivityEvent, "at" | "machine" | "by"> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ev)) {
    if (v === undefined) continue;
    if (Array.isArray(v) && !v.length) continue;
    if (k === "ref" && v && typeof v === "object") {
      const ref = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== ""));
      if (Object.keys(ref).length) out.ref = ref;
      continue;
    }
    out[k] = v;
  }
  return out as Omit<ActivityEvent, "at" | "machine" | "by">;
}

function parse(line: string | undefined): ActivityEvent | null {
  if (!line) return null;
  try {
    const o = JSON.parse(line) as ActivityEvent;
    return o && typeof o.at === "string" && typeof o.kind === "string" ? o : null;
  } catch {
    return null;
  }
}

const FILE_RE = /^(\d{4}-\d{2}-\d{2})-[a-z0-9-]+\.jsonl$/;

/* The scope's events, newest first. Reads day files from the newest until `limit` events older than `before` are
   found (files of every machine). A broken line is skipped. */
export function readActivity(home: string, id: string, limit = 50, before?: string): ScopedEvent[] {
  const dir = activityDir(home, id);
  if (!existsSync(dir)) return [];
  const cut = before ? Date.parse(before) : Number.POSITIVE_INFINITY;
  const byDay = new Map<string, string[]>();
  for (const f of readdirSync(dir)) {
    const m = FILE_RE.exec(f);
    if (!m) continue;
    byDay.set(m[1]!, [...(byDay.get(m[1]!) ?? []), f]);
  }
  const out: ScopedEvent[] = [];
  /* what is said of an intent goes with it when the user deletes it (flow/delete.ts), and comes back with it */
  const there = new Map<string, boolean>();
  const isThere = (ref: string) => {
    if (!there.has(ref)) there.set(ref, existsSync(join(dirname(dir), "work", ref)));
    return there.get(ref)!;
  };
  /* a day file can hold events a few hours past its local day; read one day beyond the limit to keep the order */
  let extra = 1;
  for (const day of [...byDay.keys()].sort().reverse()) {
    for (const f of byDay.get(day)!) {
      for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
        const ev = parse(line);
        if (ev && Date.parse(ev.at) < cut && (!ev.ref?.intent || isThere(ev.ref.intent)))
          out.push({ ...ev, scope: id });
      }
    }
    if (out.length >= limit && extra-- <= 0) break;
  }
  /* reversed first: of two events in the same millisecond, the one written last is the newest */
  out.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return out.slice(0, limit);
}

/* newest first across several scopes (the Home) */
export function readActivityAcross(home: string, ids: string[], limit = 50, before?: string): ScopedEvent[] {
  return ids
    .flatMap((id) => readActivity(home, id, limit, before))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit);
}

/* changes when any of the scope's activity files changes (live updates) */
export function activitySignature(scopeDir: string): string {
  const dir = join(scopeDir, "activity");
  if (!existsSync(dir)) return "";
  let n = 0;
  let max = 0;
  for (const f of readdirSync(dir)) {
    if (!FILE_RE.test(f)) continue;
    n++;
    max = Math.max(max, statSync(join(dir, f)).mtimeMs);
  }
  return n ? `${n}:${max}` : "";
}

/* a task's title from its file, for events that only know the id (comments) */
export function taskTitleIn(file: string): string | undefined {
  try {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(readFileSync(file, "utf8"));
    if (!m) return undefined;
    const title = (Bun.YAML.parse(m[1]!) as { title?: unknown } | null)?.title ?? "";
    return typeof title === "string" ? taskLabel({ title, body: m[2]! }, 120) || undefined : undefined;
  } catch {
    return undefined;
  }
}

/* when the scope's log starts (its oldest event), or null: what happened before only the files' dates can tell */
export function activitySince(home: string, id: string): string | null {
  const dir = activityDir(home, id);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .sort();
  if (!files.length) return null;
  const day = files[0]!.slice(0, 10);
  let min = Number.POSITIVE_INFINITY;
  for (const f of files.filter((x) => x.startsWith(day)))
    for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      const ev = parse(line);
      if (ev) min = Math.min(min, Date.parse(ev.at));
    }
  return Number.isFinite(min) ? new Date(min).toISOString() : null;
}
