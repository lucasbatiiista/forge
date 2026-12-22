/* Large ideas (D210): questions, the proposed list, the children and the relations between intents. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { creationOrder, cycleIn, mergeItems, phasesOf, removeItem } from "../src/flow/graph.ts";
import {
  cancelIntent,
  childrenOf,
  createIntent,
  getIntent,
  intentHistory,
  listIntents,
  proposeProfile,
  reopenIntent,
} from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { answerQuestions, askQuestions, readRounds } from "../src/flow/rounds.ts";
import { decideOn, proposeSplit, setRelations } from "../src/flow/split.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";

const root = mkdtempSync(join(tmpdir(), "forge-split-"));
const home = join(root, "home");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const P = "finannze";
const agent = { via: "some-agent" };
const ui = { via: "ui" };
const item = (key: string, ...depends_on: string[]) => ({
  key,
  title: `Title ${key}`,
  description: `What ${key} delivers`,
  profile: "feature",
  type: "feat",
  reason: `Why ${key}`,
  depends_on,
});
/* listed out of order on purpose: "charges" comes first and needs "base" */
const ITEMS = [
  item("charges", "base"),
  item("base"),
  item("categories", "base"),
  item("summary", "charges", "categories"),
];
const file = (ref: string) => join(home, "projects", P, "work", ref, "intent.yaml");
const start = (idea = "A whole finance system") => createIntent(home, P, { idea }, ui).intent.ref;
const divide = (ref: string) => decideOn(home, P, ref, { what: "triage", verdict: "split" }, ui);
function proposed() {
  const ref = start();
  divide(ref);
  proposeSplit(home, P, ref, { overview: "For one person", items: ITEMS }, agent);
  return ref;
}
function split() {
  const ref = proposed();
  decideOn(home, P, ref, { what: "split", version: 1, items: ITEMS }, ui);
  const by = new Map(childrenOf(home, P, ref).map((c) => [c.key!, c]));
  return { ref, of: (k: string) => by.get(k)! };
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  writeSettings(home, P, { folder: root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the list and its dependencies", () => {
  const n = (key: string, ...depends_on: string[]) => ({ key, depends_on, title: key, description: `d-${key}` });
  test("phases, order and cycles", () => {
    expect([...phasesOf(ITEMS)]).toEqual([
      ["base", 1],
      ["charges", 2],
      ["categories", 2],
      ["summary", 3],
    ]);
    expect(creationOrder(ITEMS).map((x) => x.key)).toEqual(["base", "charges", "categories", "summary"]);
    expect(cycleIn(ITEMS)).toBeNull();
    const round = [n("a", "b"), n("b", "c"), n("c", "a")];
    expect(cycleIn(round)).toEqual(["a", "b", "c", "a"]);
    expect(phasesOf(round).size).toBe(3);
  });
  test("removing one hands its dependencies to those that needed it", () => {
    expect(removeItem([n("a"), n("b", "a"), n("c", "b", "a")], "b")).toEqual([n("a"), n("c", "a")]);
    expect(removeItem([n("a")], "x")).toEqual([n("a")]);
  });
  test("merging joins texts and dependencies, and is refused when it would go around", () => {
    expect(mergeItems([n("a"), n("b", "a"), n("c", "b")], "b", "a")).toEqual([
      { ...n("a"), description: "d-a\n\nd-b" },
      n("c", "a"),
    ]);
    expect(mergeItems([n("a"), n("b", "a"), n("c", "b")], "c", "a")).toBeNull();
  });
});

describe("choosing to split", () => {
  test("the agent says it is large, and both ways offer the same two choices (C44)", () => {
    const ref = start();
    nextStep(home, P, ref, agent);
    const i = proposeProfile(
      home,
      P,
      ref,
      { profile: "feature", type: "feat", title: "All", reason: "Many", large: true },
      agent,
    );
    expect(i.proposal).toMatchObject({ large: true });
    expect(nextStep(home, P, ref, agent).instructions).toContain("offer two choices");
    const s = divide(ref);
    expect(s.stages.map((x) => x.id)).toEqual(["triage", "split"]);
    expect(s).toMatchObject({ profile: null, stage: { id: "split", state: "pending" }, needsYou: false });
    expect(() => divide(ref)).toThrow("already decided: split");
    /* and back, while nothing exists */
    const one = decideOn(home, P, ref, { what: "split", verdict: "one" }, ui);
    expect(one).toMatchObject({ stage: { id: "triage", state: "waiting", waitingFor: "profile" }, split: null });
    expect(one.stages.map((x) => x.id)).not.toContain("split");
    decideOn(home, P, ref, { what: "triage", profile: "feature", type: "feat" }, ui);
  });
  test("a suggestion made before this existed can be split too", () => {
    const ref = start();
    proposeProfile(home, P, ref, { profile: "feature", type: "feat", reason: "x" }, agent);
    expect(readFileSync(file(ref), "utf8")).not.toContain("large");
    expect(divide(ref).stage.id).toBe("split");
  });
});

describe("questions in rounds (C45)", () => {
  const ask = (ref: string, ...texts: string[]) =>
    askQuestions(
      home,
      P,
      ref,
      texts.map((text) => ({ text, recommended: `R ${text}`, options: ["a", "b"] })),
      agent,
    );
  test("asked by the agent, answered part here and part there", () => {
    const ref = start();
    expect(() => ask(ref, "Too early?")).toThrow("not at a stage that asks");
    divide(ref);
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      action: "work",
      deliver: { tool: "ask_questions" },
      or: { tool: "propose_split" },
    });
    expect(ask(ref, "Who?", "First?", "Out?")).toMatchObject({ needsYou: true, stage: { waitingFor: "answers" } });
    expect(() => ask(ref, "More?")).toThrow("already waits");
    expect(() => proposeSplit(home, P, ref, { overview: "x", items: ITEMS }, agent)).toThrow("questions waiting");
    answerQuestions(
      home,
      P,
      ref,
      {
        answers: [
          { id: "Q1", answer: " Just me " },
          { id: "Q3", out_of_scope: true },
        ],
      },
      ui,
    );
    const step = nextStep(home, P, ref, agent);
    expect(step.action).toBe("ask_the_user");
    expect((step.read!.questions as { id: string }[]).map((q) => q.id)).toEqual(["Q2"]);
    /* the last one in the chat: the agent goes on; on the page it would wait to be called */
    expect(answerQuestions(home, P, ref, { all_recommended: true }, agent).stage.state).toBe("running");
    const [round] = readRounds(home, P, ref);
    expect(round!.questions).toMatchObject([
      { id: "Q1", state: "answered", answer: "Just me", via: "ui" },
      { id: "Q2", state: "answered", answer: "R First?", via: "some-agent" },
      { id: "Q3", state: "out-of-scope" },
    ]);
    answerQuestions(home, P, ref, { answers: [{ id: "Q1", answer: "My family" }] }, ui);
    expect(readRounds(home, P, ref)[0]!.questions[0]).toMatchObject({
      answer: "My family",
      previous: [{ answer: "Just me", via: "ui" }],
    });
    ask(ref, "And now?");
    expect(readRounds(home, P, ref)[1]!.questions[0]!.id).toBe("Q4");
    expect(answerQuestions(home, P, ref, { all_recommended: true }, ui).stage.state).toBe("pending");
  });
  test("a bad round or answer writes nothing", () => {
    const ref = start();
    divide(ref);
    for (const bad of [
      [],
      [{ text: "x" }],
      "x",
      [{ text: "", recommended: "y" }],
      [{ text: "x", recommended: "y", options: "z" }],
    ])
      expect(() => askQuestions(home, P, ref, bad, agent)).toThrow();
    expect(existsSync(join(file(ref), "..", "interview.yaml"))).toBe(false);
    ask(ref, "Who?");
    for (const bad of [{}, { answers: [{ id: "Q9", answer: "x" }] }, { answers: [{ id: "Q1" }] }, { answers: "x" }])
      expect(() => answerQuestions(home, P, ref, bad, ui)).toThrow();
    expect(readRounds(home, P, ref)[0]!.questions[0]!.state).toBe("open");
  });
});

describe("the proposed list (C46)", () => {
  test("a list that does not hold together is refused with the reason", () => {
    const ref = start();
    const propose = (items: unknown) => () => proposeSplit(home, P, ref, { overview: "x", items }, agent);
    expect(propose(ITEMS)).toThrow("has not chosen to split");
    divide(ref);
    expect(propose([item("a")])).toThrow("from 2 to 20");
    expect(propose([item("a"), item("a")])).toThrow("same key");
    expect(propose([item("a", "zz"), item("b")])).toThrow('"a" depends on "zz"');
    expect(propose([item("a", "b"), item("b", "a")])).toThrow("a → b → a");
    expect(propose([item("a"), { ...item("b"), profile: "big" }])).toThrow("delivery 2: the profile");
    expect(getIntent(home, P, ref).split).toBeNull();
  });
  test("what is confirmed is what was seen: a newer list refuses the old one", () => {
    const ref = proposed();
    expect(getIntent(home, P, ref)).toMatchObject({
      needsYou: true,
      stage: { waitingFor: "split" },
      split: { version: 1 },
    });
    proposeSplit(home, P, ref, { overview: "Another", items: ITEMS.slice(1, 3) }, agent);
    expect(() => decideOn(home, P, ref, { what: "split", version: 1, items: ITEMS }, ui)).toThrow("version 2");
    expect(listIntents(home, P)).toHaveLength(1);
  });
});

describe("creating the children (C47)", () => {
  test("in the order of the dependencies, pre-triaged, and nothing starts", () => {
    const { ref, of } = split();
    const parent = getIntent(home, P, ref);
    expect(parent).toMatchObject({
      stage: { id: "split", state: "done" },
      children: { total: 4, done: 0 },
      needsYou: false,
    });
    expect(childrenOf(home, P, ref).map((c) => [c.id, c.key, c.phase])).toEqual([
      ["0002", "base", 1],
      ["0003", "charges", 2],
      ["0004", "categories", 2],
      ["0005", "summary", 3],
    ]);
    expect(of("summary")).toMatchObject({
      profile: null,
      needsYou: false,
      order: 4,
      parent: { ref, title: parent.title },
      stage: { id: "triage", state: "pending" },
      proposal: { profile: "feature", title: "Title summary", via: "some-agent" },
      dependsOn: [{ id: "0003" }, { id: "0004" }],
    });
    expect(() => decideOn(home, P, ref, { what: "split", version: 1, items: ITEMS }, ui)).toThrow("already split");
    /* confirmed as it came, without opening an agent */
    expect(decideOn(home, P, of("base").ref, { what: "triage", profile: "feature", type: "feat" }, ui).stage.id).toBe(
      "interview",
    );
  });
  test("cut in the middle, confirming again creates only what is missing", () => {
    const { ref, of } = split();
    /* as a crash leaves it: the second child written and not recorded, the last two never made */
    const it = Bun.YAML.parse(readFileSync(file(ref), "utf8")) as Record<string, any>;
    it.stages.split = { state: "waiting", at: it.last.at, waiting_for: "split" };
    for (const x of it.split.items) if (x.key !== "base") x.created = null;
    writeFileSync(file(ref), Bun.YAML.stringify(it, null, 2));
    for (const k of ["categories", "summary"]) rmSync(join(file(of(k).ref), ".."), { recursive: true });
    /* a new list or going back would leave the created ones behind */
    expect(() => proposeSplit(home, P, ref, { overview: "x", items: ITEMS }, agent)).toThrow("confirmed");
    expect(() => decideOn(home, P, ref, { what: "split", verdict: "one" }, ui)).toThrow("confirmed");
    /* what is sent now does not matter: the list was already confirmed */
    decideOn(home, P, ref, { what: "split", version: 1, items: [] }, ui);
    expect(childrenOf(home, P, ref).map((c) => c.key)).toEqual(["base", "charges", "categories", "summary"]);
    expect(readdirSync(join(home, "projects", P, "work"))).toHaveLength(5);
  });
  test("the child's agent gets the overview and the answers, and cannot split it (C49, S50)", () => {
    const ref = start();
    divide(ref);
    askQuestions(home, P, ref, [{ text: "Who for?", recommended: "Me" }], agent);
    answerQuestions(home, P, ref, { all_recommended: true }, ui);
    proposeSplit(home, P, ref, { overview: "The whole", items: ITEMS }, agent);
    decideOn(home, P, ref, { what: "split", version: 1, items: ITEMS }, ui);
    const child = childrenOf(home, P, ref)[1]!;
    const step = nextStep(home, P, child.ref, agent);
    expect(step.read).toMatchObject({
      parent: { overview: "The whole", answers: [{ question: "Who for?", answer: "Me" }] },
      proposal: { title: "Title charges" },
      depends_on: [{ status: "active" }],
    });
    expect(step.instructions).not.toContain("large: true");
    expect(() => divide(child.ref)).toThrow("only one level");
    expect(() =>
      proposeProfile(home, P, child.ref, { profile: "feature", type: "feat", reason: "x", large: true }, agent),
    ).toThrow("only one level");
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      action: "stop",
      read: { deliveries: [{ waits_for: [] }, { waits_for: [expect.any(String)] }, {}, {}] },
    });
  });
});

describe("relations (C48, C50-C53)", () => {
  test("one more delivery later; canceling the parent leaves the children", () => {
    const { ref, of } = split();
    const { intent } = createIntent(home, P, { idea: "Export", parent: ref, depends_on: ["0005"] }, ui);
    expect(intent).toMatchObject({ parent: { ref }, order: 5, phase: 4, dependsOn: [{ id: "0005" }] });
    expect(() => createIntent(home, P, { idea: "x", parent: of("base").ref }, ui)).toThrow("was not split");
    cancelIntent(home, P, ref, ui);
    expect(childrenOf(home, P, ref).every((c) => c.status === "active")).toBe(true);
    expect(() => createIntent(home, P, { idea: "x", parent: ref }, ui)).toThrow("canceled");
  });
  test("a circle is refused, naming it, also through the parent", () => {
    const { ref, of } = split();
    expect(() => setRelations(home, P, of("base").ref, { depends_on: [of("summary").ref] }, ui)).toThrow(
      "0002 → 0005 → 0003 → 0002",
    );
    expect(() => setRelations(home, P, of("base").ref, { depends_on: ["0002"] }, ui)).toThrow("circle");
    expect(() => setRelations(home, P, of("base").ref, { depends_on: [ref] }, ui)).toThrow("circle");
    const other = start("Another one");
    setRelations(home, P, of("base").ref, { depends_on: [other] }, ui);
    expect(() => setRelations(home, P, other, { depends_on: [ref] }, ui)).toThrow("circle");
    setRelations(home, P, other, { depends_on: [] }, ui);
    expect(() => setRelations(home, P, other, { parent: ref }, ui)).not.toThrow();
  });
  test("only one level, by every way in; a new one closes no circle either", () => {
    const { ref, of } = split();
    const other = start("Another large one");
    divide(other);
    expect(() => setRelations(home, P, other, { parent: ref }, ui)).toThrow("only one level");
    proposeSplit(home, P, other, { overview: "x", items: ITEMS }, agent);
    decideOn(home, P, other, { what: "split", version: 1, items: ITEMS }, ui);
    expect(() => setRelations(home, P, other, { parent: ref }, ui)).toThrow("only one level");
    const loose = start("On its own");
    setRelations(home, P, loose, { depends_on: [ref] }, ui);
    expect(() => setRelations(home, P, loose, { parent: ref }, ui)).toThrow("circle");
    const count = listIntents(home, P).length;
    expect(() => createIntent(home, P, { idea: "x", parent: ref, depends_on: [ref] }, ui)).toThrow("the new one");
    expect(() => createIntent(home, P, { idea: "x", parent: ref, depends_on: [loose] }, ui)).toThrow("circle");
    expect(listIntents(home, P)).toHaveLength(count);
    expect(createIntent(home, P, { idea: "x", parent: ref, depends_on: [of("base").ref] }, ui).existing).toBeFalsy();
  });
  test("a canceled dependency shows, and is removed or the intent released", () => {
    const { of } = split();
    const ref = of("charges").ref;
    cancelIntent(home, P, of("base").ref, ui);
    expect(getIntent(home, P, ref).dependsOn).toMatchObject([{ status: "canceled", done: false }]);
    expect(setRelations(home, P, ref, { release: true }, ui).released).toBe(true);
    expect(setRelations(home, P, ref, { depends_on: [of("base").ref], order: 9 }, ui)).toMatchObject({
      released: true,
      order: 9,
    });
    expect(() => setRelations(home, P, of("categories").ref, { depends_on: ["0002", "0003"] }, ui)).not.toThrow();
    expect(() => setRelations(home, P, start("New"), { depends_on: ["0002"] }, ui)).toThrow("canceled");
    /* a new one was not what it was released from */
    expect(setRelations(home, P, ref, { depends_on: [start("Newer")] }, ui)).toMatchObject({ released: false });
    expect(setRelations(home, P, ref, { depends_on: [] }, ui).dependsOn).toEqual([]);
    expect(intentHistory(home, P, ref).map((e) => e.kind)).toContain("intent.released");
    reopenIntent(home, P, of("base").ref, ui);
  });
  test("bad input changes nothing", () => {
    const { of } = split();
    const before = readFileSync(file(of("base").ref), "utf8");
    for (const bad of [
      {},
      { order: 0 },
      { order: 1.5 },
      { release: "yes" },
      { depends_on: "0003" },
      { depends_on: ["0099"] },
      { parent: "0003" },
    ])
      expect(() => setRelations(home, P, of("base").ref, bad, ui)).toThrow();
    expect(readFileSync(file(of("base").ref), "utf8")).toBe(before);
  });
  test("held after the approved requirements, until what it needs is done", () => {
    const { ref, of } = split();
    const edit = (r: string, stages: object) => {
      const it = Bun.YAML.parse(readFileSync(file(r), "utf8")) as Record<string, any>;
      Object.assign(it.stages, stages);
      writeFileSync(file(r), Bun.YAML.stringify(it, null, 2));
    };
    const done = { state: "done", at: "2026-12-22T00:00:00-03:00" };
    edit(of("charges").ref, { triage: done, interview: done, prd: done });
    expect(getIntent(home, P, of("charges").ref)).toMatchObject({ held: true, needsYou: false });
    edit(of("base").ref, { closing: done });
    expect(getIntent(home, P, of("charges").ref).held).toBe(false);
    expect(getIntent(home, P, ref).children).toEqual({ total: 4, done: 1 });
  });
});

test("the API: answers, the decision, the children and the relations", async () => {
  const ref = start();
  const server = startUi(home, 0);
  const base = `http://127.0.0.1:${server.port}/api/projects/${P}/intents`;
  const send = async (path: string, body: unknown, method = "POST") => {
    const r = await fetch(`${base}/${path}`, { method, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    expect((await send(`${ref}/decisions`, { what: "triage", verdict: "split" })).body.data.stage.id).toBe("split");
    askQuestions(home, P, ref, [{ text: "Who?", recommended: "Me" }], agent);
    expect((await send(`${ref}/answers`, { answers: [{ id: "Q1", recommended: true }] })).body.data.stage.state).toBe(
      "pending",
    );
    proposeSplit(home, P, ref, { overview: "o", items: ITEMS }, agent);
    expect((await send(`${ref}/decisions`, { what: "split", version: 7, items: ITEMS })).status).toBe(409);
    expect((await send(`${ref}/decisions`, { what: "split", version: 1, items: ITEMS.slice(0, 2) })).status).toBe(200);
    const page = (await (await fetch(`${base}/${ref}`)).json()) as any;
    expect(page.data).toMatchObject({
      rounds: [{ questions: [{ answer: "Me" }] }],
      children: [{ id: "0002" }, { id: "0003" }],
    });
    expect((await send("0003/relations", { release: true }, "PUT")).body.data.released).toBe(true);
    expect((await send("0002/relations", { depends_on: ["0003"] }, "PUT")).status).toBe(400);
  } finally {
    server.stop(true);
  }
});

test("the CLI does the whole path with files", () => {
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, CLI, ...args, "--project", P, "--json"], {
      env: { ...process.env, FORGE_HOME: home },
    });
    return { exit: r.exitCode, out: JSON.parse(r.stdout.toString()) };
  };
  const put = (name: string, data: unknown) => {
    writeFileSync(join(root, name), JSON.stringify(data));
    return join(root, name);
  };
  start();
  expect(
    cli("intent", "propose", "1", "--profile", "feature", "--type", "feat", "--reason", "x", "--large").out.data.intent
      .proposal.large,
  ).toBe(true);
  expect(cli("approve", "1", "triage", "--split").exit).toBe(0);
  cli("interview", "ask", "1", "--file", put("q.json", { questions: [{ text: "Who?", recommended: "Me" }] }));
  expect(cli("interview", "answer", "1", "--recommended").out.data.interview[0].questions[0].answer).toBe("Me");
  cli("intent", "split", "1", "--file", put("s.json", { overview: "o", items: ITEMS }));
  expect(cli("approve", "1", "split", "--version", "9").out.error.code).toBe("STALE");
  expect(cli("approve", "1", "split", "--version", "1").out.data.children).toHaveLength(4);
  expect(cli("intent", "relate", "5", "--depends-on", "none", "--order", "1").out.data.intent).toMatchObject({
    dependsOn: [],
    order: 1,
  });
  expect(cli("intent", "show", "1").out.data.children).toHaveLength(4);
});

test("MCP: the whole path", async () => {
  start();
  const p = Bun.spawn([process.execPath, CLI, "mcp"], {
    env: { ...process.env, FORGE_HOME: home },
    stdin: "pipe",
    stdout: "pipe",
  });
  const reader = p.stdout.getReader();
  let buffer = "";
  let id = 0;
  const call = async (name: string, args: object) => {
    p.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: { intent: "1", project: P, ...args } } })}\n`,
    );
    p.stdin.flush();
    while (!buffer.includes("\n")) buffer += new TextDecoder().decode((await reader.read()).value);
    const { result } = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
    buffer = buffer.slice(buffer.indexOf("\n") + 1);
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  try {
    await call("propose_profile", { profile: "feature", type: "feat", title: "All", reason: "x", large: true });
    expect(await call("record_decision", { what: "triage", verdict: "split" })).toMatchObject({ stage: "split" });
    await call("ask_questions", { questions: [{ text: "Who?", recommended: "Me" }] });
    expect(await call("answer_questions", { all_recommended: true })).toMatchObject({ state: "running" });
    await call("propose_split", { overview: "o", items: ITEMS });
    expect(await call("next_step", {})).toMatchObject({ action: "ask_the_user", read: { version: 1 } });
    expect(await call("record_decision", { what: "split", version: 1, items: ITEMS })).toMatchObject({
      deliveries: { total: 4 },
    });
    expect(await call("set_intent_relations", { intent: "5", release: true })).toMatchObject({
      released: true,
      parent: expect.any(String),
    });
    expect(await call("create_intent", { idea: "More", parent: "1", depends_on: ["2"] })).toMatchObject({
      intent: { order: 5 },
    });
    expect((await call("get_intent", {})).children).toHaveLength(5);
    expect(await call("set_intent_relations", { intent: "2", depends_on: ["5"] })).toMatchObject({
      error: expect.stringContaining("circle"),
    });
  } finally {
    p.kill();
  }
});
