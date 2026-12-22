/* The agent's own terminal inside the page (D215), through the API, against a fake `claude` on a real pseudo-terminal. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAgent } from "../src/flow/agents.ts";
import { createIntent } from "../src/flow/intents.ts";
import { chooseFor, chosenFor, liveView, startLive, stopLive } from "../src/flow/live.ts";
import { canTerminal, stopAllTerminals } from "../src/flow/terminal.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-terminal-"));
const home = join(root, "home");
const bin = join(root, "bin");
const P = "finannze";
const { PATH, HOME } = process.env;

/* says who it is and what it got; ^C interrupts its "work", "bye" leaves; in the page's chat it waits to be stopped */
const FAKE = `#!/bin/sh
[ "$1" = "-p" ] && { read message; read interrupt; exit 0; }
echo "agent $$ in $(pwd) home $FORGE_HOME size $(stty size)"
trap 'echo interrupted' INT
trap 'echo size $(stty size)' WINCH
sleep 3333 &
while :; do
  read line || continue
  [ "$line" = bye ] && { echo leaving; kill %1; exit 7; }
  echo "got <$line>"
done
`;

let server: ReturnType<typeof startUi>;
beforeAll(() => {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), FAKE);
  chmodSync(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.HOME = root;
  writeFileSync(join(root, ".claude.json"), JSON.stringify({ mcpServers: { forge: {} } }));
});
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, P, { folder: root });
  server = startUi(home, 0);
});
afterEach(async () => {
  stopAllTerminals();
  await server.stop(true);
});
afterAll(() => {
  process.env.PATH = PATH;
  process.env.HOME = HOME;
  rmSync(root, { recursive: true, force: true });
});

const create = () => createIntent(home, P, { idea: "An idea" }, { via: "ui" }).intent.ref;
const url = (ref: string, path = "") =>
  `http://127.0.0.1:${server.port}/api/projects/${P}/intents/${ref}/terminal${path}`;
const post = async (ref: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) => {
  const r = await fetch(url(ref, path), { method: "POST", body: JSON.stringify(body), headers });
  return { status: r.status, ...((await r.json()) as { ok: boolean; data?: any; error?: { message: string } }) };
};
const openIt = async (ref: string, size = {}) => (await post(ref, "", { agent: "claude-code", ...size })).data.id;

/* what a page has: the text so far and how it ended */
function watch(ref: string, id: string) {
  const seen = { text: "", events: [] as { type: string; [k: string]: unknown }[] };
  const stop = new AbortController();
  void (async () => {
    const r = await fetch(url(ref, `/${id}/events`), { signal: stop.signal });
    const chars = new TextDecoder();
    const lines = new TextDecoder();
    let rest = "";
    for await (const chunk of r.body!) {
      rest += lines.decode(chunk, { stream: true });
      const parts = rest.split("\n\n");
      rest = parts.pop()!;
      for (const p of parts) {
        const data = /^data: (.*)$/m.exec(p)?.[1];
        if (!data) continue;
        const e = JSON.parse(data);
        if (e.type === "data" || e.type === "all")
          seen.text += chars.decode(Buffer.from(e.data, "base64"), { stream: true });
        else seen.events.push(e);
      }
    }
  })().catch(() => {});
  return { seen, stop: () => stop.abort() };
}
const until = async (what: () => unknown) => {
  for (let n = 0; n < 500; n++) {
    if (what()) return;
    await Bun.sleep(10);
  }
  throw new Error(`never happened: ${what}`);
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidIn = (text: string) => Number(/agent (\d+)/.exec(text)![1]);
const group = (pid: number) =>
  Bun.spawnSync(["ps", "-o", "pid=", "--ppid", String(pid)])
    .stdout.toString()
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);

describe.if(canTerminal)("a terminal in the page", () => {
  test("runs the agent in the project's implementation folder, takes what is typed, resizes and is there for a page that comes back", async () => {
    const ref = create();
    const id = await openIt(ref, { cols: 91, rows: 21 });
    const a = watch(ref, id);
    await until(() => a.seen.text.includes("size 21 91"));
    expect(a.seen.text).toContain(`in ${root} home ${home}`);
    expect(liveView(home, P, ref)).toMatchObject({ terminal: id, chosen: "claude-code:terminal", canTerminal: true });
    await post(ref, `/${id}/input`, { data: "olá, você\r" });
    await until(() => a.seen.text.includes("got <olá, você>"));
    await post(ref, `/${id}/size`, { cols: 120, rows: 33 });
    await until(() => a.seen.text.includes("size 33 120"));
    await post(ref, `/${id}/input`, { data: "\x03" });
    await until(() => a.seen.text.includes("interrupted"));
    /* opening again is the same one; the newest page shows it, from the start */
    expect(await openIt(ref)).toBe(id);
    const b = watch(ref, id);
    await until(() => b.seen.text.includes("interrupted"));
    expect(b.seen.text).toContain("got <olá, você>");
    await until(() => a.seen.events.length);
    expect(a.seen.events).toEqual([{ type: "taken" }]);
    /* nobody watching: it goes on */
    b.stop();
    await Bun.sleep(50);
    await post(ref, `/${id}/input`, { data: "alone\r" });
    const c = watch(ref, id);
    await until(() => c.seen.text.includes("got <alone>"));
    await post(ref, `/${id}/input`, { data: "bye\r" });
    await until(() => c.seen.events.length);
    expect(c.seen.events).toEqual([{ type: "end", code: 7, stopped: false }]);
    expect(liveView(home, P, ref)).toMatchObject({ terminal: null, chosen: "claude-code" });
  });

  test("ending it leaves nothing running", async () => {
    const ref = create();
    const id = await openIt(ref);
    const a = watch(ref, id);
    await until(() => a.seen.text.includes("agent "));
    const pid = pidIn(a.seen.text);
    await until(() => group(pid).length);
    const all = [pid, ...group(pid)];
    await post(ref, `/${id}/stop`);
    await until(() => a.seen.events.length);
    expect(a.seen.events[0]).toMatchObject({ type: "end", stopped: true });
    await until(() => !all.some(alive));
    expect((await post(ref, `/${id}/input`, { data: "x" })).status).toBe(404);
  });

  test("it and the page's chat never work at the same time; canceling ends it", async () => {
    const ref = create();
    startLive(home, P, ref, {});
    expect((await post(ref, "", { agent: "claude-code" })).error!.message).toContain("stop it first");
    stopLive(home, P, ref);
    await until(() => liveView(home, P, ref).state === "stopped");
    const id = await openIt(ref);
    expect(() => startLive(home, P, ref, {})).toThrow("in the terminal of this page");
    /* the chat takes it back */
    chooseFor(home, P, ref, "claude-code");
    expect(liveView(home, P, ref)).toMatchObject({ terminal: null, chosen: "claude-code" });
    const again = await openIt(ref);
    expect(again).not.toBe(id);
    const a = watch(ref, again);
    await until(() => a.seen.text.includes("agent "));
    await fetch(url(ref).replace("/terminal", "/cancel"), { method: "POST" });
    await until(() => !alive(pidIn(a.seen.text)));
    expect((await post(ref, "", { agent: "claude-code" })).error!.message).toContain("canceled");
  });

  test("Forge leaving ends it and gives the intent back to the page at once", async () => {
    const ref = create();
    await openIt(ref);
    stopAllTerminals();
    expect(liveView(home, P, ref)).toMatchObject({ terminal: null, chosen: "claude-code" });
  });

  test("only the first page to show it answers what the agent asked when it started", async () => {
    const ref = create();
    const id = await openIt(ref);
    const first = async () => {
      const stop = new AbortController();
      const r = await fetch(url(ref, `/${id}/events`), { signal: stop.signal });
      const { value } = await r.body!.getReader().read();
      stop.abort();
      return JSON.parse(/^data: (.*)$/m.exec(new TextDecoder().decode(value))![1]!).first;
    };
    expect([await first(), await first()]).toEqual([true, false]);
  });

  test("its own window takes its place", async () => {
    const ref = create();
    await openIt(ref);
    writeFileSync(
      join(home, "local", "machine.toml"),
      '[launcher]\ndefault = "custom"\ncommand = "true {agent_argv}"\n',
    );
    writeSettings(home, P, { folder: root });
    expect((await openAgent(home, P, ref, "claude-code")).opened).toBe(true);
    expect(liveView(home, P, ref).terminal).toBeNull();
    await Bun.sleep(100);
    expect(chosenFor(home, P, ref)).toBe("claude-code:terminal");
  });

  test("only the page that has its id uses it, and no other site", async () => {
    const ref = create();
    const evil = { Origin: "https://evil.example" };
    expect((await post(ref, "", { agent: "claude-code" }, evil)).status).toBe(403);
    expect((await post(ref, "", { agent: "claude-code" }, { Host: "evil.example" })).status).toBe(403);
    const id = await openIt(ref);
    for (const act of ["input", "size", "stop"]) {
      expect((await post(ref, `/${id}/${act}`, { data: "x" }, evil)).status).toBe(403);
      expect((await post(ref, `/guess/${act}`, { data: "x" })).status).toBe(404);
    }
    expect((await fetch(url(ref, `/${id}/events`), { headers: evil })).status).toBe(403);
    expect((await fetch(url(ref, "/guess/events"))).status).toBe(404);
    expect((await post(ref, `/${id}/input`, { data: 5 })).ok).toBe(false);
    expect(liveView(home, P, ref).terminal).toBe(id);
  });
});
