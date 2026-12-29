//! Why a command did not do what was asked, and the exit code that says it to a script.

use forge_protocol::wire::Failure;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    Refused = 1,
    Usage = 2,
    Environment = 3,
}

#[derive(Debug, Clone)]
pub struct Fail {
    pub code: String,
    pub message: String,
    pub hint: Option<String>,
    pub exit: Exit,
}

pub type Result<T> = std::result::Result<T, Fail>;

/// The engine, a program or a service that is missing: nothing is wrong with what was asked.
const ENVIRONMENT: [&str; 21] = [
    "not-started",
    "gone",
    "busy",
    "outdated",
    "tool-missing",
    "not-installed",
    "not-logged-in",
    "not-signed-in",
    "not-configured",
    "no-key",
    "unavailable",
    "unreachable",
    "unsupported",
    "home",
    "host-key",
    "host-changed",
    "needs-login",
    "no-distro",
    "other-version",
    "elevated",
    "settings",
];

impl From<Failure> for Fail {
    fn from(f: Failure) -> Self {
        let exit = if ENVIRONMENT.contains(&f.code.as_str()) {
            Exit::Environment
        } else {
            Exit::Refused
        };
        Self {
            code: f.code,
            message: f.message,
            hint: f.hint,
            exit,
        }
    }
}

impl Fail {
    pub fn usage(message: impl Into<String>, hint: Option<String>) -> Self {
        Self {
            code: "usage".into(),
            message: message.into(),
            hint,
            exit: Exit::Usage,
        }
    }
    pub fn environment(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            hint: None,
            exit: Exit::Environment,
        }
    }
    pub fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }
}
