//! Why an action was refused. The entries turn the code into a status, an exit code or a tool's error.

use std::{fmt, io};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    NotFound,
    Invalid,
    Stale,
    Exists,
    /// Another program or service Forge needs: gh, glab, GitHub, GitLab.
    ToolMissing,
    NotLoggedIn,
    NoAccess,
    Unavailable,
    /// This system cannot do it, and there is another way.
    Unsupported,
    /// What the AI model answered, or that it has no key.
    NoKey,
    BadAnswer,
    Unreachable,
    /// No model is set, or the agent chosen as the model cannot run.
    NotConfigured,
    NotSignedIn,
    NotInstalled,
    /// Two machines changed the same thing.
    Conflict,
    /// The home cannot be read or written.
    Home,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotFound => "not-found",
            Self::Invalid => "invalid",
            Self::Stale => "stale",
            Self::Exists => "exists",
            Self::ToolMissing => "tool-missing",
            Self::NotLoggedIn => "not-logged-in",
            Self::NoAccess => "no-access",
            Self::Unavailable => "unavailable",
            Self::Unsupported => "unsupported",
            Self::NoKey => "no-key",
            Self::BadAnswer => "bad-answer",
            Self::Unreachable => "unreachable",
            Self::NotConfigured => "not-configured",
            Self::NotSignedIn => "not-signed-in",
            Self::NotInstalled => "not-installed",
            Self::Conflict => "conflict",
            Self::Home => "home",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Error {
    pub code: Code,
    pub message: String,
    /// What the user can run or open to solve it.
    pub hint: Option<String>,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            hint: None,
        }
    }
}

pub fn invalid<T>(message: impl Into<String>) -> Result<T> {
    Err(Error::new(Code::Invalid, message))
}

pub fn not_found<T>(message: impl Into<String>) -> Result<T> {
    Err(Error::new(Code::NotFound, message))
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Self::new(Code::Home, e.to_string())
    }
}
