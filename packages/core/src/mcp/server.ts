/* `forge mcp`: the MCP server over stdio (D194). Newline-delimited JSON-RPC 2.0 on stdin/stdout; stdout carries
   protocol messages only, anything else goes to stderr. A tools-only server: initialize, ping, tools/list, tools/call.
   A tool's failure is a result with isError (the agent reads the reason); a broken request is a JSON-RPC error. */

import { createInterface } from "node:readline";
import pkg from "../../package.json" with { type: "json" };
import { cutResult } from "../llm/llm.ts";
import { ProjectError } from "../projects/projects.ts";
import { summaryTools } from "../projects/summary.ts";
import { PAGE_TOOLS, TOOLS, type Tool } from "./tools.ts";

/* newest first; a client asking for one of these gets it, any other gets the newest */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `Forge holds the user's projects (software or not), their tasks, comments, notes and activity, in ~/.forge.
Start with overview or list_projects to learn the project ids; tools accept a project id or its name.
Tasks and notes without a project live in loose scopes ("_general" for the first area; list_areas has the others).
When you speak Portuguese with the user, an intent is a “demanda”, its workflow profile a “perfil”, the PRD “requisitos”. An intent is a piece of work on its way through the software factory, from an idea, a task or a GitHub or GitLab issue; list_intents shows where each stands. To work on one, call next_step and follow it.
Writes are saved at once, logged in the project's activity and shown live in the Forge UI. Deleting is not available here.`;

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type Reply = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
};

const reply = (id: Message["id"], result: unknown): Reply => ({ jsonrpc: "2.0", id: id ?? null, result });
const error = (id: Message["id"], code: number, message: string): Reply => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

/* who is on the other side of the connection: signs what the agent writes on an intent (S39). The client says it once,
   at initialize; no tool takes it as an argument. */
export type Session = {
  via: string;
  only?: string[]; // the tools of a conversation inside the page (D216); the others do not exist in it
  summary?: Tool[]; // what the agent writing a project's summary reads, and nothing else (D221)
};
const SUMMARY_CALLS = 6;
export function summaryServer(home: string, project: string): Tool[] {
  let left = SUMMARY_CALLS;
  return summaryTools(home, project).map((t) => ({
    name: t.name,
    title: t.name.replaceAll("_", " "),
    description: t.description,
    inputSchema: t.parameters,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (_home, args) => (left-- > 0 ? cut(t.run(args)) : "no calls left: answer now, with what you have"),
  }));
}
const cut = async (text: string | Promise<string>) => cutResult(await text);
/* one agent, one name: how each calls itself when it is not how Forge does */
const NAMES: Record<string, string> = { "antigravity-client": "antigravity", "codex-mcp-client": "codex" };
const clientName = (info: unknown): string => {
  const name = (info as { name?: unknown } | undefined)?.name;
  const clean =
    typeof name === "string"
      ? name
          .replace(/[^\p{L}\p{N} ._-]+/gu, "")
          .trim()
          .slice(0, 60)
      : "";
  /* "ui" and "cli" are Forge's own */
  return !clean || clean === "ui" || clean === "cli" ? "agent" : (NAMES[clean] ?? clean);
};

/* one incoming message → its reply (null for a notification) */
export async function handle(home: string, m: Message, session: Session = { via: "agent" }): Promise<Reply | null> {
  const isRequest = m.id !== undefined && m.id !== null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string")
    return isRequest ? error(m.id, -32600, "invalid request") : null;
  if (!isRequest) return null; // notifications/initialized, notifications/cancelled…
  const { only, summary } = session;
  const tools = summary ?? (only ? [...TOOLS, ...PAGE_TOOLS].filter((t) => only.includes(t.name)) : TOOLS);
  switch (m.method) {
    case "initialize": {
      session.via = clientName(m.params?.clientInfo);
      const asked = m.params?.protocolVersion;
      const version = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return reply(m.id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "forge", title: "Forge", version: pkg.version },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return reply(m.id, {});
    case "tools/list":
      return reply(m.id, {
        tools: tools.map(({ run: _run, ...t }) => t),
      });
    case "tools/call": {
      const name = m.params?.name;
      const tool = tools.find((t) => t.name === name);
      if (!tool) return error(m.id, -32602, `unknown tool: ${String(name)}`);
      const args = m.params?.arguments;
      try {
        const data = await tool.run(
          home,
          args && typeof args === "object" ? (args as Record<string, unknown>) : {},
          session,
        );
        return reply(m.id, { content: [{ type: "text", text: JSON.stringify(data ?? null) }] });
      } catch (e) {
        const message =
          e instanceof ProjectError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
        return reply(m.id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return error(m.id, -32601, `method not found: ${m.method}`);
  }
}

export async function serveMcp(home: string, only?: string[], project?: string): Promise<void> {
  const send = (r: Reply | null) => {
    if (r) process.stdout.write(`${JSON.stringify(r)}\n`);
  };
  const session: Session = { via: "agent", only, summary: project ? summaryServer(home, project) : undefined };
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      send(error(null, -32700, "parse error"));
      continue;
    }
    if (Array.isArray(msg)) {
      const replies = (await Promise.all(msg.map((x) => handle(home, x as Message, session)))).filter(Boolean);
      if (replies.length) process.stdout.write(`${JSON.stringify(replies)}\n`);
    } else send(await handle(home, msg as Message, session));
  }
}
