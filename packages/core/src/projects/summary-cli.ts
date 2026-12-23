/* `forge summary` and `forge model` (D221): the same functions as the page and the MCP server. A key is never an argument:
   it is set in the page, or read from the environment. */
import { EXIT, ok, t } from "@forge/shared";
import { parse, print, refuse, stop } from "../flow/cli.ts";
import { answeringAgents, usableAgents } from "../llm/agent.ts";
import { modelName } from "../llm/ask.ts";
import { LlmError, readLlm, writeLlm } from "../llm/llm.ts";
import { forgeHome } from "./home.ts";
import { readSettings, writeSettings } from "./settings.ts";
import { readSeen, summaryState, writeSummary } from "./summary-run.ts";
import { readSummaryTtl, writeSummaryTtl } from "./summary-ttl.ts";

async function guard(json: boolean, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof LlmError)
      stop(json, e.code === "invalid" ? EXIT.gate : EXIT.env, e.code.toUpperCase().replaceAll("-", "_"), e.message);
    refuse(json, e);
  }
}

export async function summary(args: string[]) {
  const { json, flags, rest, on } = parse(args, ["ttl", "lang"], ["refresh"]);
  const [id, extra] = rest;
  const { ttl, lang = "en" } = flags;
  if (lang !== "en" && lang !== "pt") stop(json, EXIT.usage, "USAGE", t("err.summaryUsage"));
  if (extra || (!id && (on.has("refresh") || ttl === undefined)))
    stop(json, EXIT.usage, "USAGE", t("err.summaryUsage"));
  const home = forgeHome();
  await guard(json, async () => {
    const minutes = ttl === "general" && id ? null : Number(ttl);
    if (!id) {
      const n = writeSummaryTtl(home, minutes);
      return print(json ? JSON.stringify(ok({ ttl_minutes: n })) : t("sum.ttl", { n }));
    }
    if (ttl !== undefined) writeSettings(home, id, { summaryTtl: minutes });
    const done = on.has("refresh") ? await writeSummary(home, id, lang) : null;
    const seen = readSeen(home, id);
    const own = readSettings(home, id).summaryTtl;
    const state = summaryState(home, id, seen);
    if (json)
      return print(
        JSON.stringify(
          ok({
            project: id,
            headline: seen.headline,
            summary: seen.summary,
            updated: seen.summaryAt,
            expired: state.expired,
            ttl_minutes: own ?? readSummaryTtl(home),
            ttl_of_its_own: own !== null,
            ...(done ? { model: done.model } : {}),
          }),
        ),
      );
    print([seen.headline || t("sum.none"), seen.summary].filter(Boolean).join("\n\n"));
    print(`\n${t("sum.ttl", { n: own ?? readSummaryTtl(home) })}${state.expired ? ` · ${t("sum.expired")}` : ""}`);
  });
}

export async function model(args: string[]) {
  const { json, flags, rest } = parse(args, ["agent", "provider", "url", "model"]);
  if (rest.length) stop(json, EXIT.usage, "USAGE", t("err.modelUsage"));
  const home = forgeHome();
  await guard(json, async () => {
    if (flags.agent) await writeLlm(home, { provider: "agent", agent: flags.agent }, usableAgents());
    else if (Object.keys(flags).length) await writeLlm(home, apiInput(flags), usableAgents());
    const cfg = readLlm(home);
    if (json) return print(JSON.stringify(ok({ model: cfg, agents: answeringAgents() })));
    print(cfg ? `${cfg.provider} · ${modelName(cfg)}` : t("model.none"));
  });
}
const apiInput = (f: Record<string, string>) => ({
  provider: f.provider,
  baseUrl: f.url,
  model: f.model,
});
