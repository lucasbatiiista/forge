//! The channel between the entries (app, terminal, agents) and the engine: a Unix socket or a Windows named pipe that only
//! the user can open. No network port.

pub mod client;
pub mod home;
pub mod keeper;
pub mod language;
pub mod machines;
pub mod place;
pub mod program;
pub mod wire;

/// Changes only when an entry of one version cannot talk to an engine of another.
pub const PROTOCOL: u32 = 1;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
