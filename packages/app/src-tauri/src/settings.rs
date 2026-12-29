//! What can be changed about how the app reaches the engine: `engine.json` in the app's config folder, or the file named
//! by FORGE_APP_CONFIG. Every field is optional; `forge-dev app` writes the one of Forge Dev.

use std::{collections::BTreeMap, env, fs, path::PathBuf};

use forge_protocol::{
    home,
    keeper::{Keeper, Way, shell_environment},
};
use serde::Deserialize;

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    /// A program that passes the channel on, for an engine on another system: `wsl.exe … forge-core relay`.
    pub relay: Vec<String>,
    /// The folder with the user's data, when it is not the usual one.
    pub home: String,
    /// Where the interface is served while it is developed (only Forge Dev looks at it).
    pub page: String,
}

impl Settings {
    pub fn read(identifier: &str) -> Result<Self, String> {
        let file = env::var_os("FORGE_APP_CONFIG")
            .map(PathBuf::from)
            .or_else(|| dirs::config_dir().map(|d| d.join(identifier).join("engine.json")));
        match file.filter(|f| f.exists()) {
            None => Ok(Self::default()),
            Some(f) => fs::read_to_string(&f)
                .map_err(|e| e.to_string())
                .and_then(|text| serde_json::from_str(&text).map_err(|e| e.to_string()))
                .map_err(|e| format!("{}: {e}", f.display())),
        }
    }

    pub async fn keeper(&self) -> Result<Keeper, String> {
        if !self.relay.is_empty() {
            return Ok(Keeper::new(
                Way::Program(self.relay.clone()),
                "app",
                Some(BTreeMap::new()),
            ));
        }
        let home = if self.home.is_empty() {
            home::home()?
        } else {
            let home = PathBuf::from(&self.home);
            home::check(&home)?;
            home
        };
        Ok(Keeper::new(Way::Home(home), "app", shell_environment().await))
    }
}
