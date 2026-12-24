/* Where an intent is built: the project's repos its work units name, and those the approved plan asks for and that do not
   exist yet. These are made at the start of the construction, each with a first commit, and linked to the project. */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { ProjectError, slugify } from "../projects/projects.ts";
import { expand, localKey, originOf, readSettings, repoKey, tilde, writeSettings } from "../projects/settings.ts";
import { codeTip, folderState, needIdentity, pushTo, startRepo, topOf, trackedFiles } from "./build-git.ts";
import { suggestCommands } from "./checks.ts";
import { createThere, HOST_NAME } from "./hosts.ts";
import type { IntentView } from "./intents.ts";
import { fullPath } from "./plan-list.ts";
import { type BuildRepo, type PlanRepo, type RepoHost, unitsOf } from "./types.ts";
import { savedCommands } from "./units.ts";

export type Place = { key: string; name: string; dir: string; remote: string };
export class PlaceError extends ProjectError {
  constructor(
    public problem: string,
    message: string,
  ) {
    super("invalid", message);
  }
}

/* the repos to create: as the user chose when starting, or as the plan they approved says */
export const askedRepos = (i: IntentView): PlanRepo[] => i.construction?.repos ?? i.plan?.repos ?? [];
/* the plan does not say, and there is only one place it can be: the project's own folder */
export const impliedRepo = (i: IntentView, known: number): PlanRepo[] =>
  !known && !askedRepos(i).length ? [{ name: i.project, folder: "." }] : [];

/* the names of the repos a unit touches; the only one there is, when it does not say */
export const reposOfUnit = (repos: string[], all: { name: string }[]): string[] =>
  repos.length ? repos : all.length === 1 ? [all[0]!.name] : [];

/* what nobody wrote yet: a README and the like say nothing of how it is tested */
const isEmpty = (files: string[]) =>
  !files.some((f) => !/^(readme|license|licence|changelog|\.git|\.editorconfig|docs?\/)/i.test(f));

/* `given`: the repos as the user is choosing them now */
export async function placesOf(home: string, i: IntentView, given?: PlanRepo[]): Promise<BuildRepo[]> {
  const { repos, folder } = readSettings(home, i.project);
  const asked = given ?? [...askedRepos(i), ...impliedRepo(i, repos.length)];
  const names = [
    ...new Set(unitsOf(i).flatMap((u) => reposOfUnit(u.repos, [...repos, ...asked.filter((a) => !has(repos, a))]))),
  ];
  if (!names.length)
    throw new PlaceError(
      "which-repo",
      "the project has more than one repo and the work units do not say which they touch; say it in the plan",
    );
  const root = folder?.exists ? expand(folder.path) : null;
  const none = { prepare: "", test: "", checks: [] };
  const all = await Promise.all(
    names.map(async (name): Promise<BuildRepo> => {
      const base = {
        name,
        folder: null,
        host: null,
        files: [],
        out: [],
        confirmed: false,
        empty: false,
        commands: none,
      };
      const own = repos.find((r) => r.name === name);
      if (own) {
        const dir = own.found && own.path ? await topOf(expand(own.path)) : null;
        if (!dir) return { ...base, key: own.key, path: own.path ?? "", state: "missing" };
        /* asked for there, and it did not get there yet */
        const host = own.remote ? null : (asked.find((a) => a.name === name)?.host ?? null);
        return {
          ...base,
          key: own.key,
          path: tilde(dir),
          host,
          state: "ready",
          ...(await howItIs(home, i.project, own.key, dir)),
        };
      }
      const r = asked.find((x) => x.name === name);
      if (!r)
        throw new PlaceError("no-such-repo", `the plan names the repo "${name}", which is not in the project any more`);
      const full = fullPath(r.folder, root);
      if (!full) return { ...base, folder: r.folder, host: r.host ?? null, key: null, path: "", state: "nowhere" };
      const path = resolve(expand(full));
      const inProject = root && `${path}/`.startsWith(`${resolve(root)}/`);
      const at = reserved(home, path)
        ? { state: "cannot" as const, files: [], out: [] }
        : await folderState(path, inProject ? root : null);
      const as = { ...base, path: tilde(path), folder: r.folder, host: r.host ?? null, key: null };
      if (at.state !== "repo")
        return {
          ...as,
          state: at.state,
          files: at.files,
          out: at.out,
          empty: isEmpty(at.files),
          commands: at.state === "files" ? suggestCommands(path) : none,
        };
      return { ...as, state: "link", ...(await howItIs(home, i.project, keyFor(i.project, name, path), path)) };
    }),
  );
  /* one in the folder of another, which is not a repo yet */
  const at = (r: BuildRepo) => `${resolve(expand(r.path))}/`;
  return all.map((r, n) =>
    r.folder !== null &&
    r.path &&
    all.some((x, m) => m !== n && x.path && at(r).startsWith(at(x)) && (at(r) !== at(x) || m < n))
      ? { ...r, state: "inside", files: [], out: [] }
      : r,
  );
}
/* the user's whole home, what is above it and Forge's own folder: never a repo */
const reserved = (home: string, path: string) =>
  `${homedir()}/`.startsWith(path === "/" ? path : `${path}/`) || `${path}/`.startsWith(`${resolve(home)}/`);

const has = (repos: { name: string }[], a: PlanRepo) => repos.some((r) => r.name === a.name);
const keyFor = (project: string, name: string, path: string) => {
  const remote = originOf(path);
  return (remote && repoKey(remote)) || localKey(project, name);
};
async function howItIs(home: string, project: string, key: string, dir: string) {
  const saved = savedCommands(home, project, key);
  const empty = await codeTip(dir).then(
    async (tip) => isEmpty(await trackedFiles(dir, tip)),
    () => false,
  );
  return { commands: saved ?? suggestCommands(dir), confirmed: !!saved, empty };
}

export const placeIn = (home: string, project: string, r: BuildRepo): Place => {
  const own = readSettings(home, project).repos.find((x) => x.key === r.key || x.name === r.name)!;
  return { key: own.key, name: own.name, dir: expand(own.path!), remote: own.remote };
};

/* what keeps it from starting, said before anything is created */
export function problemOf(repos: BuildRepo[]): { code: string; message: string } | null {
  const missing = repos.find((r) => r.state === "missing");
  if (missing)
    return {
      code: "repo-folder",
      message: `the repo ${missing.name} has no folder on this machine; set it in the project's settings`,
    };
  const nowhere = repos.find((r) => r.state === "nowhere");
  if (nowhere) return { code: "no-folder", message: `say in which folder the repo ${nowhere.name} is created` };
  const cannot = repos.find((r) => r.state === "cannot");
  if (cannot)
    return {
      code: "cannot",
      message: `${cannot.path} cannot be a repo; choose a folder of its own for ${cannot.name}`,
    };
  const inside = repos.find((r) => r.state === "inside");
  return inside
    ? {
        code: "inside",
        message: `${inside.path} has another git repo in it or around it; choose another folder for the repo ${inside.name}`,
      }
    : null;
}

/* Makes what is missing and links it. Each step is skipped when it is already there, so that one that failed in the middle
   goes on from it. `say`: for the log. */
export async function prepareRepos(
  home: string,
  project: string,
  repos: BuildRepo[],
  say: (name: string, what: "created" | "linked" | "published") => void,
): Promise<Place[]> {
  const todo = repos.filter((r) => r.state !== "ready");
  if (todo.length) await needIdentity(homedir());
  for (const r of todo) {
    const path = expand(r.path);
    if (r.state !== "link") {
      await startRepo(path);
      say(r.name, "created");
    }
    /* linked before it is published: what is here holds, whatever happens there */
    link(home, project, r.name, path);
    if (r.state === "link") say(r.name, "linked");
  }
  for (const r of repos) {
    if (!r.host) continue;
    const path = expand(r.path);
    if (!originOf(path)) await publish(path, r.host, r.name);
    else if (r.state === "ready") continue;
    link(home, project, r.name, path);
    say(r.name, "published");
  }
  return repos.map((r) => placeIn(home, project, r));
}
async function publish(path: string, host: RepoHost, name: string) {
  await createThere(path, host, slugify(name) === name.toLowerCase() ? name : slugify(name));
  const failed = await pushTo(path, "main");
  if (failed)
    throw new ProjectError("invalid", `the repo is on ${HOST_NAME[host]}, but the push did not work: ${failed}`);
}
function link(home: string, project: string, name: string, path: string) {
  const { repos } = readSettings(home, project);
  const remote = originOf(path) ?? "";
  const known = repoKey(remote) ? remote : "";
  const had = repos.find((r) => r.name === name);
  if (had && (had.remote || !known)) return;
  const others = repos.filter((r) => r !== had).map(({ name, remote, key }) => ({ name, remote, key }));
  const key = had?.key ?? (known ? undefined : localKey(project, name));
  writeSettings(home, project, { repos: [...others, { name, remote: known, key, path }] });
}

/* the folder of each repo where an agent works: the unit's own, or one inside it for each of several */
export const folderIn = (root: string, name: string, several: boolean) => (several ? join(root, slugify(name)) : root);
export const worktreesIn = (root: string): string[] => {
  if (!existsSync(root)) return [];
  if (existsSync(join(root, ".git"))) return [root];
  return readdirSync(root, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? worktreesIn(join(root, basename(d.name))) : [],
  );
};
