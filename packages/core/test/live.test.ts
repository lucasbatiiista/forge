/* An agent inside the page (D211), against a fake `claude` that plays the part its message asks for. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRun, installedAgents, knownAgents, openAgent } from "../src/flow/agents.ts";
import { cancelIntent, createIntent, getIntent, proposeProfile, startStage } from "../src/flow/intents.ts";
import {
  andGoOn,
  chooseFor,
  liveItems,
  liveView,
  savedRun,
  startLive,
  startReview,
  stopAllLive,
  stopLive,
  subscribe,
} from "../src/flow/live.ts";
import { nextStep } from "../src/flow/next.ts";
import { submitDoc } from "../src/flow/prd.ts";
import { reviewSome } from "../src/flow/review-run.ts";
import { writeReviewPrefs } from "../src/flow/review-settings.ts";
import { answerFindings } from "../src/flow/reviews.ts";
import { answerQuestions, askQuestions, closeInterview } from "../src/flow/rounds.ts";
import { decideOn } from "../src/flow/split.ts";
import type { LiveItem } from "../src/flow/types.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";
import { PRD, SPEC } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-live-"));
const home = join(root, "home");
const bin = join(root, "bin");
const calls = join(root, "calls.jsonl");
const P = "finannze";
const ui = { via: "ui" };
const agent = { via: "claude-code" };
const { PATH, HOME } = process.env;

const FAKE = `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "mcp" || args[0] === "--version") process.exit(0);
const session = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "s-" + process.pid;
const say = (o) => console.log(JSON.stringify({ session_id: session, ...o }));
let left = "";
let stop = () => {};
const stopped = new Promise((r) => (stop = r));
process.stdin.on("data", async (d) => {
  left += d;
  const lines = left.split("\\n");
  left = lines.pop();
  for (const l of lines) {
    const m = JSON.parse(l);
    if (m.type === "control_request") stop();
    else await play(m.message.content);
  }
});
process.stdin.on("end", () => process.exit(0));
async function play(text) {
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, text, pid: process.pid }) + "\\n");
  if (text.includes("LOST") && session === "gone") {
    say({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found"] });
    return;
  }
  say({ type: "system", subtype: "init", apiKeySource: text.includes("KEY") ? "ANTHROPIC_API_KEY" : "none" });
  /* another agent reviewing a document: what it finds is in the file beside this one */
  if (args.includes("--system-prompt")) {
    const found = await Bun.file(${JSON.stringify(join(root, "found.json"))}).text().catch(() => "no answer");
    say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: process.cwd() + "/a/b.md" } }] } });
    if (found === "SLOW") { await stopped; return say({ type: "result", subtype: "success", is_error: false, result: "" }); }
    say({ type: "assistant", message: { content: [{ type: "text", text: found }] } });
    return say({ type: "result", subtype: "success", is_error: false, result: found });
  }
  if (text.includes("CRASH")) { console.error("boom"); process.exit(3); }
  console.log("not json");
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: process.cwd() + "/a/b.md" } }] } });
  say({ type: "stream_event", event: { type: "message_start" } });
  say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hel" } } });
  say({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.161 }, seven_day: { utilization: 0.68 } } } });
  if (text.includes("DEAF")) process.stdin.removeAllListeners("end");
  if (text.includes("DEAF")) await new Promise(() => {});
  if (text.includes("WAIT")) {
    await Promise.race([stopped, Bun.sleep(400).then(() => null)]);
  }
  if (text.includes("LOGIN")) return say({ type: "result", subtype: "success", is_error: true, result: "Please run /login" });
  say({ type: "assistant", message: { content: [{ type: "text", text: "hello " + text.slice(0, 12) }] } });
  say({ type: "result", subtype: "success", is_error: false, result: "hello" });
}
`;

const create = () => createIntent(home, P, { idea: "An idea" }, ui).intent.ref;
const seen = () =>
  existsSync(calls)
    ? readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { args: string[]; text: string; pid: number })
    : [];
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1] ?? "";
const rest = async (ref: string) => {
  for (let n = 0; n < 400; n++) {
    if (!["running", "stopping"].includes(liveView(home, P, ref).state)) return liveView(home, P, ref);
    await Bun.sleep(10);
  }
  throw new Error("still running");
};
const texts = (ref: string, kind: LiveItem["kind"]) =>
  liveItems(home, P, ref)
    .filter((x) => x.kind === kind)
    .map((x) => x.text);

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeFileSync(join(bin, "claude"), FAKE);
  chmodSync(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  /* a machine of its own: what is installed here does not matter */
  process.env.HOME = root;
  writeFileSync(join(root, ".claude.json"), JSON.stringify({ mcpServers: { forge: {} } }));
  writeSettings(home, P, { folder: root });
});
afterAll(() => {
  process.env.PATH = PATH;
  process.env.HOME = HOME;
  rmSync(root, { recursive: true, force: true });
});

describe("a turn", () => {
  test("runs the user's CLI, reading only, and keeps the conversation on this machine", async () => {
    const ref = create();
    const changes: string[] = [];
    const off = subscribe(home, P, ref, (c) => changes.push(c.type));
    expect(liveView(home, P, ref).state).toBe("none");
    expect(startLive(home, P, ref, {})).toMatchObject({ state: "running", agent: "claude-code" });
    expect(await rest(ref)).toMatchObject({ state: "idle", usage: { session: 16, week: 68 }, apiKey: false });
    off();
    const [call] = seen();
    expect(call!.text).toStartWith(`Work on Forge intent ${ref}`);
    expect(call!.args).toContain("--restricted");
    expect(after(call!.args, "--tools")).toBe("Read,Glob,Grep");
    expect(JSON.parse(after(call!.args, "--mcp-config")).mcpServers.forge.env.FORGE_HOME).toBe(home);
    expect(liveItems(home, P, ref)).toMatchObject([
      { id: 1, kind: "tool", tool: "read", text: "a/b.md" },
      { id: 2, kind: "text", text: "hello Work on Forg" },
    ]);
    expect(changes).toContain("partial");
    expect(existsSync(join(home, "local", "agents", P, `${ref}.jsonl`))).toBe(true);
    /* the next one goes on in the same session, and a terminal can too */
    startLive(home, P, ref, { message: " and you? " });
    await rest(ref);
    const session = savedRun(home, P, ref)!.session!;
    expect(seen()[1]).toMatchObject({ text: "and you?" });
    expect(after(seen()[1]!.args, "--resume")).toBe(session);
    expect(agentRun(home, P, ref, "claude-code").cmd.slice(1, 3)).toEqual(["--resume", session]);
  });
  test("a second start is the same turn; what is written meanwhile goes after it", async () => {
    const ref = create();
    startLive(home, P, ref, { message: "WAIT" });
    startLive(home, P, ref, {});
    expect(startLive(home, P, ref, { message: "one" }).queued).toEqual(["one"]);
    startLive(home, P, ref, { message: "two" });
    expect(openAgent(home, P, ref, "claude-code")).rejects.toThrow("stop it first");
    await rest(ref);
    expect(
      seen()
        .map((c) => c.text)
        .slice(1),
    ).toEqual(["one\n\ntwo"]);
    expect(texts(ref, "user")).toEqual(["WAIT", "one\n\ntwo"]);
  });
  test("stopping: it answers to being asked, or is ended", async () => {
    const ref = create();
    startLive(home, P, ref, { message: "WAIT" });
    await Bun.sleep(150);
    startLive(home, P, ref, { message: "later" });
    expect(stopLive(home, P, ref).state).toBe("stopping");
    expect((await rest(ref)).state).toBe("stopped");
    expect(texts(ref, "note")).toEqual(["stopped"]);
    expect(seen()).toHaveLength(1);
    startLive(home, P, ref, { message: "DEAF" });
    await Bun.sleep(150);
    stopLive(home, P, ref);
    expect((await rest(ref)).state).toBe("stopped");
  });
  test("a crash, a missing sign-in and a lost session say so or recover", async () => {
    const ref = create();
    startLive(home, P, ref, { message: "CRASH" });
    expect((await rest(ref)).state).toBe("failed");
    expect(liveItems(home, P, ref).at(-1)).toMatchObject({ kind: "note", text: "failed", detail: "boom" });
    startLive(home, P, ref, { message: "LOGIN KEY" });
    expect(await rest(ref)).toMatchObject({ state: "failed", apiKey: true });
    expect(liveItems(home, P, ref).at(-1)!.detail).toBe("Please run /login");
    /* a failure that is not a lost session keeps the conversation */
    const kept = savedRun(home, P, ref)!.session;
    startLive(home, P, ref, { message: "LOGIN again" });
    expect((await rest(ref)).state).toBe("failed");
    expect(savedRun(home, P, ref)!.session).toBe(kept);
    expect(texts(ref, "user").filter((x) => x === "LOGIN again")).toHaveLength(1);
    const file = join(home, "local", "agents", P, `${ref}.json`);
    writeFileSync(file, JSON.stringify({ ...savedRun(home, P, ref), session: "gone", state: "idle" }));
    startLive(home, P, ref, { message: "LOST" });
    expect((await rest(ref)).state).toBe("idle");
    expect(seen().at(-1)!.args).not.toContain("--resume");
    expect(seen().at(-1)!.text).toContain("The user also wrote:\nLOST");
    expect(texts(ref, "user").filter((x) => x === "LOST")).toHaveLength(1);
    /* Forge ended in the middle */
    writeFileSync(file, JSON.stringify({ ...savedRun(home, P, ref), state: "running" }));
    expect(liveView(home, P, ref).state).toBe("interrupted");
  });
  test("bad input, a canceled intent and too many at once are refused", async () => {
    const refs = [create(), create(), create(), create()];
    expect(() => startLive(home, P, refs[0], { message: "" })).toThrow("the message");
    expect(() => startLive(home, P, refs[0], { agent: "nope" })).toThrow("not an agent");
    for (const r of refs.slice(0, 3)) startLive(home, P, r, { message: "WAIT" });
    expect(() => startLive(home, P, refs[3], {})).toThrow("already working");
    await Promise.all(refs.map(rest));
  });
});

describe("when Forge ends in the middle", () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /* another Forge, that starts the turn and stays */
  const forge = async (ref: string) => {
    const code = `import { startLive } from ${JSON.stringify(join(import.meta.dir, "../src/flow/live.ts"))};
      startLive(${JSON.stringify(home)}, "${P}", "${ref}", { message: "DEAF" }); setInterval(() => {}, 1000);`;
    writeFileSync(join(root, "forge.ts"), code);
    const proc = Bun.spawn([process.execPath, join(root, "forge.ts")], { env: { ...process.env }, stderr: "inherit" });
    for (let n = 0; n < 300 && !liveItems(home, P, ref).some((x) => x.kind === "tool"); n++) await Bun.sleep(10);
    return { proc, pid: seen().at(-1)!.pid };
  };
  test("its agents end with it", async () => {
    const ref = create();
    const { proc, pid } = await forge(ref);
    expect(alive(pid)).toBe(true);
    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(143);
    for (let n = 0; n < 100 && alive(pid); n++) await Bun.sleep(10);
    expect(alive(pid)).toBe(false);
  });
  test("killed outright, the next turn ends what was left, and does not take it for another agent", async () => {
    const ref = create();
    const { proc, pid } = await forge(ref);
    startStage(home, P, ref, agent); // what its last call saved
    proc.kill("SIGKILL");
    await proc.exited;
    expect(alive(pid)).toBe(true);
    expect(liveView(home, P, ref)).toMatchObject({ state: "interrupted", busyElsewhere: false });
    /* a server that starts ends it too, unless the Forge that runs it is still there */
    const second = await forge(create());
    startUi(home, 0).stop(true);
    for (let n = 0; n < 100 && alive(pid); n++) await Bun.sleep(10);
    expect([alive(pid), alive(second.pid)]).toEqual([false, true]);
    second.proc.kill("SIGTERM");
    startLive(home, P, ref, {});
    expect((await rest(ref)).state).toBe("idle");
  });
});

describe("going on by itself", () => {
  const propose = (ref: string) => {
    startStage(home, P, ref, agent);
    proposeProfile(home, P, ref, { profile: "feature", type: "feat", reason: "x", large: true }, agent);
  };
  const divide = (ref: string) =>
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "triage", verdict: "split" }, ui));
  test("after a decision on the page, without the tools that decide", async () => {
    const ref = create();
    startLive(home, P, ref, {});
    propose(ref); // what the agent does in its turn
    await rest(ref);
    divide(ref);
    expect(liveView(home, P, ref).state).toBe("running");
    await rest(ref);
    const [mine, auto] = seen();
    expect(after(mine!.args, "--allowedTools")).toContain("record_decision");
    expect(auto!.text).toStartWith("The user decided or answered");
    expect(after(auto!.args, "--allowedTools")).not.toContain("record_decision");
    expect(after(auto!.args, "--disallowedTools")).toContain("mcp__forge__record_decision");
    expect(after(auto!.args, "--disallowedTools")).toContain("mcp__forge__answer_questions");
    /* nothing was delivered: it does not try again by itself */
    expect(seen()).toHaveLength(2);
    /* some answers are missing: the user still has the turn */
    askQuestions(
      home,
      P,
      ref,
      [
        { text: "A?", recommended: "a" },
        { text: "B?", recommended: "b" },
      ],
      agent,
    );
    await Bun.sleep(5);
    startLive(home, P, ref, { message: "hm" });
    await rest(ref);
    andGoOn(home, P, ref, () => answerQuestions(home, P, ref, { answers: [{ id: "Q1", answer: "x" }] }, ui));
    expect(seen()).toHaveLength(3);
    andGoOn(home, P, ref, () => answerQuestions(home, P, ref, { all_recommended: true }, ui));
    await rest(ref);
    expect(seen()).toHaveLength(4);
    /* back to one intent, the triage waits for the user again; confirmed, the interview starts by itself */
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "split", verdict: "one" }, ui));
    expect(liveView(home, P, ref).state).toBe("idle");
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "triage", profile: "feature", type: "feat" }, ui));
    expect(liveView(home, P, ref).state).toBe("running");
    startStage(home, P, ref, agent);
    askQuestions(home, P, ref, [{ text: "C?", recommended: "c" }], agent);
    await rest(ref);
    expect(seen()).toHaveLength(5);
    expect(after(seen()[4]!.args, "--allowedTools")).toContain("mcp__forge__record_fact");
    expect(after(seen()[4]!.args, "--allowedTools")).toContain("mcp__forge__close_interview");
    /* what the agent does in the turn the answer starts: it closes and writes, and then the user has to decide */
    andGoOn(home, P, ref, () => answerQuestions(home, P, ref, { all_recommended: true }, ui));
    startStage(home, P, ref, agent);
    closeInterview(home, P, ref, agent);
    startStage(home, P, ref, agent);
    submitDoc(home, P, ref, "prd", { text: PRD, base: 0 }, agent);
    await rest(ref);
    expect(seen()).toHaveLength(6);
    const tools = after(seen()[5]!.args, "--allowedTools")!;
    expect(tools).toContain("mcp__forge__submit_prd");
    expect(tools).not.toContain("mcp__forge__record_decision");
    /* changes asked for on the page: it goes on by itself; approved: there is nothing more to do in this version */
    const what = "prd";
    andGoOn(home, P, ref, () =>
      decideOn(home, P, ref, { what, verdict: "changes", version: 1, comment: "Totals" }, ui),
    );
    startStage(home, P, ref, agent);
    submitDoc(home, P, ref, "prd", { text: PRD.replace("It shows.", "It shows the total."), base: 1 }, agent);
    await rest(ref);
    expect(seen()).toHaveLength(7);
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what, verdict: "approved", version: 2 }, ui));
    expect(liveView(home, P, ref).state).toBe("idle");
    expect(seen()).toHaveLength(7);
    expect(getIntent(home, P, ref).stage).toMatchObject({ id: "spec", state: "waiting", waitingFor: "level" });
    /* the user's answer starts it again, by itself */
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "level", level: "all" }, ui));
    expect(liveView(home, P, ref).state).toBe("running");
    await rest(ref);
  });
  test("a decision while it still talks waits for the end of the turn", async () => {
    const ref = create();
    startLive(home, P, ref, { message: "WAIT" });
    propose(ref);
    divide(ref);
    expect(seen().length).toBeLessThan(2);
    await rest(ref);
    expect(seen()).toHaveLength(2);
  });
  test("also when the clock stepped back after what it did", async () => {
    const ref = create();
    startLive(home, P, ref, {});
    propose(ref);
    const yaml = join(home, "projects", P, "work", ref, "intent.yaml");
    const ahead = readFileSync(yaml, "utf8").replace(/(\nlast:\n {2}at: )\S+/, "$12099-01-01T00:00:00Z");
    expect(ahead).toContain("2099");
    writeFileSync(yaml, ahead);
    await rest(ref);
    divide(ref);
    expect(liveView(home, P, ref).state).toBe("running");
    await rest(ref);
  });
  test("an intent canceled meanwhile starts nothing more", async () => {
    const ref = create();
    startLive(home, P, ref, { message: "WAIT" });
    startLive(home, P, ref, { message: "more" });
    cancelIntent(home, P, ref, ui);
    await rest(ref);
    expect(seen()).toHaveLength(1);
  });
  test("Forge restarting by itself leaves the turn to go on later", async () => {
    const ref = create();
    startLive(home, P, ref, {});
    await rest(ref);
    startLive(home, P, ref, { message: "WAIT" });
    startLive(home, P, ref, { message: "more" });
    stopAllLive();
    expect((await rest(ref)).state).toBe("interrupted");
    expect(savedRun(home, P, ref)!.session).toBeTruthy();
    expect(texts(ref, "note")).toEqual([]);
  });
  test("never when it was not started here, or a terminal took the intent over", async () => {
    const ref = create();
    propose(ref);
    divide(ref);
    expect(liveView(home, P, ref).state).toBe("none");
    const other = create();
    startLive(home, P, other, {});
    await rest(other);
    /* a terminal comes, on a clock that stepped back: earlier than the end of ours */
    const file = join(home, "local", "agents", P, `${other}.json`);
    writeFileSync(file, JSON.stringify({ ...savedRun(home, P, other), ended: "2099-01-01T00:00:00Z" }));
    startStage(home, P, other, agent);
    expect(liveView(home, P, other).busyElsewhere).toBe(true);
    expect(() => startLive(home, P, other, {})).toThrow("another agent");
    propose(other);
    divide(other);
    expect(liveView(home, P, other).state).toBe("idle");
    expect(seen()).toHaveLength(1);
    startLive(home, P, other, { force: true });
    await rest(other);
  });
});

describe("the review by another agent", () => {
  const found = (text: string) => writeFileSync(join(root, "found.json"), text);
  const finding = {
    section: 5,
    serious: true,
    problem: "It loses the pins",
    evidence: "a.ts:1",
    suggestion: "Keep them",
  };
  const review = (ref: string) => getIntent(home, P, ref).spec!.review;
  const send = (ref: string, text = SPEC, base = 0) =>
    submitDoc(home, P, ref, "spec", { text, base, requirements: 1 }, agent);
  const approve = (ref: string, version: number) =>
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "spec", version }, ui));
  /* until the last of the turns that follow one another */
  const settled = async (ref: string) => {
    for (let n = 0; n < 60; n++) {
      await rest(ref);
      await Bun.sleep(15);
      if (!["running", "stopping"].includes(liveView(home, P, ref).state)) return;
    }
  };
  /* an agent in the page that is about to write the Spec */
  async function writing(message = "WAIT"): Promise<string> {
    const ref = createIntent(home, P, { idea: "See the month", profile: "feature", type: "feat" }, ui).intent.ref;
    startStage(home, P, ref, agent);
    closeInterview(home, P, ref, agent);
    startStage(home, P, ref, agent);
    submitDoc(home, P, ref, "prd", { text: PRD, base: 0 }, agent);
    decideOn(home, P, ref, { what: "prd", version: 1 }, ui);
    decideOn(home, P, ref, { what: "level", level: "all" }, ui);
    chooseFor(home, P, ref, "claude-code");
    startLive(home, P, ref, { message });
    startStage(home, P, ref, agent);
    return ref;
  }

  test("starts by itself, reads only, and with nothing found the document goes to the user, who goes on as always", async () => {
    found('{"findings": []}');
    const ref = await writing();
    send(ref);
    expect(review(ref).state).toBe("due");
    expect(nextStep(home, P, ref, agent)).toMatchObject({ action: "stop" });
    await settled(ref);
    expect(seen()).toHaveLength(2);
    const { args, text } = seen()[1]!;
    expect(after(args, "--tools")).toBe("Read,Glob,Grep");
    expect(after(args, "--allowedTools")).not.toContain("submit_spec");
    expect(args).toContain("--no-session-persistence");
    expect(args).not.toContain("--effort");
    expect(text).toContain("## The approved requirements");
    expect(review(ref)).toMatchObject({
      state: "done",
      open: 0,
      last: { version: 1, agent: "claude-code", findings: [] },
    });
    expect(getIntent(home, P, ref)).toMatchObject({ needsYou: true, stage: { waitingFor: "spec" } });
    expect(texts(ref, "note")).toEqual(["review-clean"]);
    expect(nextStep(home, P, ref, agent).action).toBe("ask_the_user");
    /* what the reviewer did does not look like someone in a terminal */
    approve(ref, 1);
    expect(liveView(home, P, ref).state).toBe("running");
    await settled(ref);
    expect(seen()).toHaveLength(3);
  });

  test("what it finds goes to who wrote it, once, and the user sees what became of it", async () => {
    found(
      JSON.stringify({ findings: [finding, { ...finding, problem: "Too slow", serious: false }, { problem: "" }] }),
    );
    const ref = await writing();
    send(ref);
    while (review(ref).state !== "answering") await Bun.sleep(5);
    expect(getIntent(home, P, ref).needsYou).toBe(false);
    expect(liveView(home, P, ref).review).toMatchObject({ doc: "spec", phase: "answering" });
    expect(() => approve(ref, 1)).toThrow("dealing with");
    const step = nextStep(home, P, ref, agent);
    expect(step).toMatchObject({
      action: "work",
      deliver: { tool: "submit_spec" },
      or: { tool: "ask_questions" },
      also: { tool: "answer_findings" },
      read: { findings: [{ id: "F1" }, { id: "F2" }], current: { version: 1 } },
    });
    const answer = (findings: unknown) => answerFindings(home, getIntent(home, P, ref), { findings });
    expect(() => answer([{ id: "F1", outcome: "fixed", note: "x" }])).toThrow("corrected version");
    send(ref, SPEC.replace("One more page.", "On the home."), 1);
    answer([{ id: "F1", outcome: "fixed", note: "Kept in the file" }]);
    expect(() => answer([{ id: "F2", outcome: "kept" }])).toThrow("why not");
    answer([{ id: "F2", outcome: "kept", note: "It is not slow" }]);
    await settled(ref);
    expect(seen()).toHaveLength(3);
    expect(seen()[2]!.text).toContain("Another agent reviewed");
    expect(review(ref)).toMatchObject({
      state: "done",
      open: 0,
      count: 1,
      last: { findings: [{ outcome: { state: "fixed", version: 2 } }, { outcome: { state: "kept" } }] },
    });
    expect(getIntent(home, P, ref).needsYou).toBe(true);
    /* again only when the user asks */
    found('{"findings": []}');
    startReview(home, P, ref, "spec");
    await settled(ref);
    expect(review(ref)).toMatchObject({ count: 2, last: { version: 2, findings: [] } });
    approve(ref, 2);
    await settled(ref);
  });

  test("a finding can become a question, and the answer brings the document back to it", async () => {
    found(JSON.stringify({ findings: [finding] }));
    const ref = await writing();
    send(ref);
    while (review(ref).state !== "answering") await Bun.sleep(5);
    askQuestions(home, P, ref, [{ text: "Where?", recommended: "In the file" }], agent);
    expect(getIntent(home, P, ref).stage).toMatchObject({ id: "spec", waitingFor: "answers" });
    await settled(ref);
    andGoOn(home, P, ref, () => answerQuestions(home, P, ref, { all_recommended: true }, ui));
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      action: "work",
      read: { findings: [{ id: "F1" }] },
      also: { tool: "answer_findings" },
    });
    await settled(ref);
  });

  test("one that fails, or that the user stops, leaves the document to be approved", async () => {
    const ref = await writing();
    send(ref);
    await settled(ref);
    expect(review(ref)).toMatchObject({ state: "failed", failure: "bad-answer", last: null });
    expect(nextStep(home, P, ref, agent).action).toBe("ask_the_user");
    found("SLOW");
    startReview(home, P, ref, "spec");
    await Bun.sleep(200);
    expect(review(ref).state).toBe("running");
    expect(getIntent(home, P, ref).needsYou).toBe(false);
    expect(liveView(home, P, ref)).toMatchObject({ state: "running", review: { phase: "running" } });
    expect(() => startReview(home, P, ref, "spec")).toThrow("working");
    expect(() => approve(ref, 1)).toThrow("reviewing");
    stopLive(home, P, ref);
    await settled(ref);
    expect(review(ref).state).toBe("stopped");
    approve(ref, 1);
    expect(getIntent(home, P, ref).stage.id).toBe("plan");
    await settled(ref);
  });

  test("off for the project, off for all, or written by the user: none", async () => {
    writeSettings(home, P, { review: { spec: false } });
    const ref = await writing();
    send(ref);
    expect(review(ref).state).toBe("none");
    writeSettings(home, P, { review: { spec: null } });
    expect(review(ref).state).toBe("due");
    writeReviewPrefs(home, { spec: false }, []);
    expect(review(ref).state).toBe("none");
    writeSettings(home, P, { review: { spec: true } });
    expect(review(ref).state).toBe("due");
    submitDoc(home, P, ref, "spec", { text: SPEC.replace("One more page.", "Mine."), base: 1, requirements: 1 }, ui);
    expect(review(ref).state).toBe("none");
    await settled(ref);
    expect(seen()).toHaveLength(1);
  });

  test("in a terminal the agent is told to ask for it, and waits for the answer", async () => {
    found(JSON.stringify({ findings: [finding] }));
    const ref = await writing("hi");
    await settled(ref);
    send(ref);
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      action: "work",
      deliver: { tool: "review_document", fields: { document: "spec" } },
    });
    expect(await reviewSome(home, P, ref, "spec", "claude-code", 5_000)).toMatchObject({ state: "done", open: 1 });
    expect(nextStep(home, P, ref, agent).also?.tool).toBe("answer_findings");
    /* the user can decide without waiting for the answers */
    decideOn(home, P, ref, { what: "spec", version: 1 }, ui);
    expect(review(ref).open).toBe(0);
  });
});

describe("changing the agent", () => {
  const fake = (name: string) => {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  };
  test("another one goes on from what is recorded, with the conversation; and back", async () => {
    fake("opencode");
    const ref = create();
    startLive(home, P, ref, { message: "keep it simple" });
    startStage(home, P, ref, agent);
    await rest(ref);
    const session = savedRun(home, P, ref)!.session!;
    expect(liveView(home, P, ref).chosen).toBe("claude-code");
    expect(chooseFor(home, P, ref, "opencode")).toMatchObject({
      chosen: "opencode",
      agent: "claude-code",
      state: "idle",
    });
    /* the server missing in it is told by the open; here only what it would run */
    const step = nextStep(home, P, ref, { via: "opencode" });
    expect(step.action).toBe("work");
    expect(step.read!.conversation).toEqual([
      { who: "user", text: "keep it simple" },
      { who: "claude-code", text: "hello Work on Forg" },
    ]);
    expect(step.instructions).toContain("Another agent worked on this intent");
    expect(nextStep(home, P, ref, agent).read!.conversation).toBeUndefined();
    /* a decision on the page does not wake the one that was left */
    const by = { via: "opencode" };
    proposeProfile(home, P, ref, { profile: "feature", type: "feat", reason: "x", large: true }, by);
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "triage", verdict: "split" }, ui));
    expect(seen()).toHaveLength(1);
    /* back: what the other did is known, and it goes on after the user's next act */
    askQuestions(home, P, ref, [{ text: "A?", recommended: "a" }], by);
    expect(chooseFor(home, P, ref, "claude-code")).toMatchObject({ chosen: "claude-code", busyElsewhere: false });
    andGoOn(home, P, ref, () => answerQuestions(home, P, ref, { all_recommended: true }, ui));
    await rest(ref);
    expect(after(seen()[1]!.args, "--resume")).toBe(session);
  });
  test("one chosen before it ever ran goes on by itself after the user answers", async () => {
    const ref = create();
    startStage(home, P, ref, { via: "opencode" });
    proposeProfile(home, P, ref, { profile: "feature", type: "feat", reason: "x", large: true }, { via: "opencode" });
    expect(chooseFor(home, P, ref, "claude-code")).toMatchObject({ state: "none", chosen: "claude-code" });
    andGoOn(home, P, ref, () => decideOn(home, P, ref, { what: "triage", verdict: "split" }, ui));
    await rest(ref);
    expect(seen()[0]!.text).toStartWith("Work on Forge intent");
  });
  test("the one at work stops; an unknown one is refused; the terminal keeps its choice", async () => {
    const ref = create();
    startLive(home, P, ref, { message: "WAIT" });
    await Bun.sleep(150);
    expect(() => chooseFor(home, P, ref, "nope")).toThrow("not installed");
    expect(chooseFor(home, P, ref, "claude-code").state).toBe("running");
    expect(chooseFor(home, P, ref, "claude-code:terminal").state).toBe("stopping");
    expect((await rest(ref)).state).toBe("stopped");
    chooseFor(home, P, ref, "claude-code");
    const told: unknown[] = [];
    const off = subscribe(home, P, ref, (c) => told.push(c.type === "view" && c.view.chosen));
    expect(agentRun(home, P, ref).agent.id).toBe("claude-code");
    off();
    expect(told).toEqual(["claude-code:terminal"]);
    expect(liveView(home, P, ref).chosen).toBe("claude-code:terminal");
  });
});

test("an agent that is not installed is listed, and cannot be chosen", () => {
  const ref = create();
  const codex = () => knownAgents().find((a) => a.id === "codex")!;
  expect(knownAgents().find((a) => a.id === "claude-code")).toMatchObject({ installed: true, inside: true });
  expect(codex()).toMatchObject({ installed: false, inside: true });
  expect(installedAgents().map((a) => a.id)).toEqual(["claude-code"]);
  expect(() => chooseFor(home, P, ref, "codex")).toThrow("not installed");
  expect(() => agentRun(home, P, ref, "codex")).toThrow("not an agent installed here");
});

test("the API: only this page starts, reads and decides", async () => {
  const ref = create();
  const server = startUi(home, 0);
  const base = `http://127.0.0.1:${server.port}/api/projects/${P}/intents`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body), headers });
  try {
    const evil = { Origin: "https://evil.example" };
    for (const path of ["", `/${ref}/agent`, `/${ref}/agent/stop`, `/${ref}/decisions`, `/${ref}/answers`])
      expect((await post(path, { idea: "x" }, evil)).status).toBe(403);
    const put = { method: "PUT", body: '{"agent":"claude-code"}' };
    expect((await fetch(`${base}/${ref}/agent`, { ...put, headers: evil })).status).toBe(403);
    expect((await fetch(`${base}/${ref}/agent`, put)).status).toBe(200);
    for (const path of ["agent", "agent/events"])
      expect((await fetch(`${base}/${ref}/${path}`, { headers: { Host: "evil.example" } })).status).toBe(403);
    expect(liveView(home, P, ref).state).toBe("none");

    const events = await fetch(`${base}/${ref}/agent/events`);
    const reader = events.body!.getReader();
    let got = "";
    const until = async (what: string) => {
      while (!got.includes(what)) got += new TextDecoder().decode((await reader.read()).value);
    };
    await until("event: all");
    const r = await post(`/${ref}/agent`, {}, { Origin: "http://127.0.0.1:5170" });
    expect(((await r.json()) as any).data.state).toBe("running");
    await until('"state":"idle"');
    expect(got).toContain('"type":"item"');
    await reader.cancel();
  } finally {
    server.stop(true);
  }
});
