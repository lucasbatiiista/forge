//! Which folder holds the user's data.

use std::{
    env,
    path::{Path, PathBuf, absolute},
};

pub fn default_home() -> PathBuf {
    env::home_dir().unwrap_or_default().join(".forge")
}

fn same(a: &Path, b: &Path) -> bool {
    let real = |p: &Path| {
        p.canonicalize()
            .or_else(|_| absolute(p))
            .unwrap_or_else(|_| p.to_path_buf())
    };
    real(a) == real(b)
}

/// `FORGE_HOME`, or `~/.forge`. A build made for development never opens the real folder unless it is told to
/// (`FORGE_LIVE=1`, which `forge-dev --live` sets).
pub fn home() -> Result<PathBuf, String> {
    let home = env::var_os("FORGE_HOME")
        .filter(|h| !h.is_empty())
        .map_or_else(default_home, PathBuf::from);
    let home = absolute(&home).unwrap_or(home);
    check(&home)?;
    Ok(home)
}

pub fn check(home: &Path) -> Result<(), String> {
    if cfg!(debug_assertions) && same(home, &default_home()) && env::var("FORGE_LIVE").as_deref() != Ok("1") {
        return Err(format!(
            "this is a development build and {} is your real data: use forge-dev, with --live to open it",
            home.display()
        ));
    }
    Ok(())
}
