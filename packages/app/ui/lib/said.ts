/* What the engine says when it refuses something, in the language of the interface. */
import { t } from "@/model/i18n";

const WORDS: Record<string, string> = {
  "a task needs a title or a description": "tk.err.title",
  "the removed column has tasks: say where they go": "tk.err.moveTo",
  "unknown column": "tk.err.column",
  "the due date is YYYY-MM-DD": "tk.err.due",
  "a note with this name already exists here": "nt.err.exists",
  "a folder with this name already exists here": "nt.err.exists",
  "something with this name already exists there": "nt.err.exists",
  "a folder cannot go inside itself": "nt.err.inside",
  "a waiting project needs waiting_on": "prj.needWaiting",
  "the project needs a name": "prj.needName",
  "the data is already in this folder": "df.err.same",
  "the new folder and the current one cannot be inside each other": "df.err.inside",
  "Windows and WSL cannot share one folder of data: turn sync on in both to have the same data": "df.err.system",
  "an agent is working or a terminal is open: try again when that ends": "df.err.agent",
  "the sync is still running: try again when it ends": "df.err.sync",
  "something is still being saved: try again when it ends": "df.err.saving",
  "the data of Forge is being moved or cleared: try again in a moment": "df.err.moving",
  "the folder .git of the sync is in use: nothing was deleted": "cd.err.sync",
  "the keychain did not let go of the AI key: nothing was deleted": "cd.err.key",
  "a construction still has its folder in local/worktrees: finish or stop it first": "df.err.build",
};
const SENTENCES: [RegExp, (m: RegExpExecArray) => string][] = [
  /* writing the requirements in a repo */
  [
    /^the branch (.*) is checked out in (.*); switch/,
    ([, branch, folder]) => t("rq.err.open", { branch: branch!, folder: folder! }),
  ],
  [/^the branch (.*) of (.*) went two ways/, ([, branch, repo]) => t("rq.err.ways", { branch: branch!, repo: repo! })],
  [
    /^the branch (.*) of (.*) could not move/,
    ([, branch, repo]) => t("rq.err.moved", { branch: branch!, repo: repo! }),
  ],
  [/^"(.*)" is not a git remote/, ([, v]) => t("ps.err.remote", { v: v! })],
  [/^(.*) is not a folder on this machine$/, ([, v]) => t("ps.err.folder", { v: v! })],
  [/^(.*) is listed twice$/, ([, v]) => t("ps.err.twice", { v: v! })],
  [/^a project with id "(.*)" already exists$/, ([, v]) => t("ps.err.idExists", { v: v! })],
  [/^id must use lowercase/, () => t("ps.err.idFormat")],
  [/^the folder (is a path inside|needs \{id\})/, () => t("ps.err.docsPath", { id: "{id}", slug: "{slug}" })],
  [/^the requirements of this project go to (.*); choose another/, ([, v]) => t("ps.err.docsInUse", { v: v! })],
  [/^use a full path/, () => t("ps.err.full")],
  [/^(.*) already has other files$/, ([, v]) => t("df.err.taken", { v: v! })],
  [
    /^the folder with your data, (.*), is not there: connect its disk, or correct (.*)$/,
    ([, folder, file]) => t("df.err.gone", { folder: folder!, file: file! }),
  ],
  [/^there are changes in no commit in: (.*)$/, ([, list]) => t("cd.err.unsaved", { list: list! })],
  [/meanwhile: try again$/, () => t("df.err.changed")],
];

export function said(action: string, code: string, message: string): string {
  if (WORDS[message]) return t(WORDS[message]);
  for (const [like, as] of SENTENCES) {
    const m = like.exec(message);
    if (m) return as(m);
  }
  const area = action.split(".")[0];
  if (area === "project" && code === "stale") return t("prj.stale");
  if (area === "note" || area === "file") {
    if (code === "exists") return t("nt.err.exists");
    if (message.includes("inside itself")) return t("nt.err.inside");
    if (code === "invalid" && (area === "note" || message.startsWith("a name"))) return t("nt.err.name");
  }
  return message || t("prj.failed");
}
