//! Forge's engine: rules and files. The entries (app, terminal, agents) never write data themselves.

pub mod actions;
pub mod clear;
pub mod clock;
pub mod config;
pub mod data;
pub mod disk;
pub mod error;
pub mod flow;
pub mod formats;
pub mod ids;
pub mod llm;
pub mod lock;
pub mod maker;
pub mod mcp;
pub mod picture;
pub mod places;
pub mod projects;
pub mod prompts;
pub mod pty;
pub mod setup;
pub mod sync;
pub mod system;
pub mod text;
pub mod tools;
pub mod update;
pub mod work;
