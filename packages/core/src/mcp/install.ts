/* Register the `forge` MCP server with the agents on this machine (D194): `forge mcp install | uninstall | status`.
   Each agent's own CLI writes its config, at user scope, with the binary's absolute path (an agent started from a
   desktop launcher may not have ~/.local/bin on its PATH) and FORGE_HOME when it is set. Never asks: the install
   scripts run it piped. An agent whose registration fails gets its manual step; the others are still registered. */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const SERVER_NAME = "forge";

export type AgentResult = {
  agent: string;
  name: string;
  found: boolean;
  registered: boolean | null; // null: this agent's config could not be read
  ok: boolean;
  message?: string;
  manual?: string;
};

type Agent = {
  id: string;
  name: string;
  bin: string;
  registered: () => boolean | null;
  add?: (bin: string, cmd: string[], env: Record<string, string>) => string[];
  remove?: (bin: string) => string[] | (() => void);
};

const home = () => process.env.HOME || process.env.USERPROFILE || homedir();

function readJson(file: string): Record<string, unknown> | null {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null; // JSONC or broken: leave it alone
  }
}
const has = (o: unknown, ...path: string[]) => {
  let cur = o;
  for (const k of path) {
    if (!cur || typeof cur !== "object" || !(k in cur)) return false;
    cur = (cur as Record<string, unknown>)[k];
  }
  return true;
};
const envFlags = (flag: string, env: Record<string, string>) =>
  Object.entries(env).flatMap(([k, v]) => [flag, `${k}=${v}`]);

function opencodeConfig(): string {
  const base = process.env.XDG_CONFIG_HOME || join(home(), ".config");
  const dir = join(base, "opencode");
  for (const f of ["opencode.json", "opencode.jsonc", "config.json"]) if (existsSync(join(dir, f))) return join(dir, f);
  return join(dir, "opencode.json");
}

const AGENTS: Agent[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    bin: "claude",
    registered: () => {
      const j = readJson(join(home(), ".claude.json"));
      return j === null ? null : has(j, "mcpServers", SERVER_NAME);
    },
    add: (bin, cmd, env) => [bin, "mcp", "add", "-s", "user", SERVER_NAME, ...envFlags("-e", env), "--", ...cmd],
    remove: (bin) => [bin, "mcp", "remove", "-s", "user", SERVER_NAME],
  },
  {
    id: "codex",
    name: "Codex",
    bin: "codex",
    registered: () => {
      const file = join(process.env.CODEX_HOME || join(home(), ".codex"), "config.toml");
      if (!existsSync(file)) return false;
      return /^\[mcp_servers\.(forge|"forge")\]/m.test(readFileSync(file, "utf8"));
    },
    add: (bin, cmd, env) => [bin, "mcp", "add", SERVER_NAME, ...envFlags("--env", env), "--", ...cmd],
    remove: (bin) => [bin, "mcp", "remove", SERVER_NAME],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    bin: "gemini",
    registered: () => {
      const j = readJson(join(home(), ".gemini", "settings.json"));
      return j === null ? null : has(j, "mcpServers", SERVER_NAME);
    },
    add: (bin, cmd, env) => [bin, "mcp", "add", "-s", "user", ...envFlags("-e", env), SERVER_NAME, ...cmd],
    remove: (bin) => [bin, "mcp", "remove", "-s", "user", SERVER_NAME],
  },
  {
    id: "opencode",
    name: "OpenCode",
    bin: "opencode",
    registered: () => {
      const j = readJson(opencodeConfig());
      return j === null ? null : has(j, "mcp", "servers", SERVER_NAME) || has(j, "mcp", SERVER_NAME);
    },
    add: (bin, cmd, env) => [bin, "mcp", "add", "--global", ...envFlags("--env", env), SERVER_NAME, "--", ...cmd],
    /* OpenCode has no remove command: take the entry out of its global config */
    remove: () => () => {
      const file = opencodeConfig();
      const j = readJson(file);
      if (!j) throw new Error(`could not read ${file}`);
      const mcp = j.mcp as Record<string, unknown> | undefined;
      const servers = mcp?.servers as Record<string, unknown> | undefined;
      if (servers) delete servers[SERVER_NAME];
      if (mcp) delete mcp[SERVER_NAME];
      writeFileSync(file, `${JSON.stringify(j, null, 2)}\n`);
    },
  },
  /* Antigravity CLI (Gemini CLI's successor): flags before the name; config in ~/.gemini/config/mcp_config.json */
  {
    id: "antigravity",
    name: "Antigravity CLI",
    bin: "agy",
    registered: () => {
      const j = readJson(join(home(), ".gemini", "config", "mcp_config.json"));
      return j === null ? null : has(j, "mcpServers", SERVER_NAME);
    },
    add: (bin, cmd, env) => [bin, "mcp", "add", ...envFlags("--env", env), SERVER_NAME, "--", ...cmd],
    remove: (bin) => [bin, "mcp", "remove", SERVER_NAME],
  },
];

/* this Forge, as a command: the binary, or bun + cli.ts when running from source */
export function forgeCommand(): string[] {
  if (process.env.FORGE_COMPILED === "1") return [process.execPath];
  return [process.execPath, resolve(import.meta.dir, "..", "cli.ts")];
}
/* how agents start the server */
export const serverCommand = (): string[] => [...forgeCommand(), "mcp"];

function serverEnv(): Record<string, string> {
  return process.env.FORGE_HOME ? { FORGE_HOME: resolve(process.env.FORGE_HOME) } : {};
}

function manualStep(agent: Agent, cmd: string[], env: Record<string, string>): string {
  const envText = Object.keys(env).length
    ? ` with the environment ${Object.entries(env)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")}`
    : "";
  return `add a stdio MCP server named "${SERVER_NAME}" to ${agent.name} that runs: ${cmd.join(" ")}${envText}`;
}

function run(argv: string[]): { ok: boolean; out: string } {
  try {
    const p = Bun.spawnSync(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
    const out = `${p.stdout.toString()}${p.stderr.toString()}`.trim();
    return { ok: p.exitCode === 0, out };
  } catch (e) {
    return { ok: false, out: e instanceof Error ? e.message : String(e) };
  }
}

function removeFrom(agent: Agent, bin: string): { ok: boolean; out: string } {
  const r = agent.remove?.(bin);
  if (!r) return { ok: false, out: "no remove step" };
  if (typeof r === "function") {
    try {
      r();
      return { ok: true, out: "" };
    } catch (e) {
      return { ok: false, out: e instanceof Error ? e.message : String(e) };
    }
  }
  return run(r);
}

const firstLine = (s: string) => s.split("\n").find((l) => l.trim()) ?? "";

export function mcpStatus(): AgentResult[] {
  return AGENTS.map((a) => {
    const found = !!Bun.which(a.bin, { PATH: process.env.PATH ?? "" });
    const registered = found ? a.registered() : false;
    return { agent: a.id, name: a.name, found, registered, ok: true };
  });
}

export function mcpInstall(): AgentResult[] {
  const cmd = serverCommand();
  const env = serverEnv();
  return AGENTS.map((a): AgentResult => {
    const bin = Bun.which(a.bin, { PATH: process.env.PATH ?? "" });
    if (!bin) return { agent: a.id, name: a.name, found: false, registered: false, ok: true };
    if (!a.add)
      return {
        agent: a.id,
        name: a.name,
        found: true,
        registered: a.registered(),
        ok: false,
        message: "not registered automatically yet",
        manual: manualStep(a, cmd, env),
      };
    /* replace an older registration (another path, another home): remove, then add */
    if (a.registered()) removeFrom(a, bin);
    const r = run(a.add(bin, cmd, env));
    const registered = a.registered();
    const ok = r.ok && registered !== false;
    return {
      agent: a.id,
      name: a.name,
      found: true,
      registered,
      ok,
      ...(ok ? {} : { message: firstLine(r.out) || "registration failed", manual: manualStep(a, cmd, env) }),
    };
  });
}

export function mcpUninstall(): AgentResult[] {
  return AGENTS.map((a): AgentResult => {
    const bin = Bun.which(a.bin, { PATH: process.env.PATH ?? "" });
    if (!bin) return { agent: a.id, name: a.name, found: false, registered: false, ok: true };
    if (a.registered() !== true)
      return { agent: a.id, name: a.name, found: true, registered: a.registered(), ok: true };
    const r = removeFrom(a, bin);
    const registered = a.registered();
    return {
      agent: a.id,
      name: a.name,
      found: true,
      registered,
      ok: r.ok && registered === false,
      ...(r.ok && registered === false ? {} : { message: firstLine(r.out) || "removal failed" }),
    };
  });
}
