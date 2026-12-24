/* A project's settings, split by where each fact belongs (D104, D167, D185):
   - projects/<id>/project.yaml  description and repos (by remote; one that has none, or had none when it was created,
                                 by a key of its own: local/<project>/<name>), syncs with the project;
   - projects/<id>/config.yaml   sync level (full | index | none), per project, never global; where the requirements of
                                 its intents go (intents.documents), when not in ~/.forge; how long its summary holds
                                 (summary.ttl_minutes) and which documents another agent reviews (intents.review),
                                 when not as the general settings say;
   - local/machine.toml          this machine's folder for the project and where each repo is cloned (never syncs).
   Other keys in these files are kept as they are. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { reviewIn, reviewWith, setOnly } from "../flow/review-settings.ts";
import type { ReviewOwn } from "../flow/types.ts";
import { writeTomlSection } from "../profile/profile.ts";
import { logActivity } from "./activity.ts";
import { DOCUMENTS_PATH, type Documents } from "./documents.ts";
import { ProjectError, pulseFile, slugify } from "./projects.ts";
import { checkTtl, ttlIn } from "./summary-ttl.ts";

export const SYNC_LEVELS = ["full", "index", "none"] as const;
export type SyncLevel = (typeof SYNC_LEVELS)[number];

/* `remote`: empty in one that lives only on the user's machines. `key`: written down when the remote does not give it, and
   from then on it stays, also if the repo gains a remote: what is kept by repo is found by it. */
export type RepoRef = { name: string; remote: string; key?: string };
export type RepoView = RepoRef & { key: string; path: string | null; found: boolean };
export type Settings = {
  description: string;
  repos: RepoView[];
  folder: { path: string; exists: boolean } | null;
  sync: SyncLevel;
  documents: Documents | null; // where new intents keep their requirements; null: in ~/.forge
  summaryTtl: number | null; // minutes; null: the general setting
  review: ReviewOwn; // of the intents' documents by another agent; null: the general setting
};

const DESCRIPTION_MAX = 500;
const REPOS_MAX = 30;

/* A remote's identity, whatever the transport: git@github.com:a/b.git, https://github.com/a/b, ssh://git@host:22/a/b
   all become host/owner/repo (the same key the Memory uses for repo scopes). */
export function repoKey(remote: string): string | null {
  const r = remote.trim();
  const scp = /^[\w.-]+@([\w.-]+):(.+?)(?:\.git)?\/?$/.exec(r);
  if (scp) return `${scp[1]}/${scp[2]}`.toLowerCase();
  try {
    const u = new URL(r);
    const path = u.pathname
      .replace(/^\/+/, "")
      .replace(/\.git\/?$/, "")
      .replace(/\/$/, "");
    if (!u.hostname || !path.includes("/")) return null;
    return `${u.hostname}/${path}`.toLowerCase();
  } catch {
    return null;
  }
}

const LOCAL_KEY = /^local\/[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/;
export const localKey = (project: string, name: string) => `local/${project}/${slugify(name)}`;
const keyIn = (r: Record<string, unknown>): string | null =>
  typeof r.key === "string" && LOCAL_KEY.test(r.key) ? r.key : typeof r.remote === "string" ? repoKey(r.remote) : null;

export const expand = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
export const tilde = (p: string) =>
  p === homedir() ? "~" : p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p;
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function projectDir(home: string, id: string): string {
  const file = pulseFile(home, id); // validates the id
  if (!existsSync(file)) throw new ProjectError("not-found", `no project "${id}"`);
  return join(home, "projects", id);
}

function readYaml(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try {
    const v = Bun.YAML.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    throw new ProjectError("invalid", `${basename(file)} is not valid YAML; fix it by hand first`);
  }
}
const writeYaml = (file: string, data: Record<string, unknown>) =>
  writeFileSync(file, `${Bun.YAML.stringify(data, null, 2)}\n`);

type Machine = { projects?: Record<string, { folder?: unknown }>; repos?: Record<string, unknown> };
const machineFile = (home: string) => join(home, "local", "machine.toml");
function readMachine(home: string): Machine {
  const file = machineFile(home);
  if (!existsSync(file)) return {};
  try {
    return Bun.TOML.parse(readFileSync(file, "utf8")) as Machine;
  } catch {
    return {};
  }
}
const tomlString = (s: string) => JSON.stringify(s);

export function readSettings(home: string, id: string): Settings {
  const dir = projectDir(home, id);
  const project = readYaml(join(dir, "project.yaml"));
  const config = readYaml(join(dir, "config.yaml"));
  const machine = readMachine(home);
  const map = machine.repos ?? {};
  const repos = (Array.isArray(project.repos) ? project.repos : []).flatMap((r): RepoView[] => {
    if (!r || typeof r !== "object") return [];
    const { name, remote } = r as Record<string, unknown>;
    const key = keyIn(r as Record<string, unknown>);
    if (!key) return [];
    const path = typeof map[key] === "string" ? (map[key] as string) : null;
    return [
      {
        name: typeof name === "string" && name ? name : key.split("/").pop()!,
        remote: typeof remote === "string" ? remote : "",
        key,
        path,
        found: !!path && isDir(expand(path)),
      },
    ];
  });
  const folder = machine.projects?.[id]?.folder;
  const sync = SYNC_LEVELS.includes(config.sync as SyncLevel) ? (config.sync as SyncLevel) : "full";
  return {
    description: typeof project.description === "string" ? project.description : "",
    repos,
    folder: typeof folder === "string" && folder ? { path: folder, exists: isDir(expand(folder)) } : null,
    sync,
    documents: documentsIn(config),
    summaryTtl: ttlIn(section(config.summary)),
    review: reviewIn(section(config.intents).review),
  };
}

const section = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};

function documentsIn(config: Record<string, unknown>): Documents | null {
  const d = section(section(config.intents).documents);
  if (typeof d.repo !== "string" || !d.repo) return null;
  try {
    return { repo: d.repo, path: checkTemplate(d.path) };
  } catch {
    return { repo: d.repo, path: DOCUMENTS_PATH }; // changed by hand into something that cannot be used
  }
}

/* a folder inside the repo, with the intent's number: two intents never share one */
function checkTemplate(v: unknown): string {
  if (v === undefined || v === null || v === "") return DOCUMENTS_PATH;
  const path = typeof v === "string" ? v.trim().replace(/\/+$/, "") : "";
  const bad = path.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git");
  if (bad || path.length > 200 || !/^[\p{L}\p{N} ._/{}-]+$/u.test(path))
    throw new ProjectError("invalid", `the folder is a path inside the repo, like ${DOCUMENTS_PATH}`);
  if (path.split("{id}").length !== 2 || /[{}]/.test(path.replace("{id}", "").replaceAll("{slug}", "")))
    throw new ProjectError("invalid", "the folder needs {id} once, the intent's number, and can have {slug}, its name");
  return path;
}

/** A project's description is required (it is its line in the list) and short. */
export function checkDescription(value: unknown): string {
  if (value === undefined || value === null) throw new ProjectError("invalid", "the description is required");
  if (typeof value !== "string" || value.length > DESCRIPTION_MAX)
    throw new ProjectError("invalid", `the description takes up to ${DESCRIPTION_MAX} characters`);
  const description = value.trim();
  if (!description) throw new ProjectError("invalid", "the description is required");
  return description;
}

export type SettingsInput = {
  description?: unknown;
  repos?: unknown;
  folder?: unknown;
  sync?: unknown;
  documents?: unknown;
  summaryTtl?: unknown;
  review?: unknown;
};

/* Validate everything first, then write; a refused input writes nothing. */
export function writeSettings(
  home: string,
  id: string,
  input: SettingsInput,
  agents: string[] = [], // that can review
): Settings {
  const dir = projectDir(home, id);
  const plan: (() => void)[] = [];

  if (input.description !== undefined) {
    const description = checkDescription(input.description);
    plan.push(() => {
      const file = join(dir, "project.yaml");
      const data = readYaml(file);
      data.description = description;
      writeYaml(file, data);
    });
  }

  const current = readSettings(home, id);
  let documents = current.documents;
  if (input.documents !== undefined) {
    const d = section(input.documents);
    const wanted = d.repo;
    if (input.documents !== null && (typeof wanted !== "string" || !wanted))
      throw new ProjectError("invalid", "say which of the project's repos, or null to keep the requirements in Forge");
    documents = input.documents === null ? null : { repo: wanted as string, path: checkTemplate(d.path) };
  }

  let paths: Record<string, string | null | undefined> | null = null;
  if (input.repos !== undefined) {
    if (!Array.isArray(input.repos) || input.repos.length > REPOS_MAX)
      throw new ProjectError("invalid", `up to ${REPOS_MAX} repos`);
    const seen = new Set<string>();
    paths = {};
    const repos: RepoRef[] = input.repos.map((r) => {
      const { name, remote, path } = (r ?? {}) as Record<string, unknown>;
      const own = keyIn((r ?? {}) as Record<string, unknown>);
      const local = !!own && LOCAL_KEY.test(own);
      if (!(local && !remote) && (typeof remote !== "string" || !remoteOk(remote)))
        throw new ProjectError(
          "invalid",
          `"${String(remote ?? "")}" is not a git remote (e.g. git@github.com:you/repo.git or https://github.com/you/repo)`,
        );
      const key = own!;
      if (seen.has(key)) throw new ProjectError("invalid", `${key} is listed twice`);
      seen.add(key);
      const clean = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : key.split("/").pop()!;
      paths![key] = path === undefined ? undefined : checkPath(path, "repo");
      const at = typeof remote === "string" ? remote.trim() : "";
      return { name: clean, ...(at ? { remote: at } : {}), ...(local ? { key } : {}) } as RepoRef;
    });
    plan.push(() => {
      const file = join(dir, "project.yaml");
      const data = readYaml(file);
      if (repos.length) data.repos = repos;
      else delete data.repos;
      writeYaml(file, data);
    });
  }

  /* checked against the repos as they will be, and only when one of the two changes */
  if (documents && (input.documents !== undefined || input.repos !== undefined)) {
    const { repo } = documents;
    const list = input.repos === undefined ? current.repos : (input.repos as RepoRef[]);
    const hit = list.find((r) => keyIn(r) === repo.toLowerCase() || r.name === repo);
    if (!hit)
      throw new ProjectError(
        "invalid",
        input.documents === undefined
          ? `the requirements of this project go to ${repo}; choose another place for them before removing it`
          : `"${repo}" is not one of the project's repos`,
      );
    documents = { ...documents, repo: keyIn(hit)! };
  }
  if (input.documents !== undefined) {
    const where = documents;
    plan.push(() => {
      const file = join(dir, "config.yaml");
      const data = readYaml(file);
      const intents = section(data.intents);
      if (where) intents.documents = where;
      else delete intents.documents;
      if (Object.keys(intents).length) data.intents = intents;
      else delete data.intents;
      if (Object.keys(data).length || existsSync(file)) writeYaml(file, data);
    });
  }

  if (input.review !== undefined) {
    const review = setOnly(
      reviewWith(current.review, input.review ?? { spec: null, requirements: null, agent: null }, agents),
    );
    plan.push(() => {
      const file = join(dir, "config.yaml");
      const data = readYaml(file);
      const intents = section(data.intents);
      if (Object.keys(review).length) intents.review = review;
      else delete intents.review;
      if (Object.keys(intents).length) data.intents = intents;
      else delete data.intents;
      if (Object.keys(data).length || existsSync(file)) writeYaml(file, data);
    });
  }

  if (input.summaryTtl !== undefined) {
    const ttl = input.summaryTtl === null ? null : checkTtl(input.summaryTtl);
    plan.push(() => {
      const file = join(dir, "config.yaml");
      const data = readYaml(file);
      const summary = section(data.summary);
      if (ttl === null) delete summary.ttl_minutes;
      else summary.ttl_minutes = ttl;
      if (Object.keys(summary).length) data.summary = summary;
      else delete data.summary;
      if (Object.keys(data).length || existsSync(file)) writeYaml(file, data);
    });
  }

  let folder: string | null | undefined;
  if (input.folder !== undefined) folder = checkPath(input.folder, "folder");

  if (input.sync !== undefined) {
    if (!SYNC_LEVELS.includes(input.sync as SyncLevel))
      throw new ProjectError("invalid", "sync is full, index or none");
    const sync = input.sync as SyncLevel;
    plan.push(() => {
      const file = join(dir, "config.yaml");
      const data = readYaml(file);
      if (sync === "full") delete data.sync;
      else data.sync = sync;
      if (Object.keys(data).length || existsSync(file)) writeYaml(file, data);
    });
  }

  if (folder !== undefined || paths) {
    plan.push(() => {
      const file = machineFile(home);
      if (folder !== undefined)
        writeTomlSection(file, `projects.${id}`, folder ? `folder = ${tomlString(folder)}` : "");
      if (paths) {
        const map = { ...(readMachine(home).repos ?? {}) } as Record<string, unknown>;
        for (const [k, v] of Object.entries(paths)) {
          if (v === undefined) continue; // path not sent: keep this machine's mapping
          if (v) map[k] = v;
          else delete map[k];
        }
        const body = Object.entries(map)
          .filter(([, v]) => typeof v === "string")
          .map(([k, v]) => `${tomlString(k)} = ${tomlString(v as string)}`)
          .join("\n");
        writeTomlSection(file, "repos", body);
      }
    });
  }

  mkdirSync(join(home, "local"), { recursive: true });
  const was = readSettings(home, id);
  for (const step of plan) step();
  const now = readSettings(home, id);
  if (JSON.stringify(now) !== JSON.stringify(was)) {
    const fields = (Object.keys(now) as (keyof Settings)[]).filter(
      (k) => JSON.stringify(now[k]) !== JSON.stringify(was[k]),
    );
    logActivity(home, id, { kind: "project.settings", fields });
  }
  return now;
}

const remoteOk = (r: string) => r.trim().length <= 300 && !!repoKey(r);

/* A local path from the page: empty clears it; otherwise absolute (or ~/…), and it must be a folder that exists.
   Stored with ~ so the file reads the same on any account. */
function checkPath(p: unknown, what: "folder" | "repo"): string | null {
  if (p === null || p === "") return null;
  if (typeof p !== "string" || p.length > 1000) throw new ProjectError("invalid", `invalid ${what} path`);
  const full = expand(p.trim());
  if (!isAbsolute(full)) throw new ProjectError("invalid", `use a full path, like ~/projects/forge`);
  if (!isDir(full)) throw new ProjectError("invalid", `${tilde(resolve(full))} is not a folder on this machine`);
  return tilde(resolve(full));
}

/* Git repos inside a folder (the folder itself, its children, and the container layout <repo>/main, D108), with
   their origin remote, or none (then by a key of `project`). Two levels deep at most, hidden folders and node_modules skipped. */
export function detectRepos(folder: unknown, project: string): (RepoRef & { key: string; path: string })[] {
  const root = checkPath(folder, "folder");
  if (!root) return [];
  const found: (RepoRef & { key: string; path: string })[] = [];
  const seen = new Set<string>();
  const visit = (dir: string, depth: number) => {
    if (existsSync(join(dir, ".git"))) {
      const name = basename(dir) === "main" ? basename(resolve(dir, "..")) : basename(dir);
      const remote = originOf(dir) ?? "";
      const key = (remote && repoKey(remote)) || localKey(project, name);
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ name, remote: repoKey(remote) ? remote : "", key, path: tilde(dir) });
      }
      return;
    }
    if (depth >= 2) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries.sort()) {
      if (e.startsWith(".") || e === "node_modules") continue;
      const p = join(dir, e);
      if (isDir(p)) visit(p, depth + 1);
    }
  };
  visit(expand(root), 0);
  return found.slice(0, REPOS_MAX);
}

export function originOf(dir: string): string | null {
  const r = Bun.spawnSync(["git", "-C", dir, "remote", "get-url", "origin"], { stdout: "pipe", stderr: "ignore" });
  const out = r.stdout.toString().trim();
  return r.exitCode === 0 && out ? out : null;
}

/* What the list shows of a project without opening it. */
export function settingsSummary(home: string, id: string): { description: string; repoCount: number; sync: SyncLevel } {
  try {
    const s = readSettings(home, id);
    return { description: s.description, repoCount: s.repos.length, sync: s.sync };
  } catch {
    return { description: "", repoCount: 0, sync: "full" };
  }
}
