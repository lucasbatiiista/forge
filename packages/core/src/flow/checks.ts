/* The commands that say whether a work unit is right, with no AI: the user reads them before the construction starts, and
   Forge runs them in the unit's folder. They run what agents wrote, with the user's own rights. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { agentEnv } from "./turn.ts";
import type { Commands } from "./types.ts";

const LIMIT_MS = 15 * 60_000;
const TAIL = 12_000;
const COMMAND_MAX = 400;
const CHECKS_MAX = 6;

/* what the repo itself says, for the user to confirm */
export function suggestCommands(dir: string): Commands {
  const has = (f: string) => existsSync(join(dir, f));
  if (has("package.json")) {
    let scripts: Record<string, unknown> = {};
    try {
      scripts = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts as typeof scripts) ?? {};
    } catch {
      /* the user writes them */
    }
    const [run, prepare] =
      has("bun.lock") || has("bun.lockb")
        ? ["bun run", "bun install --frozen-lockfile"]
        : has("pnpm-lock.yaml")
          ? ["pnpm run", "pnpm install --frozen-lockfile"]
          : has("yarn.lock")
            ? ["yarn run", "yarn install"]
            : ["npm run", has("package-lock.json") ? "npm ci" : ""];
    const find = (...names: string[]) =>
      names.find((n) => typeof scripts[n] === "string" && !/no test specified/.test(String(scripts[n])));
    const test = find("test", "test:unit");
    const checks = [find("typecheck", "type-check", "check-types", "tsc"), find("lint", "check")];
    return {
      prepare,
      test: test ? `${run} ${test}` : "",
      checks: checks.flatMap((c) => (c ? [`${run} ${c}`] : [])),
    };
  }
  if (has("Cargo.toml")) return { prepare: "", test: "cargo test", checks: ["cargo clippy -- -D warnings"] };
  if (has("go.mod")) return { prepare: "", test: "go test ./...", checks: ["go vet ./..."] };
  if (has("pyproject.toml") || has("pytest.ini")) return { prepare: "", test: "pytest", checks: [] };
  return { prepare: "", test: "", checks: [] };
}

export function readCommands(v: unknown): Commands {
  const c = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const one = (x: unknown): string => {
    if (x === undefined || x === null) return "";
    if (typeof x !== "string" || x.length > COMMAND_MAX || /[\r\n\0]/.test(x))
      throw new ProjectError("invalid", `a command is one line of up to ${COMMAND_MAX} characters`);
    return x.trim();
  };
  const checks = c.checks ?? [];
  if (!Array.isArray(checks) || checks.length > CHECKS_MAX)
    throw new ProjectError("invalid", `the other checks are a list of up to ${CHECKS_MAX} commands`);
  return { prepare: one(c.prepare), test: one(c.test), checks: checks.map(one).filter(Boolean) };
}

export type Ran = { ok: boolean; seconds: number; output: string; late: boolean };
export type Running = { end: Promise<Ran>; kill: () => void };

/* one command, in a group of its own: ending it ends what it started */
export function runCommand(command: string, cwd: string, limitMs = LIMIT_MS): Running {
  const from = performance.now();
  const windows = process.platform === "win32";
  const p = Bun.spawn(windows ? ["cmd", "/c", command] : ["sh", "-c", `exec 2>&1\n${command}`], {
    cwd,
    /* CI: no watch mode and no question. A Forge started by a git hook must not send the command to another repo. */
    env: { ...Object.fromEntries(Object.entries(agentEnv()).filter(([k]) => !k.startsWith("GIT_"))), CI: "1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: !windows,
  });
  const kill = () => {
    try {
      if (windows) p.kill();
      else process.kill(-p.pid, "SIGKILL");
    } catch {
      /* it ended meanwhile */
    }
  };
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    kill();
  }, limitMs);
  const read = async () => {
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of p.stdout) output = (output + decoder.decode(chunk, { stream: true })).slice(-TAIL * 2);
    return output;
  };
  const end = (async () => {
    /* what it left running in the background keeps the output open: it does not hold the result */
    const text = read();
    const code = await p.exited;
    const output = await Promise.race([text, Bun.sleep(1_000).then(() => (kill(), text))]);
    clearTimeout(timer);
    return {
      ok: code === 0,
      seconds: Math.round((performance.now() - from) / 100) / 10,
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the colors of a terminal
      output: output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").slice(-TAIL),
      late,
    };
  })();
  return { end, kill };
}

const TEST_PLACE = /(^|\/)(tests?|specs?|__tests__|__mocks__|__snapshots__|e2e|cypress|fixtures?|testdata)\//i;
const TEST_NAME = /(^|[/._-])(tests?|spec|conftest)[._-]|_test\.[^/]+$/i;
const TEST_CLASS = /(Tests?|Spec|IT)\.[a-z]+$/;
/* The files that are locked: what is written for the tests can be next to the code they need (a stub), which who builds
   has to be able to change. In a project with names of its own, all of them. */
export function testFiles(files: string[]): string[] {
  const found = files.filter((f) => TEST_PLACE.test(f) || TEST_NAME.test(f) || TEST_CLASS.test(f));
  return found.length ? found : files;
}
