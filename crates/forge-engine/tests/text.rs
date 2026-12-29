//! Names and labels, as the engine in TypeScript made them (scripts/text-corpus.ts): a file must keep its name.

use std::{env, fs, path::PathBuf};

use forge_engine::text::{plain_line, slug_cut, slug_of, slug_words, task_label};

#[test]
fn names_and_labels_are_like_before() {
    let dir = env::var("CORPUS").map_or_else(
        |_| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/corpus")),
        PathBuf::from,
    );
    let text = fs::read_to_string(dir.join("text.jsonl")).expect("corpus");
    let mut bad = Vec::new();
    for line in text.lines() {
        let row: Vec<String> = serde_json::from_str(line).expect(line);
        let t = &row[0];
        let cut = slug_cut(t, 48);
        let got = [
            if cut.is_empty() { "project".to_string() } else { cut },
            slug_of(t),
            slug_words(t, 28),
            plain_line(t),
            task_label("", t, 300),
            task_label("", t, 120),
        ];
        for (i, (got, was)) in got.iter().zip(&row[1..]).enumerate() {
            if got != was {
                bad.push(format!("{i} {t:?}\n   got {got:?}\n   was {was:?}"));
            }
        }
    }
    assert!(
        bad.is_empty(),
        "{} differ:\n{}",
        bad.len(),
        bad[..bad.len().min(12)].join("\n")
    );
}
