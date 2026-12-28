/* Claude Code inside the page (D211): `claude -p` in its structured mode, one process per turn. */
import { resolve } from "node:path";
import { serverCommand } from "../mcp/install.ts";
import { AGENT } from "../prompts/prompts.ts";
import { endTree } from "../system.ts";
import { agentEnv, type Driver, eachMessage, type NewItem, near, type TurnEvents, type TurnInput } from "./turn.ts";

const READ_TOOLS = ["Read", "Glob", "Grep"];
const WRITE_TOOLS = ["Edit", "Write"];

/* a tool call, in Forge's words: which kind, and on what */
function toolItem(name: string, input: unknown, cwd: string): NewItem {
  const v = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  if (name.startsWith("mcp__forge__")) return { kind: "tool", tool: name.slice("mcp__forge__".length), text: "" };
  const path = typeof v.file_path === "string" ? v.file_path : typeof v.path === "string" ? v.path : "";
  const text = typeof v.pattern === "string" ? v.pattern : near(cwd, path);
  return {
    kind: "tool",
    tool:
      name === "Read"
        ? "read"
        : name === "Glob" || name === "Grep"
          ? "search"
          : name === "Edit" || name === "Write"
            ? "write"
            : name,
    text,
  };
}

export function claudeTurn(input: TurnInput, denied: string[], on: TurnEvents): Driver {
  const { home, cwd, session, once, build } = input;
  const forge = (names: string[]) => names.map((n) => `mcp__forge__${n}`).join(",");
  const [command, ...args] = serverCommand();
  const mcp = {
    mcpServers: build
      ? {}
      : { forge: { command, args: [...args, ...(once?.server ?? [])], env: { FORGE_HOME: resolve(home) } } },
  };
  const cmd = [
    Bun.which("claude", { PATH: process.env.PATH ?? "" }) ?? "claude",
    "-p",
    ...["--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"],
    /* no settings, hooks or commands that a project's implementation folder may bring, and no file outside the folders given */
    "--restricted",
    ...["--tools", once && !once.reads ? "" : [...READ_TOOLS, ...(build ? WRITE_TOOLS : [])].join(",")],
    /* edits only in its folder: --restricted keeps the file tools inside it, and refuses git's and the tools' own files */
    ...["--permission-mode", build ? "acceptEdits" : "manual", "--permission-prompts", "none"],
    ...(input.tools.length ? ["--allowedTools", forge(input.tools)] : []),
    ...(denied.length ? ["--disallowedTools", forge(denied)] : []),
    ...["--strict-mcp-config", "--mcp-config", JSON.stringify(mcp)],
    ...(once
      ? [
          ...["--system-prompt", once.system, "--no-session-persistence"],
          ...(once.reads ? [] : ["--effort", "low"]), // a short text, not a long job
        ]
      : ["--append-system-prompt", build?.system ?? AGENT.page]),
    ...input.folders.flatMap((p) => ["--add-dir", p]),
    ...(session ? ["--resume", session] : []),
  ];
  const proc = Bun.spawn(cmd, { cwd, env: agentEnv(), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const write = (m: unknown) => {
    proc.stdin.write(`${JSON.stringify(m)}\n`);
    void proc.stdin.flush();
  };

  let partial = "";
  let said = false;
  let failure: string | null = null;
  let finished = false;
  const read = (m: Record<string, any>) => {
    if (typeof m.session_id === "string" && m.type !== "result") on.session(m.session_id);
    if (m.type === "system" && m.subtype === "init")
      on.apiKey(typeof m.apiKeySource === "string" && m.apiKeySource !== "none");
    else if (m.type === "stream_event" && !m.parent_tool_use_id) {
      const e = m.event;
      if (e?.type === "message_start") partial = "";
      else if (e?.type === "content_block_delta" && e.delta?.type === "text_delta") {
        partial += e.delta.text;
        on.partial(partial);
      }
    } else if (m.type === "assistant" && Array.isArray(m.message?.content)) {
      said = true;
      for (const c of m.message.content) {
        if (c.type === "text" && c.text.trim()) {
          partial = "";
          on.item({ kind: "text", text: c.text.trim() });
        } else if (c.type === "tool_use") on.item(toolItem(c.name, c.input, cwd));
      }
    } else if (m.type === "rate_limit_event") {
      const w = m.rate_limit_info?.unifiedWindows;
      const part = (x: any) => (typeof x?.utilization === "number" ? Math.round(x.utilization * 100) : null);
      if (w) on.usage({ session: part(w.five_hour), week: part(w.seven_day) });
    } else if (m.type === "result") {
      finished = true;
      const used = Object.entries(m.usage ?? {}).filter(([k, v]) => /_tokens$/.test(k) && typeof v === "number");
      if (used.length) on.tokens?.(used.reduce((n, [, v]) => n + (v as number), 0));
      if (m.is_error)
        failure = String(m.result ?? m.errors?.[0] ?? "").trim() || (m.subtype === "success" ? "" : String(m.subtype));
      proc.stdin.end();
    }
  };

  const run = async () => {
    const stderr = new Response(proc.stderr).text();
    await eachMessage(proc.stdout, read);
    await proc.exited;
    if (!finished || failure !== null) {
      const why = (await stderr).trim();
      failure = [failure, why].find((x) => x && x !== "error_during_execution") ?? failure ?? "";
    }
    return { failure, lost: !!session && !said && !!failure?.includes("No conversation found") };
  };
  const end = run();
  try {
    write({ type: "user", message: { role: "user", content: input.message } });
  } catch {
    /* it left at once: its exit tells why */
  }
  return {
    pid: proc.pid,
    end,
    stop: () => write({ type: "control_request", request_id: "stop", request: { subtype: "interrupt" } }),
    kill: () => endTree(proc),
  };
}
