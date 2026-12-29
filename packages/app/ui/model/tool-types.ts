/* what the page also needs to know of tools.ts, without what only runs in Bun */
export type ToolId = "git" | "gh" | "glab" | "claude-code" | "codex" | "gemini" | "opencode" | "antigravity";
export type Tool = {
  id: ToolId;
  name: string;
  kind: "git" | "host" | "agent";
  installed: boolean;
  install: string; // the page that tells how to install it
};
