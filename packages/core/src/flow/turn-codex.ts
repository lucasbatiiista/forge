/* Codex inside the page (D217): `codex app-server`, one process per turn, going on in the same conversation.

   What it may do is settled before it starts, whatever its config says: no shell, web, subagents, apps, plugins or
   hooks, a read-only sandbox that never asks, and no MCP server but the page's. Without a shell it has no way to read
   files: the page's server does that too, and only inside the project (mcp/files.ts). */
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
  ONCE,
  PAGE_SERVER,
  pageTool,
  type TurnEnd,
  type TurnEvents,
  type TurnInput,
} from "./turn.ts";

const EXIT_MS = 2_000;
const HOW = `The Forge tools are in the MCP server ${PAGE_SERVER}; when you do not see them, look for them with tool_search. To explore the project use its list_files, search_files and read_file. There is no shell and no web here, and files cannot be changed: do not try.`;
const OFF = {
  web_search: "disabled",
  "features.shell_tool": false,
  "features.multi_agent": false,
  "agents.enabled": false,
  "features.apps": false,
  "features.plugins": false,
  "features.hooks": false,
};
/* items of what it cannot do here; one that got through ends the turn */
const ACTS = ["commandExecution", "fileChange", "webSearch", "collabAgentToolCall", "dynamicToolCall"];
const NOT_DONE = ["inProgress", "declined"];

type Reply = { result?: any; error?: { code: number; message: string } };

export function codexTurn(input: TurnInput, on: TurnEvents): Driver {
  const { home, cwd, session, once } = input;
  const proc = Bun.spawn([Bun.which("codex", { PATH: process.env.PATH ?? "" }) ?? "codex", "app-server"], {
    cwd,
    env: agentEnv(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const write = (m: Record<string, unknown>) => {
    try {
      proc.stdin.write(`${JSON.stringify(m)}\n`);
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

  let thread = session;
  let turn: string | null = null;
  let text = "";
  let stopping = false;
  let alone = false;
  let over: (end: TurnEnd) => void = () => {};
  const ended = new Promise<TurnEnd>((done) => {
    over = done;
  });
  const interrupt = () => {
    if (turn) void call("turn/interrupt", { threadId: thread, turnId: turn });
    else proc.kill();
  };

  const usage = (r: any) => {
    const windows = [r?.primary, r?.secondary].filter((w) => typeof w?.usedPercent === "number");
    const part = (minutes: number) => windows.find((w) => w.windowDurationMins === minutes)?.usedPercent;
    const [five, week] = [part(300), part(10_080)];
    if (five === undefined && week === undefined) return;
    on.usage({
      session: five === undefined ? null : Math.round(five),
      week: week === undefined ? null : Math.round(week),
    });
  };
  const item = (x: any, done: boolean) => {
    if (x.type === "agentMessage") {
      text = "";
      if (done && x.text.trim()) on.item({ kind: "text", text: x.text.trim() });
    } else if (x.type === "mcpToolCall" && x.server === PAGE_SERVER) {
      if (!done) on.item(pageTool(x.tool, x.arguments));
    } else if (x.type === "imageView") {
      if (done) on.item({ kind: "tool", tool: "read", text: near(cwd, String(x.path)) });
    } else if (done && !NOT_DONE.includes(x.status) && (x.type === "mcpToolCall" || ACTS.includes(x.type))) {
      on.item({ kind: "tool", tool: x.tool ?? x.type, text: "" });
      alone = true;
      interrupt();
    }
  };
  const failed = (e: any): TurnEnd => ({
    failure: e?.codexErrorInfo === "unauthorized" ? NOT_SIGNED_IN : String(e?.message ?? ""),
  });
  const read = (m: Record<string, any>) => {
    if (m.method === undefined) {
      const done = waiting.get(m.id);
      waiting.delete(m.id);
      return done?.(m);
    }
    if (m.id !== undefined) {
      /* nothing it could ask for is allowed here */
      if (m.method === "mcpServer/elicitation/request")
        return write({ id: m.id, result: { action: "decline", content: null, _meta: null } });
      if (m.method === "item/commandExecution/requestApproval" || m.method === "item/fileChange/requestApproval")
        return write({ id: m.id, result: { decision: "decline" } });
      return write({ id: m.id, error: { code: -32601, message: "not available" } });
    }
    const v = m.params ?? {};
    if (m.method === "account/rateLimits/updated") return usage(v.rateLimits);
    if (v.threadId !== thread) return;
    if (m.method === "turn/started") turn = v.turn.id;
    else if (m.method === "item/agentMessage/delta") {
      text += v.delta;
      on.partial(text);
    } else if (m.method === "item/started") item(v.item, false);
    else if (m.method === "item/completed") item(v.item, true);
    else if (m.method === "turn/completed") over(v.turn.status === "failed" ? failed(v.turn.error) : { failure: null });
  };

  const talk = async (): Promise<TurnEnd> => {
    const hello = await call("initialize", { clientInfo: { name: "forge", title: "Forge", version: "1" } });
    if (hello.error) return failed(hello.error);
    write({ method: "initialized", params: {} });
    const [who, conf] = await Promise.all([
      call("account/read", { refreshToken: false }),
      call("config/read", { includeLayers: false, cwd }),
    ]);
    if (who.error) return failed(who.error);
    if (!who.result.account && who.result.requiresOpenaiAuth) return { failure: NOT_SIGNED_IN };
    on.apiKey(who.result.account?.type === "apiKey");
    /* without the list, one of the user's servers could stay on */
    if (conf.error) return failed(conf.error);
    if (who.result.account?.type === "chatgpt")
      void call("account/rateLimits/read", {}).then((r) => usage(r.result?.rateLimits));

    const [command, ...args] = serverCommand();
    const servers: Record<string, unknown> = {};
    for (const name of Object.keys(conf.result.config?.mcp_servers ?? {})) servers[name] = { enabled: false };
    servers[PAGE_SERVER] = {
      command,
      args: [...args, ...(once?.server ?? ["--page", input.tools.join(",")])],
      env: { FORGE_HOME: resolve(home) },
      enabled: true,
      required: true,
      default_tools_approval_mode: "approve",
    };
    const opened = await call(session ? "thread/resume" : "thread/start", {
      ...(session ? { threadId: session, excludeTurns: true } : {}),
      cwd,
      sandbox: "read-only",
      approvalPolicy: "never",
      developerInstructions: once ? `${once.system}\n${ONCE}` : `${EMBEDDED}\n${HOW}`,
      ...(once ? { ephemeral: true } : {}), // not in the user's list of conversations
      config: { ...OFF, mcp_servers: servers },
    });
    if (opened.error) return { ...failed(opened.error), lost: opened.error.message.includes("no rollout found") };
    const { sandbox, approvalPolicy } = opened.result;
    if (sandbox?.type !== "readOnly" || approvalPolicy !== "never")
      return { failure: "Codex did not accept to run read-only" };
    const id: string = opened.result.thread.id;
    thread = id;
    on.session(id);
    if (stopping) return { failure: null };
    const started = await call("turn/start", {
      threadId: id,
      input: [{ type: "text", text: input.message, text_elements: [] }],
      ...(once ? { effort: "low" } : {}), // a short text, not a long job
    });
    if (started.error) return failed(started.error);
    turn = started.result.turn.id;
    if (stopping) interrupt();
    const end = await ended;
    if (alone) return { failure: ACTED_ALONE };
    return stopping ? { failure: null } : end;
  };

  const run = async (): Promise<TurnEnd> => {
    const stderr = new Response(proc.stderr).text();
    const reading = eachMessage(proc.stdout, read).then(() => {
      gone = true;
      for (const done of waiting.values()) done({ error: { code: 0, message: "" } });
      over({ failure: "" });
    });
    const end = await talk();
    try {
      proc.stdin.end();
    } catch {
      /* it left first */
    }
    /* a plain kill: installed from npm, it is a script that passes the signal on to the program */
    const kill = setTimeout(() => proc.kill(), EXIT_MS);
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
      interrupt();
    },
    kill: () => proc.kill(),
  };
}
