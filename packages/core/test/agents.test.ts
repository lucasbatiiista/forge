/* Opening an agent on an intent (Spec section 6): the commands built, `forge continue` with stand-in agents, the API. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyCommand, customCommand, scriptFor, terminalCommand } from "../src/flow/agents.ts";
import { createIntent, type IntentView } from "../src/flow/intents.ts";
import { renameProject } from "../src/projects/projects.ts";
import { writeSettings } from "../src/projects/settings.ts";
import type { LaunchEnv } from "../src/ui-server/launch.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
let root: string;
let home: string;
let folder: string;
let bin: string;
let intent: IntentView;

/* a machine of its own: HOME, PATH and the Forge home all in a folder with a space and a quote in its name */
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge agents' "));
  home = join(root, "home");
  folder = join(root, "my project");
  bin = join(root, "bin");
  for (const d of [folder, bin, join(root, ".gemini", "config")]) mkdirSync(d, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, "finannze", { folder });
  intent = createIntent(home, "finannze", { title: "Export" }, { via: "test" }).intent;
  for (const name of ["claude", "opencode", "agy"]) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\nprintf '%s\\n' "$0" "$PWD" "$FORGE_HOME" "$@" > "${root}/ran"\nexit \${STUB_EXIT:-3}\n`,
    );
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(root, ".claude.json"), JSON.stringify({ mcpServers: { forge: {} } }));
  writeFileSync(join(root, ".gemini", "config", "mcp_config.json"), "not json");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const env = () => ({
  PATH: `${bin}:/usr/bin:/bin`,
  HOME: root,
  FORGE_HOME: home,
  SHELL: "/bin/true",
  XDG_CONFIG_HOME: join(root, ".config"),
});
const cli = (...args: string[]) => {
  rmSync(join(root, "ran"), { force: true });
  const r = Bun.spawnSync([process.execPath, CLI, ...args], { env: env() });
  const ran = existsSync(join(root, "ran")) ? readFileSync(join(root, "ran"), "utf8").trimEnd().split("\n") : null;
  return { exit: r.exitCode, err: r.stderr.toString(), ran };
};

describe("forge continue", () => {
  test("with several agents and no history, the user says which", () => {
    const r = cli("continue", "1");
    expect(r).toMatchObject({ exit: 1, ran: null });
    expect(r.err).toContain("claude-code, opencode, antigravity");
  });
  test("runs the agent in the project's implementation folder with one message, and leaves with its code", () => {
    const r = cli("continue", "1", "--agent", "claude-code");
    expect(r.exit).toBe(3);
    expect(r.ran!.slice(0, 3)).toEqual([join(bin, "claude"), folder, home]);
    expect(r.ran).toHaveLength(4);
    expect(r.ran![3]).toContain(
      `next_step tool of the forge MCP server with intent ${intent.ref} and project finannze`,
    );
  });
  test("the last one is remembered, and follows the project's new id", () => {
    expect(cli("continue", "1").ran![0]).toBe(join(bin, "claude"));
    renameProject(home, "finannze", "money");
    expect(cli("continue", "1", "--project", "money").ran![0]).toBe(join(bin, "claude"));
    renameProject(home, "money", "finannze");
  });
  test("an agent without the server is refused; a config that cannot be read is only a warning", () => {
    const no = cli("continue", "1", "--agent", "opencode");
    expect(no).toMatchObject({ exit: 1, ran: null });
    expect(no.err).toContain("forge mcp install");
    const unsure = cli("continue", "1", "--agent", "antigravity");
    expect(unsure.err).toContain("could not read");
    expect(unsure.ran![3]).toBe("-i");
  });
  test("forge start creates the intent and opens it", () => {
    const r = cli("start", "--project", "finannze", "--title", "Another", "--agent", "claude-code");
    expect(r.ran![3]).toContain("0002-another");
  });
});

describe("the terminal", () => {
  const on = (platform: NodeJS.Platform, has: string[], wsl = false): LaunchEnv => ({
    platform,
    wsl,
    which: (c) => (has.includes(c) ? c : null),
  });
  const wsl = { distro: "Ubuntu", user: "ana" };
  test("one command per system, or none", () => {
    expect(terminalCommand("/tmp/x/run.sh", on("linux", ["wt.exe", "xterm"], true), wsl)).toEqual(
      "wt.exe new-tab wsl.exe -d Ubuntu -u ana --exec /bin/sh /tmp/x/run.sh".split(" "),
    );
    expect(terminalCommand("/tmp/x/run.sh", on("linux", ["cmd.exe"], true), wsl)?.[0]).toBe("cmd.exe");
    expect(terminalCommand("/tmp/x/run.sh", on("linux", ["konsole", "xterm"]), wsl)?.[0]).toBe("konsole");
    expect(terminalCommand("/tmp/x/run.sh", on("linux", []), wsl)).toBeNull();
    expect(terminalCommand("/tmp/x/run.command", on("darwin", []), wsl)?.[0]).toBe("open");
    expect(terminalCommand("C:\\x\\run.cmd", on("win32", ["wt.exe"]), wsl)?.at(-1)).toBe("C:\\x\\run.cmd");
  });
  test("the script survives spaces and quotes, and deletes itself", () => {
    const dir = mkdtempSync(join(root, "it's a dir "));
    const script = join(dir, "run.sh");
    const out = join(root, "out");
    writeFileSync(
      script,
      scriptFor(["/bin/sh", "-c", 'pwd > "$0"; echo "$1" >> "$0"', out, "it's; $HOME"], folder, dir, "linux"),
    );
    Bun.spawnSync(["/bin/sh", script], { env: env() });
    expect(readFileSync(out, "utf8")).toBe(`${folder}\nit's; $HOME\n`);
    expect(existsSync(dir)).toBe(false);
  });
  test("a custom launcher gets each argument whole", () => {
    const v = { intent: "0001", cwd: "/a b", argv: ["forge", "continue", "0001-x"] };
    expect(customCommand("herdr start forge-{intent} --cwd {cwd} -- {agent_argv}", v)).toEqual([
      "herdr",
      "start",
      "forge-0001",
      "--cwd",
      "/a b",
      "--",
      "forge",
      "continue",
      "0001-x",
    ]);
  });
  test("the command to copy runs the same thing", () => {
    expect(copyCommand(intent, "opencode", "linux")).toEndWith(
      `continue ${intent.ref} --project finannze --agent opencode`,
    );
  });
});

describe("API", () => {
  let proc: ReturnType<typeof Bun.spawn>;
  let url: string;
  beforeAll(async () => {
    const p = Bun.spawn([process.execPath, CLI, "ui", "--port", "0", "--no-open"], {
      env: { ...env(), STUB_EXIT: "0" },
      stdout: "pipe",
    });
    proc = p;
    let text = "";
    for await (const chunk of p.stdout) {
      text += new TextDecoder().decode(chunk);
      const m = /http:\/\/127\.0\.0\.1:\d+/.exec(text);
      if (m) {
        url = `${m[0]}/api/projects/finannze`;
        break;
      }
    }
  });
  afterAll(() => proc.kill());
  const post = async (path: string, body: unknown, headers = {}) => {
    const r = await fetch(url + path, { method: "POST", body: JSON.stringify(body), headers });
    return { status: r.status, body: (await r.json()) as { data: { opened: boolean; command: string } } };
  };
  const ranLater = async () => {
    for (let i = 0; i < 100; i++) {
      if (existsSync(join(root, "ran"))) return readFileSync(join(root, "ran"), "utf8");
      await Bun.sleep(50);
    }
    return null;
  };
  test("lists the installed agents and the last one", async () => {
    const r = (await (await fetch(`${url}/agents`)).json()) as { data: unknown };
    expect(r.data).toMatchObject({
      agents: [
        { id: "claude-code", installed: true, registered: true },
        { id: "codex", installed: false, registered: false, inside: true },
        { id: "gemini", installed: false, inside: false },
        { id: "opencode", installed: true, registered: false },
        { id: "antigravity", installed: true, registered: null },
      ],
      last: "claude-code",
    });
  });
  test("opens through the configured launcher, and answers with the command to copy", async () => {
    const machine = join(home, "local", "machine.toml");
    const before = readFileSync(machine, "utf8");
    rmSync(join(root, "ran"), { force: true });
    writeFileSync(machine, `${before}\n[launcher]\ndefault = "custom"\ncommand = "{agent_argv}"\n`);
    const r = await post(`/intents/${intent.ref}/open`, { agent: "claude-code" });
    expect(r.body.data).toMatchObject({ opened: true });
    expect(r.body.data.command).toContain(`continue ${intent.ref}`);
    expect(await ranLater()).toContain(intent.ref);
    writeFileSync(machine, before);
  });
  test("refuses another site, an unknown agent and one without the server", async () => {
    const open = `/intents/${intent.ref}/open`;
    expect((await post(open, { agent: "claude-code" }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await post(open, { agent: "rm" })).status).toBe(400);
    expect((await post(open, { agent: "opencode" })).status).toBe(400);
  });
  test("a decision from the page", async () => {
    const r = await post(`/intents/${intent.ref}/decisions`, { what: "triage", profile: "feature", type: "feat" });
    expect(r.body.data).toMatchObject({ profile: "feature", last: { via: "ui" } });
  });
});
