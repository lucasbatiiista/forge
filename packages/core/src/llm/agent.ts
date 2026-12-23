/* One answer from the user's own agent, with their subscription, in place of an API key or a local model (D221). The
   same drivers as the conversations inside the page (flow/turn*.ts), but nothing is kept: its own instructions, only the
   tools of the MCP server it is given, no project folder and no session to go back to. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { knownAgents } from "../flow/agents.ts";
import { endWithForge } from "../flow/live.ts";
import { type Driver, NOT_SIGNED_IN, type TurnEvents, type TurnInput } from "../flow/turn.ts";
import { acpTurn } from "../flow/turn-acp.ts";
import { claudeTurn } from "../flow/turn-claude.ts";
import { codexTurn } from "../flow/turn-codex.ts";
import { LlmError } from "./llm.ts";

/* the ones that can answer without a terminal */
export const answeringAgents = () =>
  knownAgents()
    .filter((a) => a.inside)
    .map(({ id, name, installed }) => ({ id, name, installed }));

export const usableAgents = () =>
  answeringAgents()
    .filter((a) => a.installed)
    .map((a) => a.id);

export type AgentServer = { args: string[]; tools: string[] }; // `forge mcp <args>`, and what it offers

const running = new Set<Driver>();
let hooked = false;
/* `exit` covers a closed Forge; one that becomes its new version (update) says so itself */
export function stopAgentAnswers() {
  for (const d of running) d.kill();
}

export async function agentAnswer(
  home: string,
  agent: string,
  ask: { system: string; user: string; server: AgentServer },
  timeoutMs = 240_000,
): Promise<{ text: string; used: string[] }> {
  const a = answeringAgents().find((x) => x.id === agent);
  if (!a?.installed) throw new LlmError("not-installed", `${a?.name ?? agent} is not installed on this machine`);
  /* a folder of its own: what a project's folder tells an agent is not for this */
  const cwd = join(home, "local", "agent");
  mkdirSync(cwd, { recursive: true });
  const { server } = ask;
  const input: TurnInput = {
    home,
    project: "",
    cwd,
    folders: [],
    session: null,
    message: ask.user,
    tools: server.tools,
    once: { system: ask.system, server: server.args },
  };
  let text = "";
  const used: string[] = [];
  const on: TurnEvents = {
    session: () => {},
    apiKey: () => {},
    usage: () => {},
    partial: () => {},
    item: (x) => {
      if (x.kind === "text") text = x.text;
      else if (x.kind === "tool" && x.tool && server.tools.includes(x.tool)) used.push(x.tool);
    },
  };
  if (!hooked) {
    hooked = true;
    endWithForge();
    process.on("exit", stopAgentAnswers);
  }
  const start = agent === "antigravity" ? acpTurn : agent === "codex" ? codexTurn : null;
  const driver = start ? start(input, on) : claudeTurn(input, [], on);
  running.add(driver);
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    driver.kill();
  }, timeoutMs);
  try {
    const { failure } = await driver.end;
    if (late) throw new LlmError("unreachable", `${a.name} took too long`);
    if (failure === NOT_SIGNED_IN || /\/login|not logged in/i.test(failure ?? ""))
      throw new LlmError("not-signed-in", `${a.name} is not signed in on this machine`);
    if (failure !== null) throw new LlmError("unreachable", failure.slice(0, 300) || `${a.name} stopped`);
    if (!text) throw new LlmError("bad-answer", `${a.name} gave no answer`);
    return { text, used };
  } finally {
    clearTimeout(timer);
    running.delete(driver);
  }
}
