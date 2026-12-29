//! `forge --version`: this program's, and the engine's when it runs. It never starts one, and never fails.

use forge_protocol::VERSION;
use serde_json::json;

use crate::{engine, failure::Result, lang::tv, out};

pub async fn run(args: Vec<String>) -> Result<()> {
    let as_json = super::flags(&args, &["--json"])?[0];
    let engine = engine::running().await.map(|c| c.engine.clone());
    if as_json {
        let engine = engine.map(|e| json!({ "version": e.version, "build": e.build, "pid": e.pid, "home": e.home }));
        out::line(&out::envelope(&json!({ "forge": VERSION, "engine": engine })));
        return Ok(());
    }
    out::line(&format!("forge {VERSION}"));
    if let Some(e) = engine {
        out::line(&tv("version.engine", &[("version", &e.version), ("pid", &e.pid)]));
    }
    Ok(())
}
