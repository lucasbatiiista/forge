/* The requirements in a repo of the project (S22-S27, C38-C40): commits on the intent's branch that never touch the
   user's files, and what another machine sees before the commits get there. Only temporary repos. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cancelIntent, createIntent, getIntent, listIntents, startStage } from "../src/flow/intents.ts";
import { nextStep } from "../src/flow/next.ts";
import { decideDoc, readDoc, submitDoc } from "../src/flow/prd.ts";
import { closeInterview } from "../src/flow/rounds.ts";
import { decideOn } from "../src/flow/split.ts";
import { suggestedRepo } from "../src/projects/documents.ts";
import { readSettings, writeSettings } from "../src/projects/settings.ts";
import { PRD, SPEC } from "./prd-sample.ts";

const root = mkdtempSync(join(tmpdir(), "forge-repo-docs-"));
const P = "finannze";
const REMOTE = "https://github.com/someone/app-docs";
const KEY = "github.com/someone/app-docs";
const V2 = PRD.replace("It shows.", "It shows the total.");
const agent = { via: "claude-code" };
const ui = { via: "ui" };
const home = join(root, "home");
const home2 = join(root, "home2");
const bare = join(root, "bare.git");
const repo = join(root, "repo");
const repo2 = join(root, "repo2");

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
function git(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
}
const identity = (dir: string) => {
  git(dir, "config", "user.name", "Dev");
  git(dir, "config", "user.email", "dev@example.com");
};
const use = (h: string, path: string) => {
  writeSettings(h, P, { repos: [{ name: "app-docs", remote: REMOTE, path }], folder: path });
  writeSettings(h, P, { documents: { repo: "app-docs" } });
};
function writing(h = home): string {
  const ref = createIntent(h, P, { title: "See the month", profile: "feature", type: "feat" }, ui).intent.ref;
  startStage(h, P, ref, agent);
  closeInterview(h, P, ref, agent);
  startStage(h, P, ref, agent);
  return ref;
}
const submit = (ref: string, text: string, base: number, h = home) =>
  submitDoc(h, P, ref, "prd", { text, base }, agent);
const approve = (ref: string, version: number, h = home) => decideDoc(h, P, ref, "prd", { version }, ui);
const doc = (ref: string, h = home) => getIntent(h, P, ref).requirements!;
const branch = (ref: string) => `feat/${ref}/intent`;
const at = (ref: string) => `docs/intents/${ref}/prd.md`;
/* a commit made by hand on the intent's branch, from a folder of its own */
function byHand(dir: string, ref: string, text: string) {
  const w = join(root, "by-hand");
  git(dir, "worktree", "add", "-q", w, branch(ref));
  writeFileSync(join(w, at(ref)), text);
  git(w, "commit", "-qam", "by hand");
  git(dir, "worktree", "remove", w);
}
/* Forge's own sync, without the network: the other machine gets the same files, and its own paths */
function sync(from: string, to: string) {
  cpSync(join(from, "projects"), join(to, "projects"), { recursive: true });
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const h of [home, home2]) cpSync(join(import.meta.dir, "fixtures", "home"), h, { recursive: true });
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  identity(repo);
  writeFileSync(join(repo, "a.txt"), "one\n");
  writeFileSync(join(repo, "b.txt"), "one\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  git(root, "clone", "-q", "--bare", repo, bare);
  git(repo, "remote", "add", "origin", bare);
  git(repo, "fetch", "-q");
  use(home, repo);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("writing", () => {
  test("a version is a commit on the intent's branch, and nothing of the user's moves (C39)", () => {
    git(repo, "checkout", "-qb", "feat/mine");
    writeFileSync(join(repo, "mine.txt"), "x");
    git(repo, "add", "mine.txt");
    git(repo, "commit", "-qm", "mine");
    writeFileSync(join(repo, "a.txt"), "staged\n");
    git(repo, "add", "a.txt");
    writeFileSync(join(repo, "b.txt"), "not staged\n");
    writeFileSync(join(repo, "c.txt"), "untracked\n");
    const see = () => ({
      index: readFileSync(join(repo, ".git", "index")).toString("base64"),
      head: git(repo, "rev-parse", "HEAD"),
      on: git(repo, "symbolic-ref", "HEAD"),
      mine: git(repo, "rev-parse", "feat/mine"),
      files: ["a.txt", "b.txt", "c.txt", "mine.txt"].map((f) => readFileSync(join(repo, f), "utf8")),
      docs: existsSync(join(repo, "docs")),
    });
    const before = see();
    const ref = writing();
    submit(ref, PRD, 0);
    submit(ref, V2, 1);
    approve(ref, 2);
    expect(see()).toEqual(before);
    expect(git(repo, "status", "--porcelain").split("\n").sort()).toEqual(["?? c.txt", "M  a.txt", " M b.txt"].sort());

    /* from the default branch, not from the one the user is on */
    expect(git(repo, "rev-parse", `${branch(ref)}~2`)).toBe(git(repo, "rev-parse", "main"));
    expect(git(repo, "log", "-1", "--format=%an <%ae>", branch(ref))).toBe("Dev <dev@example.com>");
    expect(git(repo, "diff", "--name-only", "main", branch(ref))).toBe(at(ref));
    const d = doc(ref);
    expect(d).toMatchObject({
      version: 2,
      approved: { commit: git(repo, "rev-parse", branch(ref)) },
      location: { repo: KEY, name: "app-docs", branch: branch(ref), path: `docs/intents/${ref}` },
      missing: null,
    });
    expect(readDoc(home, P, ref, "prd", { version: 1 }).text).toBe(PRD);
    expect(readDoc(home, P, ref, "prd", { compare: 1 }).changes!.filter((c) => c.kind !== "same")).toHaveLength(2);
    /* no copy in Forge's folder, no push */
    const own = join(home, "projects", P, "work", ref);
    expect([existsSync(join(own, "prd.md")), existsSync(join(own, "versions"))]).toEqual([false, false]);
    expect(git(bare, "branch", "--list", branch(ref))).toBe("");
  });

  test("the repo's hooks do not run, and a GIT_DIR of someone else changes nothing", () => {
    for (const h of ["pre-commit", "post-commit", "reference-transaction"]) {
      const file = join(repo, ".git", "hooks", h);
      mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
      writeFileSync(file, `#!/bin/sh\ntouch ${join(root, "hook-ran")}\nexit 1\n`);
      chmodSync(file, 0o755);
    }
    const ref = writing();
    const other = join(root, "other");
    mkdirSync(other);
    git(other, "init", "-q");
    process.env.GIT_DIR = join(other, ".git");
    try {
      submit(ref, PRD, 0);
    } finally {
      delete process.env.GIT_DIR;
    }
    expect(existsSync(join(root, "hook-ran"))).toBe(false);
    expect(git(repo, "show", `${branch(ref)}:${at(ref)}`)).toBe(PRD.trim());
    expect(git(other, "for-each-ref")).toBe("");
  });

  test("refused, saying why, with nothing kept", () => {
    const ref = writing();
    /* the branch is open in a folder */
    git(repo, "checkout", "-qb", branch(ref));
    expect(() => submit(ref, PRD, 0)).toThrow(/checked out in .*repo/);
    git(repo, "checkout", "-q", "main");
    git(repo, "branch", "-qD", branch(ref));
    expect(getIntent(home, P, ref).requirements).toBeNull();
    /* the folder is already something else's */
    mkdirSync(join(repo, "docs", "intents", ref), { recursive: true });
    writeFileSync(join(repo, at(ref)), "other");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "other");
    git(repo, "push", "-q", "origin", "main");
    expect(() => submit(ref, PRD, 0)).toThrow("already has");
    /* the repo is not here: never written somewhere else instead */
    writeSettings(home, P, { repos: [{ name: "app-docs", remote: REMOTE, path: null }] });
    expect(() => submit(ref, PRD, 0)).toThrow("not on this machine");
    expect(getIntent(home, P, ref).requirements).toBeNull();
  });

  test("the setting is for the next intents: one with a version stays where it is", () => {
    writeSettings(home, P, { documents: null });
    const inForge = writing();
    submit(inForge, PRD, 0);
    writeSettings(home, P, { documents: { repo: KEY, path: "specs/{id}" } });
    submit(inForge, V2, 1);
    expect(doc(inForge).location).toBeNull();
    const ref = writing();
    submit(ref, PRD, 0);
    expect(doc(ref).location!.path).toBe(`specs/${ref.slice(0, 4)}`);
    writeSettings(home, P, { documents: null });
    submit(ref, V2, 1);
    expect(git(repo, "show", `${branch(ref)}:specs/${ref.slice(0, 4)}/prd.md`)).toBe(V2.trim());
  });
});

describe("changed by hand", () => {
  test("a commit on the branch is the next version, and drops the approval", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    approve(ref, 1);
    byHand(repo, ref, V2);
    expect(doc(ref)).toMatchObject({ version: 2, outside: true, approved: null });
    expect(readDoc(home, P, ref, "prd").text).toBe(V2);
    const tip = git(repo, "rev-parse", branch(ref));
    approve(ref, 2);
    /* that commit is the version: Forge makes no other */
    expect(git(repo, "rev-parse", branch(ref))).toBe(tip);
    expect(doc(ref)).toMatchObject({ version: 2, outside: false, approved: { commit: tip } });
    expect(readDoc(home, P, ref, "prd", { version: 1 }).text).toBe(PRD);
  });
  test("a deleted branch loses nothing: the next version goes on from the last", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    const first = git(repo, "rev-parse", branch(ref));
    git(repo, "branch", "-qD", branch(ref));
    expect(doc(ref)).toMatchObject({ version: 1, outside: false, missing: null });
    submit(ref, V2, 1);
    expect(git(repo, "rev-parse", `${branch(ref)}~1`)).toBe(first);
  });
  test("the Spec goes beside the requirements, on the same branch, and neither is lost with it", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    approve(ref, 1);
    decideOn(home, P, ref, { what: "level", level: "all" }, ui);
    startStage(home, P, ref, agent);
    /* a change of the setting is for the next intents */
    writeSettings(home, P, { documents: null });
    const input = { text: SPEC, base: 0, requirements: 1 };
    submitDoc(home, P, ref, "spec", input, agent);
    const tip = git(repo, "rev-parse", branch(ref));
    expect(git(repo, "show", `${tip}:docs/intents/${ref}/spec.md`)).toBe(SPEC.trim());
    expect(git(repo, "show", `${tip}:${at(ref)}`)).toBe(PRD.trim());
    expect(git(repo, "log", "-1", "--format=%s", tip)).toContain("spec of intent");
    decideOn(home, P, ref, { what: "spec", version: 1 }, ui);
    expect(getIntent(home, P, ref)).toMatchObject({ stage: { id: "plan" }, spec: { approved: { commit: tip } } });
    expect(doc(ref)).toMatchObject({ version: 1, outside: false, missing: null });

    git(repo, "branch", "-qD", branch(ref));
    expect(getIntent(home, P, ref)).toMatchObject({ stage: { id: "plan" }, requirements: { outside: false } });
    /* an older document written now still goes on from the newest commit */
    submit(ref, V2, 1);
    expect(git(repo, "rev-parse", `${branch(ref)}~1`)).toBe(tip);
    expect(git(repo, "show", `${branch(ref)}:docs/intents/${ref}/spec.md`)).toBe(SPEC.trim());
    expect(getIntent(home, P, ref)).toMatchObject({ stage: { id: "prd" }, spec: { outside: false, approved: null } });
  });
});

describe("another machine", () => {
  const second = () => {
    git(root, "clone", "-q", bare, repo2);
    identity(repo2);
    sync(home, home2);
    const paths = [{ name: "app-docs", remote: REMOTE, path: repo2 }];
    writeSettings(home2, P, { repos: paths, folder: repo2 });
  };

  test("the intent arrives before its commit: the text is missing, and the approval stays", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    second();
    const { machine } = doc(ref).versions[0]!;
    expect(doc(ref, home2)).toMatchObject({ version: 1, outside: false, missing: { why: "commit", machine } });
    expect(() => submit(ref, V2, 1, home2)).toThrow("Push that branch");
    expect(() => approve(ref, 1, home2)).toThrow("Push that branch");
    expect(() => readDoc(home2, P, ref, "prd")).toThrow("Push that branch");
    expect(nextStep(home2, P, ref, agent)).toMatchObject({ action: "stop" });
    expect(nextStep(home2, P, ref, agent).instructions).toContain(branch(ref));

    approve(ref, 1);
    sync(home, home2);
    expect(doc(ref, home2)).toMatchObject({ approved: { version: 1 }, missing: { why: "commit", machine } });
    expect(listIntents(home2, P).some((i) => i.ref === ref)).toBe(true);
    cancelIntent(home2, P, ref, ui);
    expect(doc(ref, home2).approved).not.toBeNull();

    /* pushed there and fetched here, with only the remote's branch */
    git(repo, "push", "-q", "origin", branch(ref));
    git(repo2, "fetch", "-q");
    expect(doc(ref, home2)).toMatchObject({ missing: null, outside: false, approved: { version: 1 } });
    expect(readDoc(home2, P, ref, "prd").text).toBe(PRD);
  });

  test("a repo with no folder here says that, not to push, and keeps the approval", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    expect(nextStep(home, P, ref, agent).action).toBe("ask_the_user");
    writeSettings(home, P, { repos: [{ name: "app-docs", remote: REMOTE, path: null }] });
    expect(doc(ref).missing).toMatchObject({ why: "repo" });
    expect(() => approve(ref, 1)).toThrow("project's settings");
    expect(nextStep(home, P, ref, agent).instructions).toContain("project's settings");
    writeSettings(home, P, { repos: [{ name: "app-docs", remote: REMOTE, path: repo }] });
    approve(ref, 1);
    /* the repo left the project by hand: other settings can still be saved */
    const file = join(home, "projects", P, "project.yaml");
    writeFileSync(file, "description: x\n");
    expect(writeSettings(home, P, { description: "Still saves" }).description).toBe("Still saves");
    expect(doc(ref)).toMatchObject({ missing: { why: "repo" }, approved: { version: 1 } });
  });

  test("a branch only behind is not a change, and a version goes on from the remote's", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    git(repo, "push", "-q", "origin", branch(ref));
    second();
    submit(ref, V2, 1);
    approve(ref, 2);
    sync(home, home2);
    /* the older text is there, the new commit is not */
    expect(doc(ref, home2)).toMatchObject({ version: 2, outside: false, approved: { version: 2 } });
    expect(doc(ref, home2).missing).not.toBeNull();
    git(repo, "push", "-q", "origin", branch(ref));
    git(repo2, "branch", "-q", branch(ref), `origin/${branch(ref)}`);
    git(repo2, "fetch", "-q");
    /* here the local branch is behind its remote, which has the version */
    expect(doc(ref, home2)).toMatchObject({ outside: false, missing: null, approved: { version: 2 } });
    submit(ref, PRD, 2, home2);
    expect(git(repo2, "rev-parse", `${branch(ref)}~1`)).toBe(git(repo, "rev-parse", branch(ref)));
  });

  test("two ways, here and on the remote: refused until they are joined", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    git(repo, "push", "-q", "origin", branch(ref));
    second();
    git(repo2, "branch", "-q", branch(ref), `origin/${branch(ref)}`);
    byHand(repo2, ref, `${PRD}\nmore\n`);
    git(repo2, "push", "-q", "origin", branch(ref));
    submit(ref, V2, 1);
    git(repo, "fetch", "-q");
    expect(() => submit(ref, PRD, 2)).toThrow("went two ways");
    expect(doc(ref)).toMatchObject({ version: 2, outside: false });
  });
});

describe("numbers and the setting", () => {
  test("the next number also looks at the repo's folders and branches", () => {
    mkdirSync(join(repo, "docs", "intents", "0040-old"), { recursive: true });
    writeFileSync(join(repo, "docs", "intents", "0040-old", "prd.md"), "x");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "old");
    git(repo, "push", "-q", "origin", "main");
    const make = () => createIntent(home, P, { title: "One" }, ui).intent.id;
    expect(make()).toBe("0041");
    git(repo, "branch", "fix/0050-elsewhere/intent");
    expect(make()).toBe("0051");
    writeSettings(home, P, { repos: [{ name: "app-docs", remote: REMOTE, path: null }] });
    expect(make()).toBe("0052");
  });

  test("kept in config.yaml, checked, with the other keys", () => {
    const file = join(home, "projects", P, "config.yaml");
    writeFileSync(file, "sync: index\nintents:\n  other: 1\nmine: true\n");
    const set = (documents: unknown) => writeSettings(home, P, { documents }).documents;
    expect(set({ repo: KEY, path: "specs/{id}/" })).toEqual({ repo: KEY, path: "specs/{id}" });
    expect(Bun.YAML.parse(readFileSync(file, "utf8"))).toMatchObject({
      sync: "index",
      mine: true,
      intents: { other: 1, documents: { repo: KEY } },
    });
    expect(readFileSync(file, "utf8")).toMatch(/^sync: "?index"?$/m);
    for (const path of ["../{id}", "/abs/{id}", "docs", "a/.git/{id}", "{id}/{id}", "{id}-{x}"])
      expect(() => set({ repo: KEY, path })).toThrow("the folder");
    expect(() => set({ repo: "nope" })).toThrow("not one of the project's repos");
    expect(() => writeSettings(home, P, { repos: [] })).toThrow("choose another place");
    expect(set(null)).toBeNull();
    expect(Bun.YAML.parse(readFileSync(file, "utf8"))).toMatchObject({ intents: { other: 1 } });
    expect(readSettings(home, P).documents).toBeNull();
  });

  test("suggests the only repo, or the one for documents", () => {
    expect(suggestedRepo([{ name: "app" }])!.name).toBe("app");
    expect(suggestedRepo([{ name: "app" }, { name: "app-docs" }])!.name).toBe("app-docs");
    expect(suggestedRepo([{ name: "api" }, { name: "web" }])).toBeNull();
  });

  test("a location from a synced file that could reach git as something else is refused", () => {
    const ref = writing();
    submit(ref, PRD, 0);
    const file = join(home, "projects", P, "work", ref, "intent.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace(`docs/intents/${ref}`, "../../x"));
    expect(getIntent(home, P, ref).invalid).toContain("location");
  });

  test("in the terminal", () => {
    const run = (...args: string[]) =>
      Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "intent", "location", ...args], {
        env: { ...env, FORGE_HOME: home },
      });
    const json = (...args: string[]) => JSON.parse(run("--project", P, "--json", ...args).stdout.toString()).data;
    expect(json()).toEqual({ documents: { repo: KEY, path: "docs/intents/{id}-{slug}" } });
    expect(json("--default")).toEqual({ documents: null });
    expect(json("--repo", "app-docs", "--path", "s/{id}")).toEqual({ documents: { repo: KEY, path: "s/{id}" } });
    expect(run("--project", P, "--default", "--repo", "x").exitCode).toBe(2);
  });
});
