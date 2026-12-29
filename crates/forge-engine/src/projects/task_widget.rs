//! What the user chose to see in the Home's Tasks widget: `[ui.tasks_widget]` in `config.toml` (it syncs).

use std::path::Path;

use serde_json::{Value, json};

use super::task_groups::{Widget, clean};
use crate::{
    config::{self, config_file},
    error::*,
    text::json as compact,
};

pub fn read(home: &Path) -> Widget {
    clean(&config::read(&config_file(home))["ui"]["tasks_widget"])
}

pub fn write(home: &Path, input: &Value) -> Result<Widget> {
    if !input.is_object() {
        return invalid("The choices are not valid.");
    }
    let widget = clean(input);
    let lines = json!(widget);
    let lines = lines.as_object().into_iter().flatten();
    let lines: Vec<String> = lines.map(|(k, v)| format!("{k} = {}", compact(v))).collect();
    config::write_section(&config_file(home), "ui.tasks_widget", &lines.join("\n"))?;
    Ok(widget)
}
