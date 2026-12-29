/* The link of an issue, on github.com, gitlab.com or a company's own server. Its format tells which tool reads it.
   No node imports: the page checks a pasted link with it too. */
import type { IssueSource } from "./intents.ts";

export type IssueLink = { kind: IssueSource; host: string; repo: string; number: number; url: string };

const SEGMENT = "[A-Za-z0-9_.][\\w.-]*";
const GITHUB_RE = new RegExp(`^/(${SEGMENT}/${SEGMENT})/issues/(\\d{1,10})/?$`);
const GITLAB_RE = new RegExp(`^/(${SEGMENT}(?:/${SEGMENT})+)/-/(?:issues|work_items)/(\\d{1,10})/?$`);

export function issueLink(link: string): IssueLink | null {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.host.toLowerCase();
  const lab = GITLAB_RE.exec(u.pathname);
  const m = lab ?? GITHUB_RE.exec(u.pathname);
  if (!m || host === (lab ? "github.com" : "gitlab.com")) return null;
  const number = Number(m[2]);
  const base = `https://${host}/${m[1]}`;
  return {
    kind: lab ? "gitlab" : "github",
    host,
    repo: m[1]!,
    number,
    url: lab ? `${base}/-/issues/${number}` : `${base}/issues/${number}`,
  };
}
