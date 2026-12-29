//! What the interface knows of the actions, and the reference of the three entries, are written from the catalogue, never
//! by hand: a change there that the screens do not follow is an error in their own check.
//! `FORGE_WRITE=1 cargo test --test types` writes both again.

use std::{collections::BTreeSet, fmt::Write, fs, path::Path};

use forge_engine::actions::{self, Reach, schema};

const FILE: &str = "../../packages/app/ui/model/actions.ts";
const REFERENCE: &str = "../../ACTIONS.md";

fn text() -> String {
    let all: Vec<_> = actions::all().filter(|a| !matches!(a.app, Reach::Not(_))).collect();
    let names = regex::Regex::new(r"\b[A-Z][A-Za-z]+\b").unwrap();
    let known: BTreeSet<&str> = all
        .iter()
        .flat_map(|a| names.find_iter(a.gives).map(|m| m.as_str()))
        .filter(|n| *n != "Record")
        .collect();
    let mut out = String::from(
        "/* Written from the engine's catalogue (crates/forge-engine/tests/types.rs): change it there. */\n",
    );
    let known: Vec<_> = known.into_iter().map(|n| format!("  {n},\n")).collect();
    out += &format!(
        "import type {{\n{}}} from \"./answers\";\n\nexport interface Actions {{\n",
        known.concat()
    );
    for a in all {
        let input = schema::typescript(a.input);
        out += &format!(
            "  /** {} */\n  \"{}\": {{ input: {input}; gives: {} }};\n",
            a.title, a.id, a.gives
        );
    }
    out += "}\n\n/** Which catalogue this is: an engine that has another one is of another build. */\n";
    out + &format!("export const CATALOGUE = \"{}\";\n", actions::fingerprint())
}

/// Every action by area, with what it takes and how each entry reaches it, or why one does not.
fn reference() -> String {
    let mut out = String::from(
        "# Actions\n\nEverything Forge does, for the app, the terminal and the agents. Written from the engine's catalogue \
         (`crates/forge-engine/src/actions/`) by `tests/types.rs`: change it there.\n",
    );
    let reach = |r: Reach, name: &dyn Fn(&str) -> String| match r {
        Reach::As(n) | Reach::By(n) => format!("`{}`", name(n)),
        Reach::Not(why) => format!("no: {why}"),
        Reach::Unsaid => "no".into(),
    };
    let tools = actions::tools::list();
    let mut area = "";
    for a in actions::all() {
        let here = a.id.split_once('.').map_or(a.id, |(area, _)| area);
        if here != area {
            area = here;
            write!(out, "\n## {area}\n").unwrap();
        }
        let about = if a.about.ends_with(['.', '?', '!']) { "" } else { "." };
        write!(out, "\n### {}\n\n{}{about}\n\n", a.title, a.about).unwrap();
        writeln!(out, "- App: {}", reach(a.app, &|n| format!("call(\"{n}\", …)"))).unwrap();
        let command = reach(a.command, &|n| format!("forge {}", n.replace('.', " ")));
        writeln!(out, "- Terminal: {command}").unwrap();
        // a tool written for the agents has fields of its own
        let own = tools.iter().find(|t| matches!(a.tool, Reach::By(n) if t["name"] == n));
        let own = own.map_or(String::new(), |t| {
            let fields = t["inputSchema"]["properties"].as_object().into_iter().flatten();
            let fields: Vec<_> = fields.map(|(k, _)| format!("`{k}`")).collect();
            format!(
                ", which takes {}",
                if fields.is_empty() {
                    "nothing".into()
                } else {
                    fields.join(", ")
                }
            )
        });
        writeln!(out, "- Agents: {}{own}", reach(a.tool, &|n| n.into())).unwrap();
        for f in a.input {
            let needed = if f.required { ", needed" } else { "" };
            let about = if f.about.is_empty() {
                String::new()
            } else {
                format!(": {}", f.about)
            };
            writeln!(out, "- Takes `{}`{needed}{about}", f.name).unwrap();
        }
    }
    out
}

fn written(file: &str, text: &str) {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
    if std::env::var_os("FORGE_WRITE").is_some() {
        fs::write(&file, text).unwrap();
    }
    let there = fs::read_to_string(&file).unwrap_or_default().replace('\r', "");
    assert!(there == text, "the catalogue changed: run this test with FORGE_WRITE=1");
}

#[test]
fn the_interface_knows_every_action() {
    written(FILE, &text());
}
#[test]
fn the_reference_has_every_action() {
    written(REFERENCE, &reference());
}
