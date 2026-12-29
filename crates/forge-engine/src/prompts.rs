//! The texts for an AI, in `prompts/`: markdown files, never strings in the code.

use std::fmt::Display;

macro_rules! prompt {
    ($name:literal) => {
        include_str!(concat!("prompts/", $name, ".md"))
    };
}

/// One of the texts of a file with several, each under its own `## name`.
fn part(text: &'static str, name: &str) -> &'static str {
    let mut rest = text;
    while let Some(at) = rest.find("## ") {
        let starts = at == 0 || rest.as_bytes()[at - 1] == b'\n';
        rest = &rest[at + 3..];
        let (title, body) = rest.split_once('\n').unwrap_or((rest, ""));
        if starts && title.trim() == name {
            let end = body.starts_with("## ").then_some(0).or_else(|| body.find("\n## "));
            return body[..end.unwrap_or(body.len())].trim();
        }
    }
    panic!("there is no such prompt: {name}")
}

/// What is filled in is never read again, so a "{{" that a person wrote stays as it is.
pub fn fill(text: &str, values: &[(&str, &dyn Display)]) -> String {
    crate::re!(r"\{\{(\w+)\}\}")
        .replace_all(text, |m: &regex::Captures| {
            let value = values.iter().find(|(k, _)| *k == &m[1]);
            value
                .unwrap_or_else(|| panic!("the prompt needs \"{}\"", &m[1]))
                .1
                .to_string()
        })
        .into_owned()
}

/// A whole file, by its path without the ending: `whole("intents/triage")`.
pub fn whole(name: &str) -> &'static str {
    text(name).trim()
}
/// One part of a file with several: `piece("intents/stops", "done")`.
pub fn piece(name: &str, part_name: &str) -> &'static str {
    part(text(name), part_name)
}

fn text(name: &str) -> &'static str {
    TEXTS
        .iter()
        .find(|(n, _)| *n == name)
        .unwrap_or_else(|| panic!("there is no such prompt: {name}"))
        .1
}

// what another agent reads, with how it has to answer
pub fn review(document: &str) -> String {
    format!("{}\n\n{}", whole(&format!("review/{document}")), whole("review/answer"))
}
pub fn build_review(lens: &str) -> String {
    format!(
        "{}\n\n{}",
        whole(&format!("build/review-{lens}")),
        whole("build/review-answer")
    )
}
/// The closing: everything that was built, read together.
pub fn whole_review(lens: &str) -> String {
    let texts = [
        whole(&format!("build/whole-{lens}")),
        whole("build/review-answer"),
        whole("build/whole-answer"),
    ];
    texts[..if lens == "spec" { 3 } else { 2 }].join("\n\n")
}

const TEXTS: &[(&str, &str)] = &[
    ("agents/not-available", prompt!("agents/not-available")),
    ("agents/one-answer", prompt!("agents/one-answer")),
    ("agents/page", prompt!("agents/page")),
    ("agents/page-antigravity", prompt!("agents/page-antigravity")),
    ("agents/page-codex", prompt!("agents/page-codex")),
    ("agents/resume", prompt!("agents/resume")),
    ("agents/start", prompt!("agents/start")),
    ("agents/terminal", prompt!("agents/terminal")),
    ("build/back", prompt!("build/back")),
    ("build/code", prompt!("build/code")),
    ("build/fix", prompt!("build/fix")),
    ("build/founding", prompt!("build/founding")),
    ("build/material", prompt!("build/material")),
    ("build/profiles", prompt!("build/profiles")),
    ("build/repos", prompt!("build/repos")),
    ("build/review-answer", prompt!("build/review-answer")),
    ("build/review-code", prompt!("build/review-code")),
    ("build/review-material", prompt!("build/review-material")),
    ("build/review-spec", prompt!("build/review-spec")),
    ("build/review-tests", prompt!("build/review-tests")),
    ("build/system", prompt!("build/system")),
    ("build/tests", prompt!("build/tests")),
    ("build/whole-answer", prompt!("build/whole-answer")),
    ("build/whole-code", prompt!("build/whole-code")),
    ("build/whole-material", prompt!("build/whole-material")),
    ("build/whole-spec", prompt!("build/whole-spec")),
    ("intents/answers", prompt!("intents/answers")),
    ("intents/diagnosis", prompt!("intents/diagnosis")),
    ("intents/interview", prompt!("intents/interview")),
    ("intents/interview-child", prompt!("intents/interview-child")),
    ("intents/issue", prompt!("intents/issue")),
    ("intents/mini-spec", prompt!("intents/mini-spec")),
    ("intents/other-agent", prompt!("intents/other-agent")),
    ("intents/participation", prompt!("intents/participation")),
    ("intents/participation-levels", prompt!("intents/participation-levels")),
    ("intents/profiles", prompt!("intents/profiles")),
    ("intents/requirements", prompt!("intents/requirements")),
    (
        "intents/requirements-approval",
        prompt!("intents/requirements-approval"),
    ),
    (
        "intents/requirements-revision",
        prompt!("intents/requirements-revision"),
    ),
    ("intents/review-due", prompt!("intents/review-due")),
    ("intents/review-due-page", prompt!("intents/review-due-page")),
    ("intents/review-findings", prompt!("intents/review-findings")),
    ("intents/review-open", prompt!("intents/review-open")),
    ("intents/short", prompt!("intents/short")),
    ("intents/spec", prompt!("intents/spec")),
    ("intents/spec-approval", prompt!("intents/spec-approval")),
    ("intents/spec-revision", prompt!("intents/spec-revision")),
    ("intents/split", prompt!("intents/split")),
    ("intents/split-approval", prompt!("intents/split-approval")),
    ("intents/split-done", prompt!("intents/split-done")),
    ("intents/stops", prompt!("intents/stops")),
    ("intents/triage", prompt!("intents/triage")),
    ("intents/triage-approval", prompt!("intents/triage-approval")),
    ("intents/triage-child", prompt!("intents/triage-child")),
    ("intents/triage-choices", prompt!("intents/triage-choices")),
    ("intents/triage-large", prompt!("intents/triage-large")),
    ("intents/work-plan", prompt!("intents/work-plan")),
    ("intents/work-plan-approval", prompt!("intents/work-plan-approval")),
    ("intents/work-plan-revision", prompt!("intents/work-plan-revision")),
    ("json-only", prompt!("json-only")),
    ("mcp-server", prompt!("mcp-server")),
    ("mcp-server-side", prompt!("mcp-server-side")),
    ("review/answer", prompt!("review/answer")),
    ("review/material", prompt!("review/material")),
    ("review/requirements", prompt!("review/requirements")),
    ("review/spec", prompt!("review/spec")),
    ("summary", prompt!("summary")),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texts() {
        assert_eq!(
            part("# x\n\n## one\n\ntext one\n\n## two\ntext ## two\n", "one"),
            "text one"
        );
        assert_eq!(part("## one\n## two\ntext ## two\n", "two"), "text ## two");
        assert_eq!(fill("a {{x}} b", &[("x", &"{{y}}")]), "a {{y}} b");
        assert!(TEXTS.iter().all(|(name, _)| !whole(name).is_empty()));
    }
}
