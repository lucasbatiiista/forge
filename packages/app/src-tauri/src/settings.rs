//! What can be changed about how the app reaches the engine: `engine.json` in the app's config folder, or the file named
//! by FORGE_APP_CONFIG. Every field is optional; `forge-dev app` writes the one of Forge Dev.

use std::{collections::BTreeMap, env, fs, path::PathBuf};

use forge_protocol::{
    home,
    keeper::{Keeper, Way, shell_environment},
    machines::HERE,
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

    /// Said when it was started: the user does not choose it in the window.
    pub fn is_fixed(&self) -> bool {
        !self.relay.is_empty() || !self.home.is_empty()
    }

    /// The distro of WSL that the relay goes into, to say where this Forge really works.
    pub fn distro(&self) -> Option<&str> {
        let at = self.relay.iter().position(|a| a == "-d")?;
        self.relay.get(at + 1).map(String::as_str)
    }
    /// Forge Dev: its page and its engine change under the window.
    pub fn is_dev(&self) -> bool {
        !self.page.is_empty()
    }

    pub async fn keeper(&self, machine: &str) -> Result<Keeper, String> {
        if machine != HERE {
            return Ok(Keeper::new(Way::Machine(machine.into()), "app", Some(BTreeMap::new())));
        }
        if !self.relay.is_empty() {
            return Ok(Keeper::new(
                Way::Program(self.relay.clone()),
                "app",
                Some(BTreeMap::new()),
            ));
        }
        let way = if self.home.is_empty() {
            Way::Usual
        } else {
            let home = PathBuf::from(&self.home);
            home::check(&home)?;
            Way::Home(home)
        };
        Ok(Keeper::new(way, "app", shell_environment().await))
    }
}
