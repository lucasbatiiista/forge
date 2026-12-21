/* Write a project's summary (a headline and a markdown description) with the configured LLM, from the project's own data:
   its pulse, description and tasks. Returned to the page, which saves it with Undo; never typed by hand (2026-12-21). */

import { existsSync, readFileSync } from "node:fs";
import { chatJson, LlmError, readLlm } from "../llm/llm.ts";
import SUMMARY_PROMPT from "../prompts/summary.md" with { type: "text" };
import { pulseFile } from "./projects.ts";
import { parsePulse } from "./pulse.ts";
import { readSettings } from "./settings.ts";
import { checklistOf, readBoard } from "./tasks.ts";

const LANGS: Record<string, string> = { pt: "Brazilian Portuguese", en: "English" };

export async function draftSummary(
  home: string,
  id: string,
  lang: string,
): Promise<{ headline: string; summary: string; model: string; openTasks: number }> {
  const cfg = readLlm(home);
  if (!cfg) throw new LlmError("not-configured", "no model is set on this machine");
  const file = pulseFile(home, id);
  const pulse = existsSync(file) ? parsePulse(readFileSync(file, "utf8")) : null;
  const p = pulse?.ok ? pulse.pulse : (pulse?.partial ?? {});
  const { columns, tasks } = readBoard(home, id);
  const settings = readSettings(home, id);
  const cat = new Map(columns.map((c) => [c.id, c]));
  const DEFAULT_NAMES: Record<string, string> = { todo: "To do", doing: "Doing", done: "Done" };
  const status = (cid: string) => {
    const c = cat.get(cid);
    return c ? `${c.name ?? DEFAULT_NAMES[c.id] ?? c.id} (${c.category})` : cid;
  };
  const open = tasks.filter((t) => cat.get(t.column)?.category !== "done");
  const done = tasks
    .filter((t) => cat.get(t.column)?.category === "done")
    .sort((a, b) => b.updated.localeCompare(a.updated))
    .slice(0, 8);
  const task = (t: (typeof tasks)[number]) => {
    const list = checklistOf(t.body);
    return {
      title: t.title,
      status: status(t.column),
      priority: t.priority ?? undefined,
      due: t.due ?? undefined,
      labels: t.labels.length ? t.labels : undefined,
      checklist: list ? `${list.done}/${list.total}` : undefined,
      notes: t.body ? t.body.slice(0, 300) : undefined,
      updated: t.updated || undefined,
    };
  };
  const data = {
    today: new Date().toISOString().slice(0, 10),
    project: {
      name: p.name ?? id,
      description: settings.description || undefined,
      status: p.status,
      waitingOn: p.waitingOn ?? undefined,
      deadline: p.deadline ?? undefined,
    },
    currentSummary: { headline: p.headline || undefined, description: p.summary || undefined },
    openTasks: open.map(task),
    recentlyDone: done.map(task),
  };
  const language = LANGS[lang] ?? "English";
  /* the instructions live in src/prompts/summary.md (embedded at build time); the data goes in the user message */
  const system = SUMMARY_PROMPT.replaceAll("{{language}}", language).trim();
  let user = `Project data:\n${JSON.stringify(data, null, 1)}`;
  if (/qwen3/i.test(cfg.model)) user += "\n/no_think"; // Qwen 3 skips its long reasoning for a short job like this
  const out = await chatJson(home, cfg, system, user);
  const pick = (a: unknown, b: unknown) => (typeof a === "string" ? a : typeof b === "string" ? b : "");
  const headline = pick(out.title, out.headline).replace(/\s+/g, " ").trim().replace(/\.$/, "").slice(0, 160);
  const summary = pick(out.summary, out.description).trim().slice(0, 2000);
  if (!headline && !summary) throw new LlmError("bad-answer", "the model's answer was empty");
  return { headline, summary, model: cfg.model, openTasks: open.length };
}
