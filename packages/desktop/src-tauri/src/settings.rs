//! What can be changed about how the app starts Forge: `engine.json` in the app's config folder (or the file named by
//! FORGE_DESKTOP_CONFIG). Every field is optional.

use serde::Deserialize;
use std::path::PathBuf;

/// Not the browser's 5170 (`forge ui`, `forge-dev ui`): the app must never land on a development server by chance.
/// Always the same one, since what the page keeps in the browser belongs to its address.
const APP_PORT: u16 = 5172;
const DEV_PORT: u16 = 5170;

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    /// the engine to run; empty: the one that came with the app
    pub command: String,
    /// 0: the usual one of this app (Forge or Forge Dev)
    pub port: u16,
    /// FORGE_HOME for the engine; empty: its own default
    pub home: String,
    /// only show a Forge that is already running, never start one (Forge Dev)
    pub attach: bool,
}

impl Settings {
    pub fn read(folder: Option<PathBuf>, dev: bool) -> Result<Self, String> {
        let file = std::env::var_os("FORGE_DESKTOP_CONFIG")
            .map(PathBuf::from)
            .or_else(|| folder.map(|f| f.join("engine.json")));
        let mut settings = match file.filter(|f| f.exists()) {
            None => Self::default(),
            Some(f) => std::fs::read_to_string(&f)
                .map_err(|e| e.to_string())
                .and_then(|text| serde_json::from_str(&text).map_err(|e| e.to_string()))
                .map_err(|e| format!("{}: {e}", f.display()))?,
        };
        if settings.port == 0 {
            settings.port = if dev { DEV_PORT } else { APP_PORT };
        }
        settings.attach |= dev;
        Ok(settings)
    }

    /// The engine is installed beside the app, on every system.
    pub fn engine(&self) -> Result<PathBuf, String> {
        if !self.command.is_empty() {
            return Ok(PathBuf::from(&self.command));
        }
        let app = std::env::current_exe().map_err(|e| e.to_string())?;
        Ok(app.with_file_name(format!("forge{}", std::env::consts::EXE_SUFFIX)))
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }
}
