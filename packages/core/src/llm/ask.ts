/* One JSON answer from whatever the user chose in Settings → AI model: an API, a local server or their own agent. What
   Forge asks an AI goes through here, so a new use (a chat, later) works with every choice. */
import { type AgentServer, agentAnswer, answeringAgents } from "./agent.ts";
import { chatJsonTools, type LlmConfig, type LlmTool, parseObject } from "./llm.ts";

export const modelName = (cfg: LlmConfig) =>
  cfg.provider === "agent" ? (answeringAgents().find((a) => a.id === cfg.agent)?.name ?? cfg.agent) : cfg.model;

export async function askJson(
  home: string,
  cfg: LlmConfig,
  ask: { system: string; user: string; tools: LlmTool[]; server: string[] }, // server: `forge mcp …` with the same tools
): Promise<{ out: Record<string, unknown>; used: string[] }> {
  if (cfg.provider !== "agent") return chatJsonTools(home, cfg, ask.system, ask.user, ask.tools);
  const server: AgentServer = { args: ask.server, tools: ask.tools.map((t) => t.name) };
  const { text, used } = await agentAnswer(home, cfg.agent, { system: ask.system, user: ask.user, server });
  return { out: parseObject(text), used };
}
