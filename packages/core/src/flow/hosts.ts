/* GitHub and GitLab through the user's own `gh` and `glab`, for what the construction and the closing do there: a private
   repo, and the merge or pull request of an intent. Forge asks for no token. Each of these is done by an act of the user. */
import { ProjectError } from "../projects/projects.ts";
import { repoKey } from "../projects/settings.ts";
import { gitEnv } from "./repo-docs.ts";
import type { RepoHost } from "./types.ts";

const TOOL = { github: "gh", gitlab: "glab" } as const;
const LIMIT_MS = 60_000;
export const HOST_NAME = { github: "GitHub", gitlab: "GitLab" } as const;

async function tool(cwd: string, host: RepoHost, args: string[], input?: string) {
  const cmd = Bun.which(TOOL[host], { PATH: process.env.PATH ?? "" });
  if (!cmd)
    throw new ProjectError("invalid", `${HOST_NAME[host]} needs ${TOOL[host]}, which is not installed on this machine`);
  const p = Bun.spawn([cmd, ...args], {
    cwd,
    env: { ...gitEnv(), GH_PROMPT_DISABLED: "1", NO_PROMPT: "1", NO_COLOR: "1" },
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
    timeout: LIMIT_MS,
  });
  const [out, why] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { ok: (await p.exited) === 0, out: out.trim(), why: (why.trim() || out.trim()).slice(-600) };
}
async function must(cwd: string, host: RepoHost, args: string[], input?: string) {
  const r = await tool(cwd, host, args, input);
  if (!r.ok) throw new ProjectError("invalid", `${TOOL[host]} did not work: ${r.why || "it did not say why"}`);
  return r.out;
}

/* where a remote is, when it is one of the two: an own GitLab says so in its name */
export function hostOf(remote: string): RepoHost | null {
  const site = repoKey(remote)?.split("/")[0] ?? "";
  if (/(^|\.)github\./.test(site)) return "github";
  return /(^|\.)gitlab\./.test(site) ? "gitlab" : null;
}
const seen = new Map<string, { at: number; ok: boolean }>();
/* the user is signed in there with the tool; asked again only after a while */
export async function canUse(host: RepoHost, remote = ""): Promise<boolean> {
  const site = repoKey(remote)?.split("/")[0] ?? `${host}.com`;
  const key = `${site} ${process.env.PATH}`;
  const had = seen.get(key);
  if (had && performance.now() - had.at < 60_000) return had.ok;
  const ok = await tool("/", host, ["auth", "status", "--hostname", site]).then(
    (r) => r.ok,
    () => false,
  );
  seen.set(key, { at: performance.now(), ok });
  return ok;
}

/* A private repo under the user's account, as the remote of this one. The branch goes up right after. */
export async function createThere(dir: string, host: RepoHost, name: string): Promise<void> {
  if (host === "github")
    await must(dir, host, ["repo", "create", name, "--private", "--source", dir, "--remote", "origin"]);
  else
    await must(dir, host, ["repo", "create", name, "--private", "--remoteName", "origin", "--defaultBranch", "main"]);
}

export type Request = { url: string; state: "open" | "merged" | "closed" };
/* the repo as each tool names it, whatever the way its remote is written */
const at = (host: RepoHost, remote: string) => {
  const key = repoKey(remote)!;
  return host === "github" ? key : `https://${key}`;
};
const urlIn = (text: string) => /https?:\/\/\S+/.exec(text)?.[0] ?? "";

export async function openRequest(
  dir: string,
  remote: string,
  r: { from: string; into: string; title: string; text: string },
): Promise<string> {
  const host = hostOf(remote)!;
  const has = await requestOf(dir, remote, r.from);
  if (has?.state === "open") return has.url;
  const out =
    host === "github"
      ? await must(
          dir,
          host,
          [
            "pr",
            "create",
            "-R",
            at(host, remote),
            "--base",
            r.into,
            "--head",
            r.from,
            "--title",
            r.title,
            "--body-file",
            "-",
          ],
          r.text,
        )
      : await must(dir, host, [
          ...[
            "mr",
            "create",
            "-R",
            at(host, remote),
            "--target-branch",
            r.into,
            "--source-branch",
            r.from,
            "--title",
            r.title,
          ],
          ...["--description", r.text, "--yes"],
        ]);
  const url = urlIn(out) || (await requestOf(dir, remote, r.from))?.url;
  if (!url) throw new ProjectError("invalid", `${TOOL[host]} did not say where it opened the merge request`);
  return url;
}

/* by its branch, or by its address */
export async function requestOf(dir: string, remote: string, which: string): Promise<Request | null> {
  const host = hostOf(remote)!;
  const args =
    host === "github"
      ? ["pr", "view", which, "-R", at(host, remote), "--json", "url,state"]
      : ["mr", "view", /\/merge_requests\/(\d+)/.exec(which)?.[1] ?? which, "-R", at(host, remote), "--output", "json"];
  const r = await tool(dir, host, args);
  if (!r.ok) return null;
  try {
    const v = JSON.parse(r.out) as { url?: string; web_url?: string; state?: string };
    const state = String(v.state).toLowerCase();
    return {
      url: v.url ?? v.web_url ?? "",
      state: state === "merged" ? "merged" : state.startsWith("open") ? "open" : "closed",
    };
  } catch {
    return null;
  }
}
/* only what was read: another commit on the branch is refused there */
export async function mergeRequest(dir: string, remote: string, url: string, head: string): Promise<void> {
  const host = hostOf(remote)!;
  if (host === "github") await must(dir, host, ["pr", "merge", url, "--merge", "--match-head-commit", head]);
  else
    await must(dir, host, [
      ...["mr", "merge", /\/merge_requests\/(\d+)/.exec(url)?.[1] ?? url, "-R", at(host, remote), "--sha", head],
      ...["--auto-merge=false", "--yes"],
    ]);
}
