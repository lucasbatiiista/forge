/* The programs of the user's machine that parts of Forge need: git, the agents, and gh and glab. Forge brings none of them.
   Without one, what needs it is off and says why; everything else goes on. */
import { join } from "node:path";
import { ok, t } from "@forge/shared";
import { knownAgents } from "./flow/agents.ts";
import { hasProgram, runSync } from "./system.ts";
import type { Tool, ToolId } from "./tool-types.ts";

const INSTALL: Record<ToolId, string> = {
  git: "https://git-scm.com/downloads",
  gh: "https://cli.github.com",
  glab: "https://gitlab.com/gitlab-org/cli#installation",
  "claude-code": "https://code.claude.com/docs/en/setup",
  codex: "https://developers.openai.com/codex/cli",
  gemini: "https://github.com/google-gemini/gemini-cli#-installation",
  opencode: "https://opencode.ai/docs",
  antigravity: "https://antigravity.google",
};
export function readTools(): Tool[] {
  const one = (id: "git" | "gh" | "glab", name: string, kind: Tool["kind"]): Tool => ({
    id,
    name,
    kind,
    installed: hasProgram(id),
    install: INSTALL[id],
  });
  return [
    one("git", "Git", "git"),
    ...knownAgents().map(
      (a): Tool => ({
        id: a.id as ToolId,
        name: a.name,
        kind: "agent",
        installed: a.installed,
        install: INSTALL[a.id as ToolId],
      }),
    ),
    one("gh", "GitHub CLI", "host"),
    one("glab", "GitLab CLI", "host"),
  ];
}

/* On Windows a program that is running does not see what an installer adds to the PATH: read it again, so a tool installed
   now works without closing Forge. What only this process has stays. */
export function lookAgain(): Tool[] {
  if (process.platform === "win32") {
    const script =
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
    /* by its place: the PATH is what may be wrong */
    const shell = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const r = runSync([shell, "-NoProfile", "-NonInteractive", "-Command", script], { timeout: 10_000 });
    const now = r.out.trim();
    if (r.ok && now)
      process.env.PATH = [...new Set(`${process.env.PATH ?? ""};${now}`.split(";").filter(Boolean))].join(";");
  }
  return readTools();
}

/* forge tools [--json] */
export function toolsCli(args: string[]) {
  const tools = readTools();
  if (args.includes("--json")) return process.stdout.write(`${JSON.stringify(ok({ tools }))}\n`);
  for (const x of tools)
    process.stdout.write(
      x.installed ? `✔ ${x.name}\n` : `· ${t("tools.missing", { name: x.name, install: x.install })}\n`,
    );
}
