use std::{fs, path::Path};

use forge_engine::{
    error::Result,
    flow::checks,
    llm::api,
    projects::{project, summary},
};
use serde_json::{Map, Value, json};

pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    answer(home, op, a).transpose()
}

fn answer(home: &Path, op: &str, a: &Value) -> Result<Option<Value>> {
    let list = |v: &Value| -> Vec<String> { serde_json::from_value(v.clone()).unwrap_or_default() };
    let agents = ["claude-code", "codex"];
    Ok(Some(match op {
        "machine.put" => {
            fs::create_dir_all(home.join("local"))?;
            fs::write(home.join("local/machine.toml"), a[0].as_str().unwrap_or_default())?;
            Value::Null
        }
        "llm" => json!(api::read(home)),
        "llm.write" => json!(api::write(home, &a[0], &agents[..a[1].as_u64().unwrap_or(2) as usize])?),
        "llm.url" => json!(api::clean_base_url(&a[0])?),
        "llm.providers" => api::providers(),
        "llm.object" => json!(api::parse_object(a[0].as_str().unwrap_or_default())?),
        "commands.suggest" => {
            let repo = home.join("sample-repo");
            let _ = fs::remove_dir_all(&repo);
            fs::create_dir_all(&repo)?;
            for (name, text) in a[0].as_object().into_iter().flatten() {
                let file = repo.join(name);
                fs::create_dir_all(file.parent().unwrap_or(&repo))?;
                fs::write(file, text.as_str().map_or_else(|| text.to_string(), Into::into))?;
            }
            json!(checks::suggest(&repo))
        }
        "commands.read" => json!(checks::read(&a[0])?),
        "commands.said" => json!(checks::said(a[0].as_str().unwrap_or_default())),
        "files.lock" => json!(checks::lock_files(&list(&a[0]))),
        "files.test" => json!(checks::test_files(&list(&a[0]))),
        "summary.ask" => {
            let tools: Vec<Value> = summary::definitions()
                .into_iter()
                .map(|(name, about, input)| json!({ "name": name, "description": about, "parameters": input }))
                .collect();
            let mut all = Map::new();
            for id in project::ids(home)? {
                let q = summary::question(home, &id, a[0].as_str().unwrap_or_default())?;
                all.insert(id, json!([q, tools]));
            }
            Value::Object(all)
        }
        "summary.read" => {
            let mut all = Map::new();
            for id in project::ids(home)? {
                let said = summary::read(home, &id, a[0].as_str().unwrap_or_default(), &a[1]);
                all.insert(id, json!(said.unwrap_or_else(|e| e.message)));
            }
            Value::Object(all)
        }
        _ => return Ok(None),
    }))
}
