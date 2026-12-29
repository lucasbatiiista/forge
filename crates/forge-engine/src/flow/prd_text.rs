//! The texts of the requirements and of the Spec: what each must have, and what changed between two versions. Sections are
//! known by their number and items by their id, so the titles can be in any language.

use std::collections::{BTreeMap, HashSet};

use serde::Serialize;

use super::types::Criterion;
use crate::{
    re,
    text::{cut, is_space, len, one_line, trim, trim_end},
};

pub const PRD_SECTIONS: u64 = 7;
pub const SPEC_SECTIONS: u64 = 8;
pub const SHORT_SECTIONS: u64 = 6;
const REQUIREMENTS: u64 = 4;
const ASSUMPTIONS: u64 = 7;
/// Where each criterion is tested.
const SPEC_TESTS: u64 = 6;
const SHORT_CRITERIA: u64 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Flaw {
    Missing,
    Empty,
    Order,
    None,
    NoCriterion,
    NoRequirement,
    Duplicate,
    Misplaced,
    Uncovered,
    Unknown,
    NoCriteria,
    Elsewhere,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DocProblem {
    pub code: &'static str,
    pub what: Flaw,
    /// From 1; 0 for what is not there.
    pub line: usize,
    /// The section's number, or the item's id.
    pub at: String,
}
fn problem(code: &'static str, what: Flaw, line: usize, at: impl ToString) -> DocProblem {
    DocProblem {
        code,
        what,
        line,
        at: at.to_string(),
    }
}

struct Line<'a> {
    text: &'a str,
    /// From 1.
    n: usize,
    section: u64,
    heading: bool,
}
struct Section {
    line: usize,
    filled: bool,
}
/// A document whose sections are "## 1." to "## <total>.": which one each line is in, leaving out what is inside a code
/// block, and what is wrong with the sections.
struct Doc<'a> {
    lines: Vec<Line<'a>>,
    sections: BTreeMap<u64, Section>,
    problems: Vec<DocProblem>,
}

/// More digits than any document has count as one large number.
fn number(digits: &str) -> u64 {
    digits.parse().unwrap_or(u64::MAX)
}

fn read<'a>(text: &'a str, total: u64, code: &'static str) -> Doc<'a> {
    let mut doc = Doc {
        lines: Vec::new(),
        sections: BTreeMap::new(),
        problems: Vec::new(),
    };
    let (mut section, mut last) = (0, 0);
    let mut fence: Option<&str> = None;
    for (n, line) in text.split('\n').enumerate().map(|(i, l)| (i + 1, l)) {
        let mark = re!(r"^\s*(`{3,}|~{3,})")
            .captures(line)
            .map(|m| m.get(1).map_or("", |m| m.as_str()));
        if fence.is_some() || mark.is_some() {
            fence = match (fence, mark) {
                (Some(f), Some(m)) if m[..1] == f[..1] && m.len() >= f.len() => None,
                (Some(f), _) => Some(f),
                (None, m) => m,
            };
            if let Some(s) = doc.sections.get_mut(&section) {
                s.filled = true;
            }
            continue;
        }
        let heading = re!(r"^##\s+([0-9]+)[.)]?(?:\s|$)").captures(line);
        if let Some(h) = &heading {
            section = number(&h[1]);
            if section < 1 || section > total || section <= last {
                doc.problems.push(problem(code, Flaw::Order, n, section));
            }
            last = last.max(section);
            doc.sections
                .entry(section)
                .or_insert(Section { line: n, filled: false });
        } else if let Some(s) = doc.sections.get_mut(&section) {
            // the mark of an empty list item says nothing
            s.filled |= re!(r"[\p{L}\p{N}]").is_match(&line.replace("&nbsp;", "")) && !re!(r"^#{1,6}\s").is_match(line);
        }
        doc.lines.push(Line {
            text: line,
            n,
            section,
            heading: heading.is_some(),
        });
    }
    for s in 1..=total {
        match doc.sections.get(&s) {
            None => doc.problems.push(problem(code, Flaw::Missing, 0, s)),
            Some(x) if !x.filled => doc.problems.push(problem(code, Flaw::Empty, x.line, s)),
            Some(_) => {}
        }
    }
    doc
}

fn in_order(mut problems: Vec<DocProblem>) -> Vec<DocProblem> {
    problems.sort_by_key(|p| if p.line == 0 { usize::MAX } else { p.line });
    problems
}

/// Every problem at once, in the order of the text.
pub fn check_prd(text: &str) -> Vec<DocProblem> {
    let Doc {
        lines,
        sections,
        mut problems,
    } = read(text, PRD_SECTIONS, "PRD_SECTION");
    let mut seen = HashSet::new();
    let mut requirements = 0;
    // the one above: its id, its line and how many criteria it has
    let mut above: Option<(String, usize, usize)> = None;
    let close = |above: &mut Option<(String, usize, usize)>, problems: &mut Vec<DocProblem>| {
        if let Some((id, line, 0)) = above.take() {
            problems.push(problem("PRD_MISSING_CRITERIA", Flaw::NoCriterion, line, id));
        }
    };
    for Line {
        text,
        n,
        section,
        heading,
    } in lines
    {
        if heading {
            close(&mut above, &mut problems);
            continue;
        }
        // only what defines an item: "see R3" in a sentence is a mention
        let Some(item) = re!(r"^\s*[-*+]\s+\*\*([RCA])([0-9]+)(?-u:\b)").captures(text) else {
            continue;
        };
        let kind = &item[1];
        let id = format!("{kind}{}", number(&item[2]));
        if !seen.insert(id.clone()) {
            problems.push(problem("PRD_DUPLICATE_ID", Flaw::Duplicate, n, &id));
        }
        if section != (if kind == "A" { ASSUMPTIONS } else { REQUIREMENTS }) {
            problems.push(problem("PRD_MISPLACED", Flaw::Misplaced, n, id));
        } else if kind == "R" {
            close(&mut above, &mut problems);
            above = Some((id, n, 0));
            requirements += 1;
        } else if kind == "C" {
            match &mut above {
                Some((_, _, criteria)) => *criteria += 1,
                None => problems.push(problem("PRD_MISSING_CRITERIA", Flaw::NoRequirement, n, id)),
            }
        }
    }
    close(&mut above, &mut problems);
    if let Some(main) = sections.get(&REQUIREMENTS).filter(|s| s.filled && requirements == 0) {
        problems.push(problem("PRD_MISSING_CRITERIA", Flaw::None, main.line, REQUIREMENTS));
    }
    in_order(problems)
}

/// The acceptance criteria of the requirements, or of a short document, as they are written.
pub fn criteria_of(text: &str, short: bool) -> Vec<Criterion> {
    let (total, place) = if short {
        (SHORT_SECTIONS, SHORT_CRITERIA)
    } else {
        (PRD_SECTIONS, REQUIREMENTS)
    };
    let mut out: Vec<Criterion> = Vec::new();
    for l in read(text, total, "").lines.iter().filter(|l| l.section == place) {
        let item = re!(r"^\s*[-*+]\s+\*\*C([0-9]+)(?-u:\b)[^*]*\*\*\s*[·:–-]?\s*(.*)$");
        let Some(item) = item.captures(l.text) else { continue };
        let id = format!("C{}", number(&item[1]));
        if !out.iter().any(|c| c.id == id) {
            let text = trim(&item[2].replace(['*', '`'], "")).to_string();
            out.push(Criterion { id, text });
        }
    }
    out
}

/// `criteria`: the ids in the approved requirements; every one has to say where it is tested.
pub fn check_spec(text: &str, criteria: &[String]) -> Vec<DocProblem> {
    let Doc {
        lines, mut problems, ..
    } = read(text, SPEC_SECTIONS, "SPEC_SECTION");
    let mut covered = HashSet::new();
    for l in lines.iter().filter(|l| l.section == SPEC_TESTS) {
        // "- **C1** · …", "- **C1, C2** · …", or the first cell of a table
        let ids = re!(r"^\s*(?:[-*+]\s+|\|\s*)(?:\*\*)?(C[0-9]+(?-u:\b)(?:\s*(?:,|e|and|y)?\s*C[0-9]+(?-u:\b))*)")
            .captures(l.text);
        let Some(ids) = ids else { continue };
        for m in re!("C([0-9]+)").captures_iter(&ids[1]) {
            let id = format!("C{}", number(&m[1]));
            if criteria.contains(&id) {
                covered.insert(id);
            } else {
                problems.push(problem("SPEC_UNKNOWN_CRITERION", Flaw::Unknown, l.n, id));
            }
        }
    }
    let left = criteria.iter().filter(|id| !covered.contains(*id));
    problems.extend(left.map(|id| problem("SPEC_COVERAGE", Flaw::Uncovered, 0, id)));
    in_order(problems)
}

/// The diagnosis and the mini-spec.
pub fn check_short(text: &str) -> Vec<DocProblem> {
    let Doc {
        lines,
        sections,
        mut problems,
    } = read(text, SHORT_SECTIONS, "SHORT_SECTION");
    let mut seen = HashSet::new();
    for l in &lines {
        let Some(item) = re!(r"^\s*[-*+]\s+\*\*C([0-9]+)(?-u:\b)").captures(l.text) else {
            continue;
        };
        let id = format!("C{}", number(&item[1]));
        if l.section != SHORT_CRITERIA {
            problems.push(problem("SHORT_CRITERIA", Flaw::Elsewhere, l.n, id));
        } else if !seen.insert(id.clone()) {
            problems.push(problem("SHORT_CRITERIA", Flaw::Duplicate, l.n, id));
        }
    }
    if let Some(main) = sections.get(&SHORT_CRITERIA).filter(|s| s.filled && seen.is_empty()) {
        problems.push(problem("SHORT_CRITERIA", Flaw::NoCriteria, main.line, SHORT_CRITERIA));
    }
    in_order(problems)
}

/// What a section of a short document says, on one line.
pub fn section_text(text: &str, wanted: u64, max: usize) -> String {
    let doc = read(text, SHORT_SECTIONS, "");
    let lines = doc.lines.iter().filter(|l| l.section == wanted && !l.heading);
    let all = lines.map(|l| l.text).collect::<Vec<_>>().join(" ");
    let all = one_line(&all.replace(['*', '`'], ""));
    if len(&all) > max {
        format!("{}…", trim_end(cut(&all, max - 1)))
    } else {
        all
    }
}

/// For an agent and the terminal; the app has its own words.
pub fn problem_text(p: &DocProblem) -> String {
    let at = &p.at;
    let total = match &p.code[..2] {
        "SP" => SPEC_SECTIONS,
        "SH" => SHORT_SECTIONS,
        _ => PRD_SECTIONS,
    };
    let say = match p.what {
        Flaw::Missing => format!("section {at} is missing: add a heading \"## {at}. …\""),
        Flaw::Empty => format!("section {at} is empty: write it, or say why it has nothing"),
        Flaw::Order => format!(
            "section {at} is out of place: the headings go from \"## 1.\" to \"## {total}.\", in order, once each"
        ),
        Flaw::None => format!(
            "section {at} has no requirement: write each as \"- **R1 · Name**\", with its criteria under it as \"- **C1** · …\""
        ),
        Flaw::NoCriterion => {
            format!("{at} has no acceptance criterion: add at least one \"- **C…** · …\" under it, or take it out")
        }
        Flaw::NoRequirement => format!("{at} has no requirement above it: move it under its \"- **R… · …**\""),
        Flaw::Duplicate => format!("{at} is used twice: ids are never repeated, across the whole document"),
        Flaw::Misplaced if at.starts_with('A') => {
            format!("{at} is an assumption outside section {ASSUMPTIONS}: move it there")
        }
        Flaw::Misplaced => format!(
            "{at} is outside section {REQUIREMENTS}: move it there, or mention it without starting a list item with it"
        ),
        Flaw::Uncovered => {
            format!("{at} is not in section {SPEC_TESTS}: say where it will be tested, as \"- **{at}** · …\"")
        }
        Flaw::NoCriteria => format!("section {at} has no acceptance criterion: write each as \"- **C1** · …\""),
        Flaw::Elsewhere => format!(
            "{at} is outside section {SHORT_CRITERIA}: move it there, or mention it without starting a list item with it"
        ),
        Flaw::Unknown => format!("{at} is not a criterion of the approved requirements: correct it or take it out"),
    };
    if p.line == 0 {
        say
    } else {
        format!("line {}: {say}", p.line)
    }
}

// ---------- what changed ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffKind {
    Same,
    Gone,
    New,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiffPart {
    pub text: String,
    pub changed: bool,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiffLine {
    pub kind: DiffKind,
    pub text: String,
    /// Only on a line that took another's place: the pieces that changed in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parts: Option<Vec<DiffPart>>,
}

const CELLS_MAX: usize = 4_000_000;

/// The longest common subsequence, as pairs of indexes.
fn common<T: PartialEq>(a: &[T], b: &[T]) -> Vec<(usize, usize)> {
    let start = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let end = a[start..].iter().rev().zip(b[start..].iter().rev());
    let end = end.take_while(|(x, y)| x == y).count();
    let (n, m) = (a.len() - start - end, b.len() - start - end);
    let mut pairs: Vec<(usize, usize)> = (0..start).map(|i| (i, i)).collect();
    // too large to compare piece by piece: the middle shows as rewritten
    if n > 0 && m > 0 && n * m <= CELLS_MAX {
        let w = m + 1;
        let mut size = vec![0u32; (n + 1) * w];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                size[i * w + j] = if a[start + i] == b[start + j] {
                    size[(i + 1) * w + j + 1] + 1
                } else {
                    size[(i + 1) * w + j].max(size[i * w + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < n && j < m {
            if a[start + i] == b[start + j] {
                pairs.push((start + i, start + j));
                i += 1;
                j += 1;
            } else if size[(i + 1) * w + j] >= size[i * w + j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    pairs.extend((1..=end).rev().map(|k| (a.len() - k, b.len() - k)));
    pairs
}

/// Two lines that are the same sentence with something changed; none when they have little in common.
fn words(from: &str, to: &str) -> Option<(Vec<DiffPart>, Vec<DiffPart>)> {
    let split = |s| {
        let word = re!(r"[\s\u{feff}&&[^\u{85}]]+|[\p{L}\p{N}_]+|[^\s\u{feff}\p{L}\p{N}_]|\u{85}");
        word.find_iter(s).map(|m| m.as_str()).collect::<Vec<_>>()
    };
    let full = |s: &str| s.chars().filter(|c| !is_space(*c)).map(char::len_utf16).sum::<usize>();
    let (a, b) = (split(from), split(to));
    let pairs = common(&a, &b);
    if pairs.iter().map(|(i, _)| full(a[*i])).sum::<usize>() * 2 < full(from).max(full(to)) {
        return None;
    }
    let mark = |all: &[&str], same: HashSet<usize>| {
        let mut parts: Vec<DiffPart> = Vec::new();
        for (i, text) in all.iter().enumerate() {
            let changed = !same.contains(&i);
            match parts.last_mut().filter(|p| p.changed == changed) {
                Some(p) => p.text.push_str(text),
                None => parts.push(DiffPart {
                    text: text.to_string(),
                    changed,
                }),
            }
        }
        parts
    };
    Some((
        mark(&a, pairs.iter().map(|p| p.0).collect()),
        mark(&b, pairs.iter().map(|p| p.1).collect()),
    ))
}

/// The app's editor lines up a table's columns: the same row with other spaces is the same row.
fn same_row(line: &str) -> String {
    if !line.starts_with('|') {
        return line.to_string();
    }
    let line = re!(r"\s*\|\s*").replace_all(line, "|");
    re!(r"(:?)-{3,}(:?)\|").replace_all(&line, "${1}---${2}|").into_owned()
}

pub fn diff_lines(from: &str, to: &str) -> Vec<DiffLine> {
    let a: Vec<&str> = trim_end(from).split('\n').collect();
    let b: Vec<&str> = trim_end(to).split('\n').collect();
    let line = |kind| {
        move |text: &&str| DiffLine {
            kind,
            text: text.to_string(),
            parts: None,
        }
    };
    let rows = |all: &[&str]| all.iter().map(|l| same_row(l)).collect::<Vec<_>>();
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    for (x, y) in common(&rows(&a), &rows(&b)).into_iter().chain([(a.len(), b.len())]) {
        let mut gone: Vec<DiffLine> = a[i..x].iter().map(line(DiffKind::Gone)).collect();
        let mut new: Vec<DiffLine> = b[j..y].iter().map(line(DiffKind::New)).collect();
        for (g, n) in gone.iter_mut().zip(&mut new) {
            (g.parts, n.parts) = words(&g.text, &n.text).unzip();
        }
        out.append(&mut gone);
        out.append(&mut new);
        out.extend(a.get(x).map(line(DiffKind::Same)));
        (i, j) = (x + 1, y + 1);
    }
    out
}
