//! How long a project's summary holds before it is written again: `[summary] ttl_minutes` in `config.toml`, for every
//! project (synced), or `summary.ttl_minutes` in a project's `config.yaml`, which wins. 0: only when asked for.

use std::path::Path;

use serde_json::Value;

use crate::{config, error::*};

pub const DEFAULT: u32 = 120;
/// 5 minutes to 30 days.
pub const RANGE: [u32; 2] = [5, 43_200];

/// A value changed by hand into something else counts as not set.
pub fn of(v: &Value) -> Option<u32> {
    let n = v
        .as_u64()
        .or_else(|| v.as_f64().filter(|f| f.fract() == 0.0 && *f >= 0.0).map(|f| f as u64))?;
    (n == 0 || (u64::from(RANGE[0])..=u64::from(RANGE[1])).contains(&n)).then_some(n as u32)
}
pub fn check(v: &Value) -> Result<u32> {
    let [from, to] = RANGE;
    of(v).map_or_else(
        || {
            invalid(format!(
                "the summary's validity is {from} to {to} minutes, or 0 to write it only when asked"
            ))
        },
        Ok,
    )
}

pub fn read(home: &Path) -> u32 {
    of(&config::read(&config::config_file(home))["summary"]["ttl_minutes"]).unwrap_or(DEFAULT)
}
pub fn write(home: &Path, minutes: &Value) -> Result<u32> {
    let n = check(minutes)?;
    config::write_section(&config::config_file(home), "summary", &format!("ttl_minutes = {n}"))?;
    Ok(n)
}
