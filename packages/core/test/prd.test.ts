/* The requirements: what a text must have, versions, the dev's decision, and changes by hand (R11, R12: C30-C37, S9). */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIntent, getIntent, intentHistory, startStage } from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { DocError, decideDoc, readDoc, submitDoc } from "../src/flow/prd.ts";
import { checkPrd, diffLines } from "../src/flow/prd-text.ts";
import { answerQuestions, askQuestions, closeInterview, readInterview, recordFacts } from "../src/flow/rounds.ts";
import { setRelations } from "../src/flow/split.ts";
import { standing } from "../src/flow/types.ts";
import { writeSettings } from "../src/projects/settings.ts";
import { startUi } from "../src/ui-server/server.ts";
import { PRD } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-prd-"));
const home = join(root, "home");
const folder = join(root, "work");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const P = "finannze";
const agent = { via: "claude-code" };
const ui = { via: "ui" };
const V2 = PRD.replace("It shows.", "It shows the total.");
const V3 = V2.replace("Printing.", "Printing and exporting.");
const dir = (ref: string) => join(home, "projects", P, "work", ref);
const prdOf = (ref: string) => getIntent(home, P, ref).stages.find((s) => s.id === "prd")!;
const doc = (ref: string) => getIntent(home, P, ref).requirements;
const submit = (ref: string, text: string, base: number, by = agent) =>
  submitDoc(home, P, ref, "prd", { text, base }, by);
const approve = (ref: string, version: number, by = ui) => decideDoc(home, P, ref, "prd", { version }, by);
const ask = (ref: string, version: number, comment = "Show the total", by = ui) =>
  decideDoc(home, P, ref, "prd", { verdict: "changes", version, comment }, by);
/* at the requirements, and an agent already on it */
function writing(): string {
  const ref = createIntent(home, P, { idea: "See the month", profile: "feature", type: "feat" }, ui).intent.ref;
  startStage(home, P, ref, agent);
  closeInterview(home, P, ref, agent);
  startStage(home, P, ref, agent);
  return ref;
}
const kinds = (text: string) => checkPrd(text).map((p) => `${p.code} ${p.what} ${p.at}`);

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "home"), home, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeSettings(home, P, { folder });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("what the text must have", () => {
  test("the titles can be in any language, and a mention is not an item", () => {
    expect(checkPrd(PRD)).toEqual([]);
    expect(checkPrd(PRD.replace("## 2. Users", "## 2. Pessoas e perspectiva"))).toEqual([]);
    expect(checkPrd(PRD.replace("Printing.", "```\n## 9. Not a heading\n- **R1 · x**\n```"))).toEqual([]);
    expect(checkPrd(PRD.replace("- **R1", "### Reading\n\n- **R1"))).toEqual([]);
  });
  test("the sections: missing, empty, out of order, twice", () => {
    expect(kinds(PRD.replace("## 5. Out of scope\n\nPrinting.\n", ""))).toEqual(["PRD_SECTION missing 5"]);
    expect(kinds(PRD.replace("Printing.", ""))).toEqual(["PRD_SECTION empty 5"]);
    expect(kinds(PRD.replace("Printing.", "-"))).toEqual(["PRD_SECTION empty 5"]);
    expect(kinds(PRD.replace("## 6. C", "## 3. C"))).toEqual(["PRD_SECTION order 3", "PRD_SECTION missing 6"]);
    expect(kinds(`${PRD}\n## 8. More\n\nx\n`)).toEqual(["PRD_SECTION order 8"]);
  });
  test("each requirement has a criterion, and each criterion a requirement", () => {
    expect(kinds(PRD.replace("## 5.", "- **R2 · Alone**\n\n## 5."))).toEqual(["PRD_MISSING_CRITERIA no-criterion R2"]);
    expect(kinds(PRD.replace("- **R1", "- **C3** · Before\n- **R1"))).toEqual([
      "PRD_MISSING_CRITERIA no-requirement C3",
    ]);
    expect(kinds(PRD.replaceAll(/^ *- \*\*[RC].*$/gm, "Some text."))).toEqual(["PRD_MISSING_CRITERIA none 4"]);
  });
  test("ids once, and each in its section", () => {
    expect(kinds(PRD.replace("**C2**", "**C1**"))).toEqual(["PRD_DUPLICATE_ID duplicate C1"]);
    expect(kinds(PRD.replace("None.", "- **A2** · Hidden"))).toEqual(["PRD_MISPLACED misplaced A2"]);
    expect(kinds(PRD.replace("Printing.", "- **R2 · Print**"))).toEqual(["PRD_MISPLACED misplaced R2"]);
  });
  test("a refusal says everything at once, with the line, and keeps nothing", () => {
    const ref = writing();
    const bad = PRD.replace("**C2**", "**C1**").replace("Printing.", "");
    let error: unknown;
    try {
      submit(ref, bad, 0);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DocError);
    expect((error as Error).message).toContain("line 19: C1 is used twice");
    expect((error as Error).message).toContain("section 5 is empty");
    expect(doc(ref)).toBeNull();
    expect(prdOf(ref).state).toBe("running");
  });
});

describe("what changed", () => {
  test("a table with its columns lined up again is the same table", () => {
    const d = diffLines("| A | B |\n| --- | --- |\n| one | two |", "| A   | B     |\n| --- | ----- |\n| one | three |");
    expect(d.map((x) => x.kind)).toEqual(["same", "same", "gone", "new"]);
  });

  test("by line, with the words that changed inside one", () => {
    const d = diffLines("a\nIt shows the month.\nb\nc", "a\nIt shows the year.\nb\nd\nc");
    expect(d.map((x) => x.kind)).toEqual(["same", "gone", "new", "same", "new", "same"]);
    expect(d[1]!.parts!.filter((p) => p.changed).map((p) => p.text)).toEqual(["month"]);
    expect(d[2]!.parts!.map((p) => p.text).join("")).toBe("It shows the year.");
  });
  test("two sentences with nothing in common have no parts, and equal texts no change", () => {
    expect(diffLines("Printing on paper.", "Users see totals")[0]!.parts).toBeUndefined();
    expect(diffLines(PRD, PRD).every((x) => x.kind === "same")).toBe(true);
    const back = diffLines(PRD, V3);
    expect(
      back
        .filter((x) => x.kind !== "new")
        .map((x) => x.text)
        .join("\n"),
    ).toBe(PRD.trimEnd());
    expect(
      back
        .filter((x) => x.kind !== "gone")
        .map((x) => x.text)
        .join("\n"),
    ).toBe(V3.trimEnd());
  });
});

describe("versions and decisions", () => {
  test("written, changed at the user's request and approved", () => {
    const ref = writing();
    expect(submit(ref, PRD, 0)).toMatchObject({ needsYou: true, stage: { id: "prd", waitingFor: "prd" } });
    expect(nextStep(home, P, ref, agent)).toMatchObject({ action: "ask_the_user", read: { version: 1 } });
    expect(() => ask(ref, 1, " ")).toThrow("comment is required");
    const back = ask(ref, 1);
    expect(back).toMatchObject({ needsYou: false, stage: { state: "changes" } });
    expect(standing(back)).toBe("ready");
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      action: "work",
      intent: { stage: { state: "running" } },
      read: { asked_for: { version: 1, comment: "Show the total" }, current: { version: 1, text: PRD } },
      deliver: { tool: "submit_prd", fields: { base: "1" } },
    });
    submitDoc(home, P, ref, "prd", { text: V2, base: 1, note: "The total" }, agent);
    expect(doc(ref)).toMatchObject({ version: 2, request: null, approved: null });
    expect(readDoc(home, P, ref, "prd", { version: 1 }).text).toBe(PRD);
    expect(readDoc(home, P, ref, "prd", { compare: 1 }).changes!.filter((c) => c.kind !== "same")).toHaveLength(2);
    expect(() => approve(ref, 1)).toThrow("version 2");
    expect(() => decideDoc(home, P, ref, "prd", {}, ui)).toThrow("version 2");
    expect(approve(ref, 2, agent)).toMatchObject({ stage: { id: "spec", waitingFor: "level" }, needsYou: true });
    expect(doc(ref)!.approved).toMatchObject({ version: 2, via: "claude-code" });
    expect(doc(ref)!.approved!.machine).toBeTruthy();
    expect(nextStep(home, P, ref, agent).action).toBe("ask_the_user");
    expect(
      intentHistory(home, P, ref)
        .map((e) => `${e.kind} ${e.to ?? ""}`)
        .filter((k) => /submitted|approved|changes/.test(k))
        .reverse(),
    ).toEqual(["intent.submitted 1", "intent.changes 1", "intent.submitted 2", "intent.approved 2"]);
  });
  test("only when it is time, from the latest version, and with something different", () => {
    const early = createIntent(home, P, { idea: "x", profile: "feature", type: "feat" }, ui).intent.ref;
    expect(() => submit(early, PRD, 0)).toThrow("not at its requirements");
    const ref = writing();
    expect(() => approve(ref, 1)).toThrow("no requirements waiting");
    expect(() => submit(ref, PRD, 1)).toThrow("base 0");
    submit(ref, PRD.replaceAll("\n", "\r\n"), 0);
    expect(readDoc(home, P, ref, "prd").text).toBe(PRD);
    expect(() => submit(ref, V2, 0)).toThrow("version 1");
    expect(() => submit(ref, PRD, 1)).toThrow("same text");
    expect(() => readDoc(home, P, ref, "prd", { version: 2 })).toThrow("no version 2");
  });
  test("a new version drops the approval, and so do changes asked for after it", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    approve(ref, 1);
    expect(() => approve(ref, 1)).toThrow("already approved");
    expect(submit(ref, V2, 1, ui)).toMatchObject({ stage: { id: "prd", state: "waiting" } });
    expect(doc(ref)).toMatchObject({ version: 2, approved: null });
    approve(ref, 2);
    expect(ask(ref, 2)).toMatchObject({ stage: { id: "prd", state: "changes" } });
    expect(doc(ref)).toMatchObject({ approved: null, request: { comment: "Show the total" } });
  });
  test("a question that comes up reopens the interview, and what was asked for is not lost", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    ask(ref, 1);
    startStage(home, P, ref, agent);
    recordFacts(home, P, ref, [{ text: "In euros", source: "origin" }], agent);
    expect(askQuestions(home, P, ref, [{ text: "Which total?", recommended: "Net" }], agent)).toMatchObject({
      stage: { id: "interview", waitingFor: "answers" },
    });
    expect(() => submit(ref, V2, 1)).toThrow("not at its requirements");
    answerQuestions(home, P, ref, { all_recommended: true }, ui);
    expect(readInterview(home, P, ref).rounds).toHaveLength(1);
    expect(nextStep(home, P, ref, agent).intent.stage.id).toBe("interview");
    closeInterview(home, P, ref, agent);
    expect(nextStep(home, P, ref, agent)).toMatchObject({
      intent: { stage: { id: "prd", state: "running" } },
      read: { asked_for: { comment: "Show the total" }, answers: [{ answer: "Net" }], current: { version: 1 } },
    });
    expect(submit(ref, V2, 1).stage.waitingFor).toBe("prd");
  });
  test("held by what it depends on only once approved", () => {
    const other = createIntent(home, P, { idea: "Import them" }, ui).intent.ref;
    const ref = writing();
    setRelations(home, P, ref, { depends_on: [other] }, ui);
    submit(ref, PRD, 0);
    expect(getIntent(home, P, ref).held).toBe(false);
    expect(approve(ref, 1).held).toBe(true);
    expect(nextStep(home, P, ref, agent).instructions).toContain("Import them");
  });
});

describe("changed by hand", () => {
  const edit = (ref: string, text: string) => writeFileSync(join(dir(ref), "prd.md"), text);
  test("the approval is of the text approved, which stays readable", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    approve(ref, 1);
    edit(ref, V2);
    expect(getIntent(home, P, ref)).toMatchObject({
      needsYou: true,
      stage: { id: "prd", state: "waiting" },
      requirements: { version: 2, outside: true, approved: null },
    });
    expect(readDoc(home, P, ref, "prd", { compare: 1 })).toMatchObject({ version: 2, text: V2, problems: [] });
    expect(readDoc(home, P, ref, "prd", { version: 1 }).text).toBe(PRD);
    expect(() => approve(ref, 1)).toThrow("version 2");
    /* changed again after it was read, under the same number */
    const { hash } = readDoc(home, P, ref, "prd");
    edit(ref, V3);
    expect(() => decideDoc(home, P, ref, "prd", { version: 2, hash }, ui)).toThrow("changed after you read it");
    edit(ref, V2);
    decideDoc(home, P, ref, "prd", { version: 2, hash }, ui);
    expect(doc(ref)).toMatchObject({ version: 2, outside: false, versions: [{}, { via: "outside" }] });
    expect(readFileSync(join(dir(ref), "versions", "prd-2.md"), "utf8")).toBe(V2);
  });
  test("one that lost its shape is not approved, but changes can be asked for on it", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    edit(ref, "nothing left");
    expect(readDoc(home, P, ref, "prd").problems.length).toBeGreaterThan(1);
    expect(() => approve(ref, 2)).toThrow("PRD_SECTION");
    expect(existsSync(join(dir(ref), "versions", "prd-2.md"))).toBe(false);
    ask(ref, 2, "Bring it back");
    expect(nextStep(home, P, ref, agent).read).toMatchObject({
      asked_for: { comment: "Bring it back" },
      current: { version: 2, text: "nothing left" },
    });
    expect(submit(ref, V2, 2).requirements!.version).toBe(3);
  });
  test("a new version keeps what was changed by hand as one of its own; a file gone changes nothing", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    edit(ref, V2);
    expect(() => submit(ref, V3, 1)).toThrow("version 2");
    submit(ref, V3, 2);
    expect(readDoc(home, P, ref, "prd", { version: 2 }).text).toBe(V2);
    approve(ref, 3);
    rmSync(join(dir(ref), "prd.md"));
    expect(doc(ref)).toMatchObject({ version: 3, outside: false, approved: { version: 3 } });
    expect(readDoc(home, P, ref, "prd").text).toBe(V3);
  });
});

test("the same through the terminal and the page's API", async () => {
  const ref = writing();
  const file = join(root, "prd.md");
  const comment = join(root, "comment.md");
  writeFileSync(file, PRD);
  writeFileSync(comment, "Show the total\n");
  const forge = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", CLI, ...args, "--project", P, "--json"], {
      env: { ...process.env, FORGE_HOME: home },
    });
    return { exit: p.exitCode, ...JSON.parse(p.stdout.toString()) };
  };
  expect(forge("prd", "submit", ref, "--file", file)).toMatchObject({ exit: 2, error: { code: "MISSING_VALUE" } });
  writeFileSync(comment, "## 1. Why");
  expect(forge("prd", "submit", ref, "--file", comment, "--base", "0")).toMatchObject({
    exit: 1,
    error: { code: "PRD_SECTION" },
  });
  writeFileSync(comment, "Show the total\n");
  expect(forge("prd", "submit", ref, "--file", file, "--base", "0").data.intent.stage.waitingFor).toBe("prd");
  expect(forge("prd", "show", ref).data).toMatchObject({ version: 1, text: PRD });
  expect(
    forge("changes", ref, "prd", "--version", "1", "--file", comment).data.intent.requirements.request,
  ).toMatchObject({ comment: "Show the total", via: "cli" });
  startStage(home, P, ref, agent);
  submit(ref, V2, 1);
  const server = startUi(home, 0);
  const url = `http://127.0.0.1:${server.port}/api/projects/${P}/intents/${ref}`;
  const send = async (path: string, method: string, body: unknown, headers = {}) => {
    const r = await fetch(`${url}${path}`, { method, body: JSON.stringify(body), headers });
    return { status: r.status, ...((await r.json()) as { data?: any; error?: any }) };
  };
  try {
    const got = (await (await fetch(`${url}/prd?compare=1`)).json()) as {
      data: { version: number; changes: unknown[] };
    };
    expect(got.data.version).toBe(2);
    expect(got.data.changes.length).toBeGreaterThan(2);
    expect((await send("/prd", "PUT", { text: V3, base: 1 })).status).toBe(409);
    expect((await send("/prd", "PUT", { text: V3, base: 2 }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await send("/prd", "PUT", { text: V3, base: 2 })).data.requirements).toMatchObject({ version: 3 });
    expect((await send("/decisions", "POST", { what: "prd", version: 2 })).status).toBe(409);
    expect((await send("/decisions", "POST", { what: "prd", version: 3 })).data.stage.id).toBe("spec");
  } finally {
    server.stop(true);
  }
  expect(forge("approve", ref, "prd", "--version", "3")).toMatchObject({ exit: 1, error: { code: "INVALID" } });
});
