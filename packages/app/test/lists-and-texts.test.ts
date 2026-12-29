/* The list of a divided intent, and what changed between two versions of a document. */
import { describe, expect, test } from "bun:test";
import { creationOrder, cycleIn, mergeItems, phasesOf, removeItem } from "../ui/model/graph.ts";
import { diffLines } from "../ui/model/prd-text.ts";

const PRD =
  "# Requirements\n\n## 1. Problem\n\nNobody knows where the money goes.\n\n- R1: it lists.\n- R2: it adds up.\n";
const V3 =
  "# Requirements\n\n## 1. Problem\n\nNobody knows where the money went.\n\n- R1: it lists.\n- R3: it warns.\n- R2: it adds up.\n";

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
