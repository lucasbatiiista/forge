/* Antigravity inside the page (D216): `agy acp`, the Agent Client Protocol its terms name for other screens. One process
   per turn, going on in the same session.

   It has no way to be given only some tools, so what keeps it to reading is the answer to its permission requests: the
   mode that always asks, set on every turn, and a yes only for Forge's tools of the turn. It reads files by itself and
   cannot list or search them without a shell: Forge's server does that for it (mcp/files.ts). */
import { resolve } from "node:path";
import { serverCommand } from "../mcp/install.ts";
import {
  ACTED_ALONE,
  agentEnv,
  type Driver,
  EMBEDDED,
  eachMessage,
  NOT_SIGNED_IN,
  near,
  type TurnEnd,
  type TurnEvents,
  type TurnInput,
} from "./turn.ts";

/* a name of its own: the user may have the `forge` server registered, with other tools allowed */
export const PAGE_SERVER = "forge_page";
const NUDGES = 2;
const EXIT_MS = 2_000;
const AUTH_REQUIRED = -32000;
const ACTS = ["write_file", "edit_file", "run_command"];

const HOW = `The Forge tools are in the MCP server ${PAGE_SERVER}; use that one and no other. To explore the project use its list_files and search_files, and your own read_file. Shell commands, changing files, subagents and the web are not available here: do not try them.`;
const NUDGE = `That action is not available in this conversation, and nobody is going to approve it. ${HOW} Go on with the work without it.`;

type Reply = { result?: any; error?: { code: number; message: string } };

export function acpTurn(input: TurnInput, on: TurnEvents): Driver {
  const { home, cwd, session } = input;
  const proc = Bun.spawn([Bun.which("agy", { PATH: process.env.PATH ?? "" }) ?? "agy", "acp"], {
    cwd,
    env: agentEnv(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const write = (m: Record<string, unknown>) => {
    try {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
      void proc.stdin.flush();
    } catch {
      /* it left: its exit tells why */
    }
  };
  const waiting = new Map<number, (r: Reply) => void>();
  let last = 0;
  let gone = false;
  const call = (method: string, params: unknown) =>
    new Promise<Reply>((done) => {
      if (gone) return done({ error: { code: 0, message: "" } });
      waiting.set(++last, done);
      write({ id: last, method, params });
    });

  let id = session;
  let live = false; // before the prompt, what arrives is the conversation being read again
  let text = "";
  let refused = false;
  let stopping = false;
  let alone = false; // it did, without asking, what it would have been refused: a rule of the user's own allows it
  const calls = new Map<string, Record<string, any>>();
  const seen = new Set<string>();
  const granted = new Set<string>();
  const say = () => {
    if (text.trim()) on.item({ kind: "text", text: text.trim() });
    text = "";
  };
  const allowed = (c: Record<string, any>) => {
    const v = c.rawInput ?? {};
    return c.name === "call_mcp_tool" && v.ServerName === PAGE_SERVER && input.tools.includes(v.ToolName);
  };
  const tool = (update: Record<string, any>) => {
    /* an update may bring only what changed */
    const u = { ...calls.get(update.toolCallId) };
    for (const [k, x] of Object.entries(update)) if (x !== undefined && x !== null) u[k] = x;
    calls.set(u.toolCallId, u);
    const v = u.rawInput ?? {};
    const forge = allowed(u);
    const acts = ACTS.includes(u.name) || (u.name === "call_mcp_tool" && !forge);
    if (u.status === "completed" && acts && !granted.has(u.toolCallId)) {
      alone = true;
      write({ method: "session/cancel", params: { sessionId: id } });
    }
    if (seen.has(u.toolCallId)) return;
    /* what it is not allowed to do is not something it did */
    if (u.name !== "read_file" && !forge && u.status !== "completed") return;
    seen.add(u.toolCallId);
    say();
    const path = typeof v.Path === "string" ? v.Path : "";
    if (u.name === "read_file") {
      /* its own notes on the tools it has */
      if (!path.includes("/.gemini/")) on.item({ kind: "tool", tool: "read", text: near(cwd, path) });
    } else if (u.name === "call_mcp_tool") {
      const a = v.Arguments ?? {};
      const files = v.ToolName === "list_files" || v.ToolName === "search_files";
      if (files) on.item({ kind: "tool", tool: "search", text: String(a.text ?? a.pattern ?? a.path ?? ".") });
      else on.item({ kind: "tool", tool: String(v.ToolName), text: "" });
    } else on.item({ kind: "tool", tool: String(u.name ?? u.title ?? u.kind), text: "" });
  };
  const read = (m: Record<string, any>) => {
    if (m.method === undefined) {
      const done = waiting.get(m.id);
      waiting.delete(m.id);
      return done?.(m);
    }
    if (m.method === "session/request_permission") {
      const c = m.params?.toolCall ?? {};
      const yes = !stopping && allowed(c);
      if (yes) granted.add(c.toolCallId);
      else refused = true;
      const kind = yes ? "allow_once" : "reject_once";
      const option = (m.params?.options ?? []).find((o: any) => o.kind === kind);
      const outcome =
        option && !stopping ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" };
      return write({ id: m.id, result: { outcome } });
    }
    if (m.id !== undefined) return write({ id: m.id, error: { code: -32601, message: "not available" } });
    const u = m.params?.update;
    if (!live || m.method !== "session/update" || !u) return;
    if (u.sessionUpdate === "agent_message_chunk" && typeof u.content?.text === "string") {
      text += u.content.text;
      refused = false; // it went on by itself
      on.partial(text);
    } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") tool(u);
  };

  const failed = (r: Reply): TurnEnd => ({
    failure: r.error?.code === AUTH_REQUIRED ? NOT_SIGNED_IN : (r.error?.message ?? ""),
  });
  const talk = async (): Promise<TurnEnd> => {
    const hello = await call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "forge", title: "Forge", version: "1" },
    });
    if (hello.error) return failed(hello);
    const [command, ...args] = serverCommand();
    const mcpServers = [
      {
        name: PAGE_SERVER,
        command,
        args: [...args, "--page", input.tools.join(",")],
        env: [{ name: "FORGE_HOME", value: resolve(home) }],
      },
    ];
    const where = { cwd, additionalDirectories: input.folders, mcpServers };
    const opened = await call(
      session ? "session/resume" : "session/new",
      session ? { sessionId: session, ...where } : where,
    );
    if (opened.error) {
      const end = failed(opened);
      return session && end.failure !== NOT_SIGNED_IN ? { ...end, lost: !!opened.error.code } : end;
    }
    id = opened.result?.sessionId ?? session;
    if (!id) return { failure: "no session" };
    on.session(id);
    /* whatever the user chose for their own terminal */
    const mode = await call("session/set_mode", { sessionId: id, modeId: "default" });
    if (mode.error) return failed(mode);
    live = true;
    let prompt = session ? input.message : `${EMBEDDED}\n${HOW}\n\n${input.message}`;
    for (let n = 0; ; n++) {
      if (stopping) return { failure: null };
      refused = false;
      const r = await call("session/prompt", { sessionId: id, prompt: [{ type: "text", text: prompt }] });
      say();
      if (alone) return { failure: ACTED_ALONE };
      if (r.error) return stopping ? { failure: null } : failed(r);
      const why = r.result?.stopReason;
      /* a refused action ends its turn without a word */
      if (refused && !stopping && n < NUDGES) prompt = NUDGE;
      else return { failure: why === "end_turn" || why === "cancelled" ? null : String(why) };
    }
  };

  const run = async (): Promise<TurnEnd> => {
    const stderr = new Response(proc.stderr).text();
    const reading = eachMessage(proc.stdout, read).then(() => {
      gone = true;
      for (const done of waiting.values()) done({ error: { code: 0, message: "" } });
    });
    const end = await talk();
    try {
      proc.stdin.end();
    } catch {
      /* it left first */
    }
    const kill = setTimeout(() => proc.kill("SIGKILL"), EXIT_MS);
    await proc.exited;
    clearTimeout(kill);
    await reading;
    /* gone without an answer: what it printed says why */
    return end.failure === "" ? { ...end, failure: (await stderr).trim() } : end;
  };
  return {
    pid: proc.pid,
    end: run(),
    stop: () => {
      stopping = true;
      if (live) write({ method: "session/cancel", params: { sessionId: id } });
      else proc.kill();
    },
    kill: () => proc.kill(),
  };
}
