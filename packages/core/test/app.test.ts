/* `forge ui --app`: Forge ends with the desktop app that started it */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIntent } from "../src/flow/intents.ts";
import { writeSettings } from "../src/projects/settings.ts";

const root = mkdtempSync(join(tmpdir(), "forge-app-"));
cpSync(join(import.meta.dir, "fixtures", "home"), root, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const start = (...flags: string[]) => startWith({}, ...flags);
async function startWith(env: Record<string, string>, ...flags: string[]) {
  const proc = Bun.spawn(
    [process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "ui", "--port", "0", "--no-open", ...flags],
    { env: { ...process.env, FORGE_HOME: root, ...env }, stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  const reader = proc.stdout.getReader();
  const line = new TextDecoder().decode((await reader.read()).value);
  const url = line.match(/http:\/\/[^ ]+/)?.[0];
  if (!url) throw new Error(`no address in: ${line}`);
  return { proc, url };
}

test("the app's engine says what the app needs to know, and ends when the app lets go", async () => {
  const { proc, url } = await start("--app");
  const { data } = (await (await fetch(`${url}api/forge`)).json()) as { data: Record<string, unknown> };
  expect(data).toMatchObject({ app: "forge-ui", home: root, pid: proc.pid, held: true, busy: false });
  proc.stdin.end();
  expect(await proc.exited).toBe(0);
});

test("without --app, Forge does not depend on its stdin", async () => {
  const { proc, url } = await start();
  proc.stdin.end();
  await Bun.sleep(500);
  const { data } = (await (await fetch(`${url}api/forge`)).json()) as { data: Record<string, unknown> };
  expect(data.held).toBe(false);
  proc.kill();
  await proc.exited;
});

/* a `claude` that works until the file `done` is there, and until then does not leave when its input ends: Forge has to end it */
const AGENT = (dir: string) => `#!${process.execPath}
import { existsSync, writeFileSync } from "node:fs";
if (process.argv[2] === "mcp" || process.argv[2] === "--version") process.exit(0);
const say = (o) => console.log(JSON.stringify({ session_id: "s", ...o }));
process.stdin.once("data", async () => {
  say({ type: "system", subtype: "init", apiKeySource: "none" });
  writeFileSync("${dir}/pid", String(process.pid));
  while (!existsSync("${dir}/done")) await Bun.sleep(20);
  say({ type: "result", subtype: "success", is_error: false, result: "hello" });
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
const until = async (what: string, is: () => boolean | Promise<boolean>) => {
  for (let n = 0; n < 200; n++) {
    if (await is()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("an agent at work keeps it busy, and ends with it", async () => {
  const dir = join(root, "machine");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "claude"), AGENT(dir));
  chmodSync(join(dir, "bin", "claude"), 0o755);
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ mcpServers: { forge: {} } }));
  writeSettings(root, "finannze", { folder: dir });
  const { ref } = createIntent(root, "finannze", { idea: "An idea" }, { via: "ui" }).intent;
  const { proc, url } = await startWith({ HOME: dir, PATH: `${dir}/bin:/usr/bin:/bin` }, "--app");
  const busy = async () => ((await (await fetch(`${url}api/forge`)).json()) as { data: { busy: boolean } }).data.busy;
  const work = async () => {
    rmSync(join(dir, "pid"), { force: true });
    const r = await fetch(`${url}api/projects/finannze/intents/${ref}/agent`, { method: "POST", body: "{}" });
    expect(await r.json()).toMatchObject({ ok: true });
    await until("the agent starts", () => existsSync(join(dir, "pid")));
    return Number(readFileSync(join(dir, "pid"), "utf8"));
  };
  expect(await busy()).toBe(false);
  await work();
  expect(await busy()).toBe(true);
  writeFileSync(join(dir, "done"), "");
  await until("it rests", async () => !(await busy()));
  rmSync(join(dir, "done"));
  const agent = await work();
  proc.stdin.end();
  expect(await proc.exited).toBe(0);
  await until("the agent ends", () => !alive(agent));
});
