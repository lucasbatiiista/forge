/* The commands that say whether a work unit is right, with no AI: the user reads them before the construction starts, and
   Forge runs them in the unit's folder. They run what agents wrote, with the user's own rights. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { endTree } from "../system.ts";
import { agentEnv } from "./turn.ts";
import type { Commands } from "./types.ts";

const LIMIT_MS = 15 * 60_000;
const TAIL = 12_000;
const COMMAND_MAX = 600;
const CHECKS_MAX = 6;

const NONE: Commands = { prepare: "", test: "", checks: [] };

/* what a folder says of itself; null when it is of nothing Forge knows */
function commandsIn(dir: string): Commands | null {
  const has = (f: string) => existsSync(join(dir, f));
  if (has("package.json")) {
    let pkg: Record<string, unknown> = {};
    try {
      pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as typeof pkg;
    } catch {
      /* the user writes them */
    }
    const scripts = (pkg.scripts ?? {}) as Record<string, unknown>;
    const needs = ["dependencies", "devDependencies"].some((k) => Object.keys((pkg[k] as object) ?? {}).length > 0);
    const manager = String(pkg.packageManager ?? "").split("@")[0];
    const [run, prepare] =
      has("bun.lock") || has("bun.lockb")
        ? ["bun run", "bun install --frozen-lockfile"]
        : has("pnpm-lock.yaml")
          ? ["pnpm run", "pnpm install --frozen-lockfile"]
          : has("yarn.lock")
            ? ["yarn run", "yarn install"]
            : has("package-lock.json")
              ? ["npm run", "npm ci"]
              : /* no lock yet: the first install makes it */
                ["bun", "pnpm", "yarn"].includes(manager!)
                ? [`${manager} run`, needs ? `${manager} install` : ""]
                : ["npm run", needs ? "npm install" : ""];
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
  if (filesIn(dir).some((f) => /\.(sln|slnx|csproj)$/i.test(f)))
    return { prepare: "dotnet restore", test: "dotnet test", checks: [] };
  return null;
}
const filesIn = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const APPS_MAX = 6;
/* the apps of a repo that has several, each in a folder: web/ and api/, or apps/web */
function appsIn(dir: string, under = "", depth = 0): [string, Commands][] {
  return readdirSync(join(dir, under), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^(\.|node_modules$|dist$|build$|bin$|obj$|target$|vendor$)/.test(d.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((d): [string, Commands][] => {
      const at = under ? `${under}/${d.name}` : d.name;
      if (/\s|["'$`\\]/.test(at)) return [];
      const own = commandsIn(join(dir, at));
      return own ? [[at, own]] : depth < 1 ? appsIn(dir, at, depth + 1) : [];
    })
    .slice(0, APPS_MAX);
}

/* what the repo itself says, for the user to confirm */
export function suggestCommands(dir: string): Commands {
  const own = commandsIn(dir);
  if (own) return own;
  const apps = filesIn(dir).length ? appsIn(dir) : [];
  if (!apps.length) return NONE;
  const each = (pick: (c: Commands) => string) =>
    apps
      .filter(([, c]) => pick(c))
      .map(([at, c]) => `(cd ${at} && ${pick(c)})`)
      .join(" && ");
  return {
    prepare: each((c) => c.prepare),
    test: each((c) => c.test),
    checks: apps.flatMap(([at, c]) => c.checks.map((x) => `(cd ${at} && ${x})`)).slice(0, CHECKS_MAX),
  };
}

/* the exact versions of the dependencies, written by the first install of a repo that is starting */
const LOCK_FILE =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|packages\.lock\.json)$/;
export const lockFiles = (files: string[]) => files.filter((f) => LOCK_FILE.test(f));

/* "COMMANDS: {…}" at the end of what an agent said, on the repo it started; null when it is not there or is wrong */
export function saidCommands(text: string): Record<string, unknown> | null {
  const line = /^\W*COMMANDS:\s*(\{.*\})\s*`*\s*$/m.exec(text)?.[1];
  try {
    const v: unknown = line ? JSON.parse(line) : null;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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
  const p = Bun.spawn(windows ? ["cmd", "/d", "/s", "/c", `"${command}"`] : ["sh", "-c", `exec 2>&1\n${command}`], {
    cwd,
    /* CI: no watch mode and no question. A Forge started by a git hook must not send the command to another repo. */
    env: { ...Object.fromEntries(Object.entries(agentEnv()).filter(([k]) => !k.startsWith("GIT_"))), CI: "1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: !windows,
    /* cmd reads the line as the user wrote it: its quotes are not escaped */
    windowsVerbatimArguments: windows,
    windowsHide: true,
  });
  const kill = () => {
    try {
      if (windows) endTree(p);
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
  let output = "";
  const read = async () => {
    const take = async (from: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      for await (const chunk of from) output = (output + decoder.decode(chunk, { stream: true })).slice(-TAIL * 2);
    };
    /* cmd has no way to join them for the whole line, and errors that nobody reads would stop the command */
    await Promise.all([take(p.stdout), take(p.stderr)]);
  };
  const end = (async () => {
    /* what it left running in the background keeps the output open: it does not hold the result */
    const text = read();
    const code = await p.exited;
    /* on Windows what outlives the command is out of its tree and cannot be ended here: what was said so far is enough */
    await Promise.race([text, Bun.sleep(1_000).then(() => (kill(), Promise.race([text, Bun.sleep(500)])))]);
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
