/* The text of the requirements (S18, S21): what it must have, and what changed between two versions. Pure, so the page
   uses it too. Sections are known by their number and items by their id, so the titles can be in any language. */

export const PRD_SECTIONS = 7;
const REQUIREMENTS = 4;
const ASSUMPTIONS = 7;

export type PrdProblem = {
  code: "PRD_SECTION" | "PRD_MISSING_CRITERIA" | "PRD_DUPLICATE_ID" | "PRD_MISPLACED";
  what: "missing" | "empty" | "order" | "none" | "no-criterion" | "no-requirement" | "duplicate" | "misplaced";
  line: number; // from 1; 0 for what is not there
  at: string; // the section's number, or the item's id
};

const HEADING = /^##\s+(\d+)[.)]?(?=\s|$)/;
/* only what defines an item: "see R3" in a sentence is a mention */
const ITEM = /^\s*[-*+]\s+\*\*([RCA])(\d+)\b/;

/* every problem at once, in the order of the text */
export function checkPrd(text: string): PrdProblem[] {
  const problems: PrdProblem[] = [];
  const add = (code: PrdProblem["code"], what: PrdProblem["what"], line: number, at: string | number) =>
    problems.push({ code, what, line, at: String(at) });
  const sections = new Map<number, { line: number; filled: boolean }>();
  const seen = new Set<string>();
  let section = 0;
  let last = 0;
  let requirement: { id: string; line: number; criteria: number } | null = null;
  let requirements = 0;
  const closeRequirement = () => {
    if (requirement && !requirement.criteria)
      add("PRD_MISSING_CRITERIA", "no-criterion", requirement.line, requirement.id);
    requirement = null;
  };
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
      closeRequirement();
      section = Number(h[1]);
      if (section < 1 || section > PRD_SECTIONS || section <= last || sections.has(section))
        add("PRD_SECTION", "order", n, section);
      last = Math.max(last, section);
      if (!sections.has(section)) sections.set(section, { line: n, filled: false });
      return;
    }
    /* the mark of an empty list item says nothing */
    if (/[\p{L}\p{N}]/u.test(line.replaceAll("&nbsp;", "")) && !/^#{1,6}\s/.test(line) && sections.has(section))
      sections.get(section)!.filled = true;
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
  });
  closeRequirement();
  for (let s = 1; s <= PRD_SECTIONS; s++) {
    const found = sections.get(s);
    if (!found) add("PRD_SECTION", "missing", 0, s);
    else if (!found.filled) add("PRD_SECTION", "empty", found.line, s);
    else if (s === REQUIREMENTS && !requirements) add("PRD_MISSING_CRITERIA", "none", found.line, s);
  }
  return problems.sort((a, b) => (a.line || 1e9) - (b.line || 1e9));
}

/* for an agent and the terminal; the page has its own words */
export function problemText({ what, at, line }: PrdProblem): string {
  const say: Record<PrdProblem["what"], string> = {
    missing: `section ${at} is missing: add a heading "## ${at}. …"`,
    empty: `section ${at} is empty: write it, or say why it has nothing`,
    order: `section ${at} is out of place: the headings go from "## 1." to "## ${PRD_SECTIONS}.", in order, once each`,
    none: `section ${at} has no requirement: write each as "- **R1 · Name**", with its criteria under it as "- **C1** · …"`,
    "no-criterion": `${at} has no acceptance criterion: add at least one "- **C…** · …" under it, or take it out`,
    "no-requirement": `${at} has no requirement above it: move it under its "- **R… · …**"`,
    duplicate: `${at} is used twice: ids are never repeated, across the whole document`,
    misplaced: at.startsWith("A")
      ? `${at} is an assumption outside section ${ASSUMPTIONS}: move it there`
      : `${at} is outside section ${REQUIREMENTS}: move it there, or mention it without starting a list item with it`,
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

export function diffLines(from: string, to: string): DiffLine[] {
  const a = from.trimEnd().split("\n");
  const b = to.trimEnd().split("\n");
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...common(a, b), [a.length, b.length] as const]) {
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
