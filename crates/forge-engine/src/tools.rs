//! The programs of the user's machine that parts of Forge need: git, the agents, and gh and glab. Forge brings none of
//! them. Without one, what needs it is off and says why; everything else goes on.

use serde::Serialize;

use crate::{mcp, system};

#[derive(Debug, Clone, Serialize)]
pub struct Tool {
    pub id: &'static str,
    pub name: &'static str,
    /// `git`, `agent` or `host`.
    pub kind: &'static str,
    pub installed: bool,
    /// The page that tells how to install it.
    pub install: &'static str,
}

fn page(id: &str) -> &'static str {
    match id {
        "git" => "https://git-scm.com/downloads",
        "gh" => "https://cli.github.com",
        "glab" => "https://gitlab.com/gitlab-org/cli#installation",
        "claude-code" => "https://code.claude.com/docs/en/setup",
        "codex" => "https://developers.openai.com/codex/cli",
        "gemini" => "https://github.com/google-gemini/gemini-cli#-installation",
        "opencode" => "https://opencode.ai/docs",
        _ => "https://antigravity.google",
    }
}

pub fn read() -> Vec<Tool> {
    let one = |id: &'static str, name, kind| Tool {
        id,
        name,
        kind,
        installed: system::has_program(id),
        install: page(id),
    };
    let agents = mcp::AGENTS.iter().map(|a| Tool {
        id: a.id,
        name: a.name,
        kind: "agent",
        installed: a.is_here(),
        install: page(a.id),
    });
    let mut all = vec![one("git", "Git", "git")];
    all.extend(agents);
    all.extend([one("gh", "GitHub CLI", "host"), one("glab", "GitLab CLI", "host")]);
    all
}
