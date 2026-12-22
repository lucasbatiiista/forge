/* Opening an agent on an intent (R6, S28-S34). There is one path: a terminal runs only `forge continue <intent>
   --project p --agent a`, which goes to the project's implementation folder and starts the agent with one message. The same command is
   what the UI shows to copy. Only an action of the dev gets here (C19): `POST …/open`, `forge continue`, `forge start`. */
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { forgeCommand, mcpStatus } from "../mcp/install.ts";
import { writeTomlSection } from "../profile/profile.ts";
import { ProjectError } from "../projects/projects.ts";
import { expand, readSettings } from "../projects/settings.ts";
import { currentEnv, type LaunchEnv } from "../ui-server/launch.ts";
import { getIntent, type IntentView } from "./intents.ts";
import { chosenFor, keepChoice, liveView, resumable, TERMINAL } from "./live.ts";
import { endTerminalOf } from "./terminal.ts";

/* ---------- the agents ---------- */

/* `inside`: it also runs inside the Forge page (live.ts) */
type Runner = { id: string; bin: string; inside?: true; args: (message: string, session: string | null) => string[] };
const RUNNERS: Runner[] = [
  { id: "claude-code", bin: "claude", inside: true, args: (m, s) => (s ? ["--resume", s, m] : [m]) },
  { id: "codex", bin: "codex", inside: true, args: (m, s) => (s ? ["resume", s, m] : [m]) },
  { id: "gemini", bin: "gemini", args: (m) => ["-i", m] },
  { id: "opencode", bin: "opencode", args: (m) => ["--prompt", m] },
  {
    id: "antigravity",
    bin: "agy",
    inside: true,
    args: (m, s) => (s ? ["--conversation", s, "-i", m] : ["-i", m]),
  },
];

export type AgentView = {
  id: string;
  name: string;
  /* whether it has the `forge` MCP server; null: its config could not be read */
  registered: boolean | null;
  inside: boolean;
};

/* every agent Forge can open, installed here or not: the page shows the missing ones, disabled */
export function knownAgents(): (AgentView & { installed: boolean })[] {
  const known = new Set(RUNNERS.map((r) => r.id));
  return mcpStatus()
    .filter((a) => known.has(a.agent))
    .map((a) => ({
      installed: a.found,
      id: a.agent,
      name: a.name.replace(/ CLI$/, ""),
      registered: a.registered,
      inside: !!RUNNERS.find((r) => r.id === a.agent)?.inside,
    }));
}

/* the ones that can be opened here (C17) */
export const installedAgents = (): AgentView[] =>
  knownAgents()
    .filter((a) => a.installed)
    .map(({ installed: _, ...a }) => a);

type Machine = {
  intents?: { agents?: Record<string, unknown> };
  launcher?: { default?: unknown; command?: unknown };
};
const machineFile = (home: string) => join(home, "local", "machine.toml");
function readMachine(home: string): Machine {
  try {
    return Bun.TOML.parse(readFileSync(machineFile(home), "utf8")) as Machine;
  } catch {
    return {};
  }
}

/* the last one opened on this project, while it is still installed */
export function lastAgent(home: string, project: string): string | null {
  const id = readMachine(home).intents?.agents?.[project];
  return typeof id === "string" && installedAgents().some((a) => a.id === id) ? id : null;
}

export function rememberAgent(home: string, project: string, agent: string) {
  const all = { ...(readMachine(home).intents?.agents ?? {}), [project]: agent };
  writeTomlSection(
    machineFile(home),
    "intents.agents",
    Object.entries(all)
      .filter(([, v]) => typeof v === "string")
      .map(([k, v]) => `${JSON.stringify(k)} = ${JSON.stringify(v)}`)
      .join("\n"),
  );
}

/* the given one, else the last used, else the only one; with several and no history the dev says which (A2) */
export function chooseAgent(home: string, project: string, wanted?: unknown, needsServer = true): AgentView {
  const here = installedAgents();
  if (!here.length)
    throw new ProjectError(
      "invalid",
      "no agent Forge can open is installed here (Claude Code, Codex, Gemini CLI, OpenCode, Antigravity)",
    );
  const list = here.map((a) => a.id).join(", ");
  const id = wanted ?? lastAgent(home, project) ?? (here.length === 1 ? here[0]!.id : null);
  if (!id) throw new ProjectError("invalid", `say which agent: ${list}`);
  const agent = here.find((a) => a.id === id);
  if (!agent) throw new ProjectError("invalid", `"${String(id)}" is not an agent installed here (${list})`);
  /* S31: without the server the agent could only guess; Forge never registers one by itself */
  if (needsServer && agent.registered === false)
    throw new ProjectError("invalid", `${agent.name} does not have the forge MCP server; run \`forge mcp install\``);
  return agent;
}

export const openable = (i: IntentView) => {
  if (i.invalid) throw new ProjectError("invalid", `${i.ref}: ${i.invalid}`);
  if (i.status === "canceled") throw new ProjectError("invalid", "this intent is canceled; reopen it first");
};

export function folderOf(home: string, project: string): string {
  const f = readSettings(home, project).folder;
  if (!f?.exists)
    throw new ProjectError(
      "invalid",
      "this project has no implementation folder on this machine, where the agent works; set it in the project's settings",
    );
  return expand(f.path);
}

/* S29: the same for every agent. One line, no quotes: nothing in it depends on what a person typed. */
export const messageFor = (i: IntentView, server = "forge") =>
  `Work on Forge intent ${i.ref} of project ${i.project}. Call the next_step tool of the ${server} MCP server with intent ${i.ref} and project ${i.project}, and follow what it says. Answer in the language of the intent${i.origin.kind === "github" || i.origin.kind === "gitlab" ? "'s project (its description), not the one of the issue" : ""}.`;

/* a conversation of the page that goes on in a terminal was told of the page and of its server */
const MOVED =
  "You are in a terminal now, not inside the Forge page: what you were told about the page no longer holds, and the forge MCP server takes the place of the one you used.";

export type AgentRun = { cmd: string[]; cwd: string; agent: AgentView };

/* what `forge continue` runs in the terminal it is in */
export function agentRun(home: string, project: string, ref: unknown, wanted?: unknown): AgentRun {
  const i = getIntent(home, project, ref);
  openable(i);
  const cwd = folderOf(home, project);
  const agent = chooseAgent(home, project, wanted ?? chosenFor(home, project, i.ref)?.replace(TERMINAL, ""));
  const runner = RUNNERS.find((r) => r.id === agent.id)!;
  rememberAgent(home, project, agent.id);
  keepChoice(home, project, i.ref, agent.inside ? agent.id + TERMINAL : agent.id);
  const session = resumable(home, project, i.ref, agent.id);
  return {
    cmd: [
      Bun.which(runner.bin, { PATH: process.env.PATH ?? "" })!,
      ...runner.args(session ? `${MOVED} ${messageFor(i)}` : messageFor(i), session),
    ],
    cwd,
    agent,
  };
}

/* ---------- the command that opens it ---------- */

const quote = (s: string) => (/^[\w./:@=+-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
const cmdQuote = (s: string) => (/^[\w./:@=+\\-]+$/.test(s) ? s : `"${s}"`);

const continueArgs = (i: IntentView, agent: string) => ["continue", i.ref, "--project", i.project, "--agent", agent];

/* what a terminal runs, wherever it is */
export const continueCommand = (i: IntentView, agent: string) => [...forgeCommand(), ...continueArgs(i, agent)];

const customHome = () => (process.env.FORGE_HOME ? resolve(process.env.FORGE_HOME) : null);

/* for a person to paste (C18): `forge` by name when that is this very program, otherwise its full path */
export function copyCommand(i: IntentView, agent: string, platform: NodeJS.Platform = process.platform): string {
  const own = forgeCommand();
  const named = Bun.which("forge", { PATH: process.env.PATH ?? "" });
  const same = own.length === 1 && named && realpathSync(named) === realpathSync(own[0]!);
  const q = platform === "win32" ? cmdQuote : quote;
  const line = [...(same ? ["forge"] : own), ...continueArgs(i, agent)].map(q).join(" ");
  const home = customHome();
  if (!home) return line;
  return platform === "win32" ? `set "FORGE_HOME=${home}" && ${line}` : `FORGE_HOME=${quote(home)} ${line}`;
}

/* ---------- the terminal ---------- */

/* A file with the command, in a private temporary folder it deletes when it starts. The terminal gets only its path, so
   nothing has to survive the quoting of wt.exe, AppleScript or a desktop launcher. It carries this process's PATH: the
   agents found here are found there too. The shell stays open afterwards, with any error on screen. */
export function scriptFor(argv: string[], cwd: string, dir: string, platform: NodeJS.Platform): string {
  const home = customHome();
  if (platform === "win32")
    return [
      "@echo off",
      `set "PATH=${process.env.PATH ?? ""}"`,
      ...(home ? [`set "FORGE_HOME=${home}"`] : []),
      `cd /d "${cwd}"`,
      argv.map(cmdQuote).join(" "),
      "",
    ].join("\r\n");
  return `${[
    "#!/bin/sh",
    `rm -rf ${quote(dir)}`,
    `PATH=${quote(process.env.PATH ?? "")}; export PATH`,
    ...(home ? [`FORGE_HOME=${quote(home)}; export FORGE_HOME`] : []),
    `cd ${quote(cwd)} || exit 1`,
    argv.map(quote).join(" "),
    `exec "\${SHELL:-/bin/sh}"`,
  ].join("\n")}\n`;
}

/* the terminals tried on Linux, first found first */
const LINUX: [string, string[]][] = [
  ["x-terminal-emulator", ["-e"]],
  ["gnome-terminal", ["--"]],
  ["kgx", ["--"]],
  ["konsole", ["-e"]],
  ["xfce4-terminal", ["-x"]],
  ["ghostty", ["-e"]],
  ["kitty", []],
  ["alacritty", ["-e"]],
  ["wezterm", ["start", "--"]],
  ["foot", []],
  ["xterm", ["-e"]],
];

/* the command that opens this system's terminal on the script; null when there is none */
export function terminalCommand(
  script: string,
  env: LaunchEnv,
  wsl: { distro: string; user: string },
): string[] | null {
  if (env.platform === "darwin") return ["open", "-a", "Terminal", script];
  if (env.platform === "win32") {
    if (env.which("wt.exe")) return ["wt.exe", "new-tab", "cmd", "/k", script];
    return ["cmd", "/c", "start", "", "cmd", "/k", script];
  }
  if (env.wsl && wsl.distro) {
    const inside = ["wsl.exe", "-d", wsl.distro, "-u", wsl.user, "--exec", "/bin/sh", script];
    if (env.which("wt.exe")) return ["wt.exe", "new-tab", ...inside];
    if (env.which("cmd.exe")) return ["cmd.exe", "/c", "start", ...inside];
  }
  for (const [bin, args] of LINUX) if (env.which(bin)) return [bin, ...args, "/bin/sh", script];
  return null;
}

/* the distribution's name: a service started outside a terminal does not have WSL_DISTRO_NAME */
function wslDistro(): string {
  if (process.env.WSL_DISTRO_NAME) return process.env.WSL_DISTRO_NAME;
  try {
    const p = Bun.spawnSync(["wslpath", "-w", "/"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    return /^\\\\[^\\]+\\([^\\]+)/.exec(p.stdout.toString())?.[1] ?? "";
  } catch {
    return "";
  }
}

/* `[launcher] command` (D94): words separated by spaces, {agent_argv} standing for the whole `forge continue …` */
export function customCommand(template: string, v: { intent: string; cwd: string; argv: string[] }): string[] {
  return template
    .trim()
    .split(/\s+/)
    .flatMap((w) =>
      w === "{agent_argv}"
        ? v.argv
        : [
            w
              .replaceAll("{intent}", v.intent)
              .replaceAll("{cwd}", v.cwd)
              .replaceAll("{agent_argv}", v.argv.map(quote).join(" ")),
          ],
    );
}

/* starts it and waits a moment: a launcher that fails says so at once, one that works stays open or leaves with 0 */
async function started(cmd: string[], cwd?: string): Promise<boolean> {
  try {
    const p = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    p.unref();
    const code = await Promise.race([p.exited, Bun.sleep(1500).then(() => 0)]);
    return code === 0;
  } catch {
    return false;
  }
}

export type Opened = { opened: boolean; command: string; agent: string };

/* Opens the dev's terminal on the intent. `opened: false` is not an error: the command is there to copy (C18). */
export async function openAgent(
  home: string,
  project: string,
  ref: unknown,
  wanted?: unknown,
  env: LaunchEnv = currentEnv(),
): Promise<Opened> {
  const i = getIntent(home, project, ref);
  openable(i);
  /* two on the same session would write over each other */
  if (["running", "stopping"].includes(liveView(home, project, i.ref).state))
    throw new ProjectError("invalid", "the agent is working on this intent inside Forge; stop it first");
  const cwd = folderOf(home, project);
  const agent = chooseAgent(home, project, wanted);
  /* its own window takes the place of the one in the page */
  endTerminalOf(home, project, i.ref);
  rememberAgent(home, project, agent.id);
  keepChoice(home, project, i.ref, agent.inside ? agent.id + TERMINAL : agent.id);
  const argv = continueCommand(i, agent.id);
  const answer = (opened: boolean): Opened => ({ opened, command: copyCommand(i, agent.id), agent: agent.id });

  const { launcher } = readMachine(home);
  if (launcher?.default === "custom" && typeof launcher.command === "string" && launcher.command.trim())
    if (await started(customCommand(launcher.command, { intent: i.id, cwd, argv }), cwd)) return answer(true);

  const dir = mkdtempSync(join(tmpdir(), "forge-open-"));
  const script = join(dir, env.platform === "win32" ? "run.cmd" : env.platform === "darwin" ? "run.command" : "run.sh");
  writeFileSync(script, scriptFor(argv, cwd, dir, env.platform));
  chmodSync(script, 0o700);
  const cmd = terminalCommand(
    script,
    env,
    env.wsl ? { distro: wslDistro(), user: userInfo().username } : { distro: "", user: "" },
  );
  const failed = () => {
    rmSync(dir, { recursive: true, force: true });
    return answer(false);
  };
  if (!cmd) return failed();
  /* a Windows program complains about a WSL (UNC) working directory */
  return (await started(cmd, env.wsl && existsSync("/mnt/c") ? "/mnt/c" : undefined)) ? answer(true) : failed();
}
