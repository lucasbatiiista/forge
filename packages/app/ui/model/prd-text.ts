/* The texts of the requirements (S18, S21) and of the Spec: what each must have, and what changed between two versions. Pure, so the page
   uses it too. Sections are known by their number and items by their id, so the titles can be in any language. */

import type { Criterion } from "./intents.ts";

export const PRD_SECTIONS = 7;
const REQUIREMENTS = 4;
const ASSUMPTIONS = 7;

export type DocProblem = {
  code:
    | "PRD_SECTION"
    | "PRD_MISSING_CRITERIA"
    | "PRD_DUPLICATE_ID"
    | "PRD_MISPLACED"
    | "SPEC_SECTION"
    | "SPEC_COVERAGE"
    | "SPEC_UNKNOWN_CRITERION"
    | "SHORT_SECTION"
    | "SHORT_CRITERIA";
  what:
    | "missing"
    | "empty"
    | "order"
    | "none"
    | "no-criterion"
    | "no-requirement"
    | "duplicate"
    | "misplaced"
    | "uncovered"
    | "unknown"
    | "no-criteria"
    | "elsewhere";
  line: number; // from 1; 0 for what is not there
  at: string; // the section's number, or the item's id
};

const HEADING = /^##\s+(\d+)[.)]?(?=\s|$)/;
/* only what defines an item: "see R3" in a sentence is a mention */
const ITEM = /^\s*[-*+]\s+\*\*([RCA])(\d+)\b/;

type Sections = Map<number, { line: number; filled: boolean }>;

/* Goes through a document whose sections are "## 1." to "## <total>.": says which one each line is in, leaving out what
   is inside a code block, and what is wrong with the sections. */
function readSections(
  text: string,
  total: number,
  problem: (what: "missing" | "empty" | "order", line: number, at: number) => void,
  onLine: (line: string, n: number, section: number, heading: boolean) => void,
): Sections {
  const sections: Sections = new Map();
  let section = 0;
  let last = 0;
  let fence: string | null = null;
  text.split("\n").forEach((line, i) => {
    const n = i + 1;
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence || mark) {
      if (!fence) fence = mark!;
      else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      if (sections.has(section)) sections.get(section)!.filled = true;
      return;
    }
    const h = HEADING.exec(line);
    if (h) {
      section = Number(h[1]);
      if (section < 1 || section > total || section <= last || sections.has(section)) problem("order", n, section);
      last = Math.max(last, section);
      if (!sections.has(section)) sections.set(section, { line: n, filled: false });
      onLine(line, n, section, true);
      return;
    }
    /* the mark of an empty list item says nothing */
    if (/[\p{L}\p{N}]/u.test(line.replaceAll("&nbsp;", "")) && !/^#{1,6}\s/.test(line) && sections.has(section))
      sections.get(section)!.filled = true;
    onLine(line, n, section, false);
  });
  for (let s = 1; s <= total; s++) {
    const found = sections.get(s);
    if (!found) problem("missing", 0, s);
    else if (!found.filled) problem("empty", found.line, s);
  }
  return sections;
}

const inOrder = (problems: DocProblem[]) => problems.sort((a, b) => (a.line || 1e9) - (b.line || 1e9));

/* every problem at once, in the order of the text */
export function checkPrd(text: string): DocProblem[] {
  const problems: DocProblem[] = [];
  const add = (code: DocProblem["code"], what: DocProblem["what"], line: number, at: string | number) =>
    problems.push({ code, what, line, at: String(at) });
  const seen = new Set<string>();
  let requirement: { id: string; line: number; criteria: number } | null = null;
  let requirements = 0;
  const closeRequirement = () => {
    if (requirement && !requirement.criteria)
      add("PRD_MISSING_CRITERIA", "no-criterion", requirement.line, requirement.id);
    requirement = null;
  };
  const sections = readSections(
    text,
    PRD_SECTIONS,
    (what, line, at) => add("PRD_SECTION", what, line, at),
    (line, n, section, heading) => {
      if (heading) return closeRequirement();
      const item = ITEM.exec(line);
      if (!item) return;
      const kind = item[1]!;
      const id = `${kind}${Number(item[2])}`;
      if (seen.has(id)) add("PRD_DUPLICATE_ID", "duplicate", n, id);
      seen.add(id);
      if (section !== (kind === "A" ? ASSUMPTIONS : REQUIREMENTS)) {
        add("PRD_MISPLACED", "misplaced", n, id);
        return;
      }
      if (kind === "R") {
        closeRequirement();
        requirement = { id, line: n, criteria: 0 };
        requirements++;
      } else if (kind === "C") {
        if (requirement) requirement.criteria++;
        else add("PRD_MISSING_CRITERIA", "no-requirement", n, id);
      }
    },
  );
  closeRequirement();
  const main = sections.get(REQUIREMENTS);
  if (main?.filled && !requirements) add("PRD_MISSING_CRITERIA", "none", main.line, REQUIREMENTS);
  return inOrder(problems);
}

/* the acceptance criteria of the requirements, or of a short document, as they are written */
export function criteriaOf(text: string, short = false): Criterion[] {
  const out = new Map<string, string>();
  const place = short ? SHORT_CRITERIA : REQUIREMENTS;
  readSections(
    text,
    short ? SHORT_SECTIONS : PRD_SECTIONS,
    () => {},
    (line, _n, section) => {
      const item = section === place ? /^\s*[-*+]\s+\*\*C(\d+)\b[^*]*\*\*\s*[·:–-]?\s*(.*)$/.exec(line) : null;
      if (item && !out.has(`C${Number(item[1])}`)) out.set(`C${Number(item[1])}`, item[2]!.replace(/[*`]/g, "").trim());
    },
  );
  return [...out].map(([id, text]) => ({ id, text }));
}

/* ---------- the Spec ---------- */

export const SPEC_SECTIONS = 8;
export const SPEC_TESTS = 6; // where each criterion is tested

/* `criteria`: the ids in the approved requirements; every one has to say where it is tested (C11) */
export function checkSpec(text: string, criteria: readonly string[]): DocProblem[] {
  const problems: DocProblem[] = [];
  const covered = new Set<string>();
  readSections(
    text,
    SPEC_SECTIONS,
    (what, line, at) => problems.push({ code: "SPEC_SECTION", what, line, at: String(at) }),
    (line, n, section) => {
      if (section !== SPEC_TESTS) return;
      /* "- **C1** · …", "- **C1, C2** · …", or the first cell of a table */
      const ids = /^\s*(?:[-*+]\s+|\|\s*)(?:\*\*)?(C\d+\b(?:\s*(?:,|e|and|y)?\s*C\d+\b)*)/.exec(line)?.[1];
      for (const [, digits] of ids?.matchAll(/C(\d+)/g) ?? []) {
        const id = `C${Number(digits)}`;
        if (criteria.includes(id)) covered.add(id);
        else problems.push({ code: "SPEC_UNKNOWN_CRITERION", what: "unknown", line: n, at: id });
      }
    },
  );
  for (const id of criteria)
    if (!covered.has(id)) problems.push({ code: "SPEC_COVERAGE", what: "uncovered", line: 0, at: id });
  return inOrder(problems);
}

/* ---------- the diagnosis and the mini-spec ---------- */

export const SHORT_SECTIONS = 6;
const SHORT_CRITERIA = 3;

export function checkShort(text: string): DocProblem[] {
  const problems: DocProblem[] = [];
  const seen = new Set<string>();
  const sections = readSections(
    text,
    SHORT_SECTIONS,
    (what, line, at) => problems.push({ code: "SHORT_SECTION", what, line, at: String(at) }),
    (line, n, section) => {
      const digits = /^\s*[-*+]\s+\*\*C(\d+)\b/.exec(line)?.[1];
      if (!digits) return;
      const id = `C${Number(digits)}`;
      const what = section !== SHORT_CRITERIA ? "elsewhere" : seen.has(id) ? "duplicate" : null;
      if (what) problems.push({ code: "SHORT_CRITERIA", what, line: n, at: id });
      else seen.add(id);
    },
  );
  const main = sections.get(SHORT_CRITERIA);
  if (main?.filled && !seen.size)
    problems.push({ code: "SHORT_CRITERIA", what: "no-criteria", line: main.line, at: String(SHORT_CRITERIA) });
  return inOrder(problems);
}

/* what a section says, on one line */
export function sectionText(text: string, wanted: number, max: number): string {
  const lines: string[] = [];
  readSections(
    text,
    SHORT_SECTIONS,
    () => {},
    (line, _n, section, heading) => {
      if (section === wanted && !heading) lines.push(line);
    },
  );
  const all = lines.join(" ").replace(/[*`]/g, "").replace(/\s+/g, " ").trim();
  return all.length > max ? `${all.slice(0, max - 1).trimEnd()}…` : all;
}

/* for an agent and the terminal; the page has its own words */
export function problemText({ code, what, at, line }: DocProblem): string {
  const total = code.startsWith("SPEC") ? SPEC_SECTIONS : code.startsWith("SHORT") ? SHORT_SECTIONS : PRD_SECTIONS;
  const say: Record<DocProblem["what"], string> = {
    missing: `section ${at} is missing: add a heading "## ${at}. …"`,
    empty: `section ${at} is empty: write it, or say why it has nothing`,
    order: `section ${at} is out of place: the headings go from "## 1." to "## ${total}.", in order, once each`,
    none: `section ${at} has no requirement: write each as "- **R1 · Name**", with its criteria under it as "- **C1** · …"`,
    "no-criterion": `${at} has no acceptance criterion: add at least one "- **C…** · …" under it, or take it out`,
    "no-requirement": `${at} has no requirement above it: move it under its "- **R… · …**"`,
    duplicate: `${at} is used twice: ids are never repeated, across the whole document`,
    misplaced: at.startsWith("A")
      ? `${at} is an assumption outside section ${ASSUMPTIONS}: move it there`
      : `${at} is outside section ${REQUIREMENTS}: move it there, or mention it without starting a list item with it`,
    uncovered: `${at} is not in section ${SPEC_TESTS}: say where it will be tested, as "- **${at}** · …"`,
    "no-criteria": `section ${at} has no acceptance criterion: write each as "- **C1** · …"`,
    elsewhere: `${at} is outside section ${SHORT_CRITERIA}: move it there, or mention it without starting a list item with it`,
    unknown: `${at} is not a criterion of the approved requirements: correct it or take it out`,
  };
  return `${line ? `line ${line}: ` : ""}${say[what]}`;
}

/* ---------- what changed ---------- */

/* parts: only on a line that took another's place, the pieces that changed in it */
export type DiffLine = { kind: "same" | "gone" | "new"; text: string; parts?: { text: string; changed: boolean }[] };

const CELLS_MAX = 4_000_000;

/* the longest common subsequence, as pairs of indexes */
function common<T>(a: T[], b: T[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const n = a.length - start - end;
  const m = b.length - start - end;
  const pairs: [number, number][] = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  /* too large to compare piece by piece: the middle shows as rewritten */
  if (n && m && n * m <= CELLS_MAX) {
    const w = m + 1;
    const size = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        size[i * w + j] =
          a[start + i] === b[start + j]
            ? size[(i + 1) * w + j + 1]! + 1
            : Math.max(size[(i + 1) * w + j]!, size[i * w + j + 1]!);
    for (let i = 0, j = 0; i < n && j < m; )
      if (a[start + i] === b[start + j]) pairs.push([start + i++, start + j++]);
      else if (size[(i + 1) * w + j]! >= size[i * w + j + 1]!) i++;
      else j++;
  }
  for (let k = end; k > 0; k--) pairs.push([a.length - k, b.length - k]);
  return pairs;
}

/* two lines that are the same sentence with something changed; null when they have little in common */
function words(from: string, to: string): [DiffLine["parts"], DiffLine["parts"]] | null {
  const a = from.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
  const b = to.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
  const pairs = common(a, b);
  const kept = pairs.reduce((sum, [i]) => sum + (a[i]!.trim() ? a[i]!.length : 0), 0);
  if (kept * 2 < Math.max(from.replace(/\s/g, "").length, to.replace(/\s/g, "").length)) return null;
  const mark = (all: string[], same: Set<number>) => {
    const parts: { text: string; changed: boolean }[] = [];
    all.forEach((text, i) => {
      const changed = !same.has(i);
      const before = parts.at(-1);
      if (before && before.changed === changed) before.text += text;
      else parts.push({ text, changed });
    });
    return parts;
  };
  return [mark(a, new Set(pairs.map(([i]) => i))), mark(b, new Set(pairs.map(([, j]) => j)))];
}

/* the page's editor lines up a table's columns: the same row with other spaces is the same row */
const sameRow = (line: string) =>
  line.startsWith("|") ? line.replace(/\s*\|\s*/g, "|").replace(/(:?)-{3,}(:?)(?=\|)/g, "$1---$2") : line;

export function diffLines(from: string, to: string): DiffLine[] {
  const a = from.trimEnd().split("\n");
  const b = to.trimEnd().split("\n");
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...common(a.map(sameRow), b.map(sameRow)), [a.length, b.length] as const]) {
    const gone = a.slice(i, x).map((text): DiffLine => ({ kind: "gone", text }));
    const added = b.slice(j, y).map((text): DiffLine => ({ kind: "new", text }));
    for (let k = 0; k < Math.min(gone.length, added.length); k++) {
      const pair = words(gone[k]!.text, added[k]!.text);
      if (pair) [gone[k]!.parts, added[k]!.parts] = pair;
    }
    out.push(...gone, ...added);
    if (x < a.length) out.push({ kind: "same", text: a[x]! });
    i = x + 1;
    j = y + 1;
  }
  return out;
}
