//! Forge's own words in the terminal, in the language of the system. The definitions of the actions come from the engine
//! in English only.

mod en;
mod pt;

use std::{cell::Cell, collections::HashMap, fmt::Display, sync::OnceLock};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    En,
    Pt,
}

thread_local! {
    // everything that is shown is made in the main thread
    static NOW: Cell<Lang> = const { Cell::new(Lang::En) };
}

pub fn choose(lang: Lang) {
    NOW.set(lang);
}

pub fn of_system() -> Lang {
    of_name(&forge_protocol::language::of_system())
}

fn of_name(name: &str) -> Lang {
    if name.to_lowercase().starts_with("pt") {
        Lang::Pt
    } else {
        Lang::En
    }
}

type Texts = HashMap<&'static str, &'static str>;

fn texts(lang: Lang) -> &'static Texts {
    static EN: OnceLock<Texts> = OnceLock::new();
    static PT: OnceLock<Texts> = OnceLock::new();
    match lang {
        Lang::En => EN.get_or_init(|| en::TEXTS.iter().copied().collect()),
        Lang::Pt => PT.get_or_init(|| pt::TEXTS.iter().copied().collect()),
    }
}

#[cfg(test)]
pub fn has(key: &str) -> bool {
    texts(Lang::En).contains_key(key)
}

pub fn t(key: &'static str) -> &'static str {
    any(key).unwrap_or(key)
}

/// For a key made from data (a status, a kind of event); none when there is no text for it.
pub fn any(key: &str) -> Option<&'static str> {
    texts(NOW.get()).get(key).copied()
}

/// A text with its `{name}` filled in.
pub fn tv(key: &'static str, values: &[(&str, &dyn Display)]) -> String {
    fill(t(key), values)
}
pub fn fill(text: &str, values: &[(&str, &dyn Display)]) -> String {
    let mut out = String::new();
    let mut rest = text;
    // in one pass: what a value brings is never taken for a name
    while let Some((before, after)) = rest.split_once('{') {
        out.push_str(before);
        let Some((name, after)) = after.split_once('}') else {
            break;
        };
        if let Some((_, value)) = values.iter().find(|(n, _)| *n == name) {
            out.push_str(&value.to_string());
        }
        rest = after;
    }
    out + rest
}

/// `one` or `many` of something; `{n}` is how many.
pub fn count(one: &'static str, many: &'static str, n: usize) -> String {
    tv(if n == 1 { one } else { many }, &[("n", &n)])
}

#[cfg(test)]
mod tests {
    use std::{collections::BTreeSet, fs, path::Path};

    use super::*;

    fn names(text: &str) -> BTreeSet<&str> {
        text.split('{').skip(1).filter_map(|p| p.split('}').next()).collect()
    }

    #[test]
    fn both_languages_have_every_text() {
        let (en, pt) = (texts(Lang::En), texts(Lang::Pt));
        assert_eq!(en.len(), en::TEXTS.len(), "a key is there twice in English");
        assert_eq!(pt.len(), pt::TEXTS.len(), "a key is there twice in Portuguese");
        for (key, text) in en {
            let other = pt.get(key).unwrap_or_else(|| panic!("no Portuguese for {key}"));
            assert_eq!(names(text), names(other), "{key}");
        }
        for key in pt.keys() {
            assert!(en.contains_key(key), "no English for {key}");
        }
    }

    #[test]
    fn every_key_in_the_code_exists_and_every_text_is_used() {
        fn read(dir: &Path, all: &mut String) {
            for e in fs::read_dir(dir).expect("src").flatten() {
                let path = e.path();
                if path.is_dir() && !path.ends_with("lang") {
                    read(&path, all);
                } else if path.extension().is_some_and(|x| x == "rs") {
                    all.push_str(&fs::read_to_string(&path).expect("text"));
                }
            }
        }
        let mut code = String::new();
        read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut code);
        for call in ["t(\"", "tv(\"", "count(\""] {
            for (i, _) in code.match_indices(call) {
                let before = code[..i].chars().next_back();
                if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '.') {
                    continue;
                }
                let key = code[i + call.len()..].split('"').next().unwrap_or_default();
                assert!(has(key), "no text for {key}");
            }
        }
        // the ones whose key is made from data
        let made = [
            "status.",
            "act.",
            "field.",
            "signal.",
            "priority.",
            "category.",
            "due.",
            "color.",
            "in.stage.",
            "in.state.",
            "in.profile.",
            "in.profileHelp.",
            "in.profilePath.",
            "in.about.",
            "in.waits.",
            "in.issue.",
            "in.origin.",
            "in.originHint.",
            "sp.dep.",
            "lv.",
            "bd.state.",
            "bd.step.",
            "bd.role.",
            "bd.why.",
            "bd.whyHint.",
            "bd.note.",
            "bd.many.",
            "bd.act.",
            "bd.lens.",
            "bd.repo.",
            "bd.problem.",
            "bd.mode.",
            "bd.start.",
            "bd.startHint.",
            "pl.host.",
            "cl.mode.",
            "fl.repo.",
            "fl.decision.",
            "ag.tool.",
            "ag.note.",
            "ag.paused.",
            "rv.why.",
            "rq.problem.",
            "clear.part.",
        ];
        // each document, and each round of questions, in its own words
        let own = [
            "hint",
            "approve",
            "approveN",
            "approvedToast",
            "askPlaceholder",
            "saveHint",
            "questions",
            "questionsHint",
        ];
        let in_own = |key: &str| {
            let (words, name) = key.split_once('.').unwrap_or_default();
            ["rq", "sc", "dg", "ms", "iv", "sp"].contains(&words) && own.contains(&name)
        };
        for (key, _) in en::TEXTS {
            let used = in_own(key) || made.iter().any(|m| key.starts_with(m)) || code.contains(&format!("\"{key}\""));
            assert!(used, "{key} is not used");
        }
    }

    #[test]
    fn values_are_filled_in_once() {
        assert_eq!(tv("toast.deleted", &[("name", &"{name}")]), "Deleted “{name}”");
        assert_eq!(of_name("pt_BR.UTF-8"), Lang::Pt);
        assert_eq!(of_name("C.UTF-8"), Lang::En);
    }
}
