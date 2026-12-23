/* Draft a project's summary (a headline and a markdown description) with the AI chosen in Settings, from the project's own
   data; summary-run.ts runs and saves it. Never typed by hand.
   Always sent: the project, its open and recently done tasks, and an index (what else exists, as pointers). The model
   reads the real activity log, a task with its comments, a note or a repo's git history only when it needs to, through
   read-only tools (tool calling, not embeddings: the data is small and already organized).
   The previous summary is not sent: the model writes from the facts each time, so an old mistake is never carried
   forward. Repos: git history only (commits and file names), never file contents. */

import { existsSync, readFileSync } from "node:fs";
import { askJson } from "../llm/ask.ts";
import { type LlmConfig, LlmError, type LlmTool } from "../llm/llm.ts";
import SUMMARY_PROMPT from "../prompts/summary.md" with { type: "text" };
import { activitySince, readActivity } from "./activity.ts";
import { listComments } from "./comments.ts";
import { listNotes, readNote, searchNotes } from "./notes.ts";
import { pulseFile } from "./projects.ts";
import { parsePulse } from "./pulse.ts";
import { expand, readSettings } from "./settings.ts";
import { checklistOf, readBoard } from "./tasks.ts";
import { taskLabel } from "./title.ts";

const LANGS: Record<string, string> = { pt: "Brazilian Portuguese", en: "English" };
const DAY = 86_400_000;

function git(cwd: string, args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
  });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString().trim().slice(0, 200) || "git failed");
  return r.stdout.toString();
}

const DEFAULT_NAMES: Record<string, string> = { todo: "To do", doing: "Doing", done: "Done" };

/* the project's tasks, with their statuses by name */
function boardOf(home: string, id: string) {
  const { columns, tasks } = readBoard(home, id);
  const cat = new Map(columns.map((c) => [c.id, c]));
  const status = (cid: string) => {
    if (!cid) return "No status";
    const c = cat.get(cid);
    return c ? `${c.name ?? DEFAULT_NAMES[c.id] ?? c.id} (${c.category})` : cid;
  };
  return { tasks, status, isDone: (cid: string) => cat.get(cid)?.category === "done" };
}

/* the project's repos, and where each is on this machine */
const reposOf = (home: string, id: string) =>
  readSettings(home, id).repos.map((r) => ({ name: r.name, path: r.path && r.found ? expand(r.path) : null }));

/* What it can read beyond the data it is sent: this project's, and nothing of another. An API's model calls them here; the
   user's agent, through `forge mcp --summary <project>` (mcp/server.ts). */
export function summaryTools(home: string, id: string): LlmTool[] {
  const { tasks, status } = boardOf(home, id);
  const repos = reposOf(home, id);
  return [
    {
      name: "read_activity",
      description:
        "The project's activity log, newest first: tasks created, edited, moved, deleted; comments; notes created, edited, renamed, moved, deleted; status, deadline and settings changes. Use it to tell what changed recently or what was dropped.",
      parameters: {
        type: "object",
        properties: {
          since: { type: "string", description: "only events on or after this date, YYYY-MM-DD" },
          limit: { type: "integer", description: "how many events, 1 to 100 (default 40)" },
        },
      },
      run: ({ since, limit }) => {
        const n = Math.min(Math.max(Number(limit) || 40, 1), 100);
        const cut = typeof since === "string" ? Date.parse(since) : Number.NaN;
        const evs = readActivity(home, id, n).filter((e) => Number.isNaN(cut) || Date.parse(e.at) >= cut);
        if (!evs.length) return "no events";
        return evs
          .map((e) => {
            const what = e.ref?.title ?? e.ref?.path ?? "";
            const move = e.from || e.to ? ` (${e.from ?? "-"} -> ${e.to ?? "-"})` : "";
            const fields = e.fields?.length ? ` [${e.fields.join(", ")}]` : "";
            return `${e.at.slice(0, 16)} ${e.kind} ${what}${move}${fields}${e.n ? ` x${e.n}` : ""}`;
          })
          .join("\n");
      },
    },
    {
      name: "read_task",
      description: "One task in full: its whole description and its comments (newest first). Use the id from the data.",
      parameters: {
        type: "object",
        properties: { task: { type: "string", description: "the task id" } },
        required: ["task"],
      },
      run: ({ task: tid }) => {
        const t = tasks.find((x) => x.id === tid);
        if (!t) return "no such task";
        const comments = listComments(home, id, t.id)
          .slice(0, 20)
          .map((c) => `- ${c.created.slice(0, 10)} ${c.author || "someone"}: ${c.body.slice(0, 1000)}`);
        return [
          `${taskLabel(t)} · ${status(t.column)}${t.due ? ` · due ${t.due}` : ""}`,
          t.body || "(no description)",
          comments.length ? `Comments:\n${comments.join("\n")}` : "No comments.",
        ].join("\n\n");
      },
    },
    {
      name: "read_note",
      description: "The text of one of the project's notes, by its path from the index.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      run: ({ path }) => readNote(home, id, path).body || "(empty note)",
    },
    {
      name: "search_notes",
      description:
        "Search the project's notes (titles and text) for a word or phrase; returns matching notes and lines.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      run: ({ query }) => {
        const hits = searchNotes(home, id, query).hits;
        return hits.length
          ? hits
              .slice(0, 20)
              .map((h) => `${h.title} (${h.path}): ${h.snippet}`)
              .join("\n")
          : "no matches";
      },
    },
    {
      name: "repo_log",
      description:
        "A repo's recent git history on this machine: commits (date, author, message) and the names of the files each changed. Never file contents. Only for repos cloned here.",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string", description: "the repo name from the index" },
          limit: { type: "integer", description: "how many commits, 1 to 30 (default 15)" },
        },
        required: ["repo"],
      },
      run: ({ repo, limit }) => {
        const r = repos.find((x) => x.name === repo);
        if (!r) return "no such repo";
        if (!r.path) return "this repo is not cloned on this machine";
        const n = Math.min(Math.max(Number(limit) || 15, 1), 30);
        const branch = git(r.path, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
        const log = git(r.path, ["log", `-${n}`, "--date=short", "--format=%n%ad %an: %s", "--name-status"]);
        return `branch ${branch}\n${log.trim()}`;
      },
    },
  ];
}

export async function draftSummary(
  home: string,
  id: string,
  lang: string,
  cfg: LlmConfig,
): Promise<{ headline: string; summary: string; used: string[] }> {
  const file = pulseFile(home, id);
  const pulse = existsSync(file) ? parsePulse(readFileSync(file, "utf8")) : null;
  const p = pulse?.ok ? pulse.pulse : (pulse?.partial ?? {});
  const { tasks, status, isDone } = boardOf(home, id);
  const { description } = readSettings(home, id);
  const open = tasks.filter((t) => !isDone(t.column));
  const done = tasks
    .filter((t) => isDone(t.column))
    .sort((a, b) => b.updated.localeCompare(a.updated))
    .slice(0, 8);
  const task = (t: (typeof tasks)[number]) => {
    const list = checklistOf(t.body);
    return {
      id: t.id,
      title: taskLabel(t),
      status: status(t.column),
      priority: t.priority ?? undefined,
      due: t.due ?? undefined,
      labels: t.labels.length ? t.labels : undefined,
      checklist: list ? `${list.done}/${list.total}` : undefined,
      notes: t.body ? t.body.slice(0, 300) : undefined,
      comments: t.comments || undefined,
      updated: t.updated || undefined,
    };
  };

  /* the index: what else exists, as pointers the tools can open */
  const now = Date.now();
  const recent = readActivity(home, id, 500).filter((e) => now - Date.parse(e.at) < 30 * DAY);
  const notes = listNotes(home, id)
    .entries.filter((n) => n.kind === "note")
    .sort((a, b) => b.mtime - a.mtime);
  const repos = reposOf(home, id).map(({ name, path }) => {
    let lastCommit: string | undefined;
    if (path)
      try {
        lastCommit = git(path, ["log", "-1", "--format=%cs"]).trim() || undefined;
      } catch {
        /* not a readable git folder */
      }
    return { name, clonedHere: !!path, lastCommit };
  });
  const data = {
    today: new Date().toISOString().slice(0, 10),
    project: {
      name: p.name ?? id,
      description: description || undefined,
      status: p.status,
      waitingOn: p.waitingOn ?? undefined,
      deadline: p.deadline ?? undefined,
    },
    openTasks: open.map(task),
    recentlyDone: done.map(task),
    index: {
      activity: {
        last7Days: recent.filter((e) => now - Date.parse(e.at) < 7 * DAY).length,
        last30Days: recent.length,
        lastAt: recent[0]?.at,
        logStarted: activitySince(home, id) ?? undefined,
      },
      notes: notes
        .slice(0, 40)
        .map((n) => ({ title: n.title, path: n.path, updated: new Date(n.mtime).toISOString().slice(0, 10) })),
      notesTotal: notes.length,
      repos,
    },
  };

  const language = LANGS[lang] ?? "English";
  /* the instructions live in src/prompts/summary.md (embedded at build time); the data goes in the user message */
  const system = SUMMARY_PROMPT.replaceAll("{{language}}", language).trim();
  let user = `Project data:\n${JSON.stringify(data, null, 1)}`;
  if (cfg.provider !== "agent" && /qwen3/i.test(cfg.model)) user += "\n/no_think"; // Qwen 3 skips its long reasoning for a short job like this
  const { out, used } = await askJson(home, cfg, {
    system,
    user,
    tools: summaryTools(home, id),
    server: ["--summary", id],
  });
  const pick = (a: unknown, b: unknown) => (typeof a === "string" ? a : typeof b === "string" ? b : "");
  const headline = pick(out.title, out.headline).replace(/\s+/g, " ").trim().replace(/\.$/, "").slice(0, 160);
  const summary = pick(out.summary, out.description).trim().slice(0, 2000);
  if (!headline && !summary) throw new LlmError("bad-answer", "the model's answer was empty");
  return { headline, summary, used };
}
