/* `forge status` and `forge intent …` (Spec section 8): the same core functions as the page and the MCP server.
   Text of any length comes from a file (`--idea-file f`, `-` for stdin), never from an argument (D92). */
import { readFileSync } from "node:fs";
import { EXIT, fail, ok, t } from "@forge/shared";
import { projectArea } from "../projects/areas.ts";
import { forgeHome, readProjects } from "../projects/home.ts";
import { ProjectError } from "../projects/projects.ts";
import { readSettings, writeSettings } from "../projects/settings.ts";
import { agentRun } from "./agents.ts";
import { closeBuild } from "./build.ts";
import { deleteIntent, restoreIntent } from "./delete.ts";
import { phasesOf } from "./graph.ts";
import {
  type Actor,
  cancelIntent,
  childrenOf,
  findIntent,
  getIntent,
  type IntentView,
  intentHistory,
  isObject,
  isStalled,
  listIntents,
  listIntentsAcross,
  proposeProfile,
  reopenIntent,
  startIntent,
} from "./intents.ts";
import { listIssues } from "./issues.ts";
import { nextStep } from "./next.ts";
import { proposePlan } from "./plan.ts";
import { uncovered } from "./plan-list.ts";
import { DocError, readCriteria, readDoc, submitDoc } from "./prd.ts";
import { problemText } from "./prd-text.ts";
import { answerQuestions, askQuestions, closeInterview, readInterview, recordFacts } from "./rounds.ts";
import { type AnyDecision, decideOn, proposeSplit, setRelations } from "./split.ts";
import { type DocKind, stageKey } from "./types.ts";

const CLI: Actor = { via: "cli" };

export const print = (s: string) => process.stdout.write(`${s}\n`);

export function stop(json: boolean, exit: number, code: string, message: string): never {
  if (json) print(JSON.stringify(fail(code, message, exit === EXIT.usage ? t("err.seeHelp") : undefined)));
  else process.stderr.write(`forge: ${message}\n${exit === EXIT.usage ? `${t("err.seeHelp")}\n` : ""}`);
  process.exit(exit);
}

/* flags that take a value, those that are only there or not, plus --json and --all; anything else is an error */
export function parse(args: string[], values: string[], switches: string[] = []) {
  const json = args.includes("--json");
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  const on = new Set<string>();
  let all = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--json") continue;
    if (a === "--all") all = true;
    else if (a.startsWith("--") && switches.includes(a.slice(2))) on.add(a.slice(2));
    else if (a.startsWith("--")) {
      const name = a.slice(2);
      const v = args[i + 1];
      if (!values.includes(name)) stop(json, EXIT.usage, "UNKNOWN_FLAG", t("err.unknownFlag", { flag: a }));
      if (v === undefined || v.startsWith("--"))
        stop(json, EXIT.usage, "MISSING_VALUE", t("err.missingValue", { flag: a }));
      flags[name] = v;
      i++;
    } else rest.push(a);
  }
  return { json, all, flags, rest, on };
}

/* runs a core call and turns its refusal into the envelope and the exit code */
function run(json: boolean, fn: () => void) {
  try {
    fn();
  } catch (e) {
    refuse(json, e);
  }
}
async function runWait(json: boolean, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    refuse(json, e);
  }
}
const ENV_CODES = ["tool-missing", "not-logged-in", "no-access", "unavailable"];
export function refuse(json: boolean, e: unknown): never {
  if (!(e instanceof ProjectError)) throw e;
  const exit = e.code === "not-found" ? EXIT.usage : ENV_CODES.includes(e.code) ? EXIT.env : EXIT.gate;
  if (e instanceof DocError) stop(json, exit, e.problems[0]!.code, e.message);
  stop(json, exit, e.code.toUpperCase().replaceAll("-", "_"), e.message);
}

const stageLine = (i: IntentView) =>
  i.invalid
    ? t("intent.invalid", { reason: i.invalid })
    : i.status === "canceled"
      ? t("intent.canceled")
      : i.children
        ? t("intent.deliveries", { ...i.children })
        : `${t(`stage.${stageKey(i.profile, i.stage.id)}`)} · ${t(`state.${i.stage.state}`)}${i.stage.available ? "" : ` (${t("intent.notAvailable")})`}${isStalled(i, Date.now()) ? ` · ${t("intent.stalled")}` : ""}`;

const line = (i: IntentView) =>
  `  ${i.needsYou ? "▲" : " "} ${i.id}  ${i.title}  —  ${stageLine(i)}${i.madeBy ? `  [${t("intent.byAi", { agent: i.madeBy })}]` : ""}`;

export function status(args: string[]) {
  const { json, all, flags, rest } = parse(args, ["project"]);
  if (rest.length) stop(json, EXIT.usage, "UNKNOWN_ARGUMENT", t("err.unknownCommand", { cmd: `status ${rest[0]}` }));
  const home = forgeHome();
  run(json, () => {
    const projects = readProjects(home).filter((r) => r.result.ok && r.result.pulse.status !== "archived");
    const list = (
      flags.project
        ? listIntents(home, flags.project)
        : listIntentsAcross(
            home,
            projects.map((p) => p.id),
          )
    ).filter((i) => all || i.status === "active");
    if (json) return print(JSON.stringify(ok({ intents: list })));
    if (!list.length) return print(t("intent.none"));
    for (const id of new Set(list.map((i) => i.project))) {
      print(`${id}  (${projectArea(home, id)})`);
      for (const i of list) if (i.project === id) print(line(i));
    }
  });
}

/* "0013,0014"; "none" for an empty list */
const listOf = (v: string | undefined) =>
  v === undefined ? undefined : v === "none" ? [] : v.split(",").map((x) => x.trim());

/* the text of a file, `-` for stdin (S38) */
function textFrom(json: boolean, file: string | undefined): string {
  if (!file) stop(json, EXIT.usage, "MISSING_VALUE", t("err.missingValue", { flag: "--file" }));
  try {
    return readFileSync(file === "-" ? 0 : file, "utf8");
  } catch {
    stop(json, EXIT.usage, "FILE_UNREADABLE", t("err.file", { file }));
  }
}
/* the same, as JSON or YAML */
function dataFrom(json: boolean, file: string | undefined): unknown {
  const text = textFrom(json, file);
  try {
    return Bun.YAML.parse(text);
  } catch (e) {
    stop(json, EXIT.usage, "FILE_INVALID", `${file}: ${(e as Error).message}`);
  }
}
export const fieldOf = (data: unknown, name: string) =>
  Array.isArray(data) ? data : isObject(data) ? data[name] : undefined;

export const listFrom = (json: boolean, file: string | undefined, name: string) => fieldOf(dataFrom(json, file), name);

/* `forge intent create` and `forge start`: the same options */
function create(home: string, json: boolean, flags: Record<string, string>) {
  if (!flags.project) stop(json, EXIT.usage, "MISSING_PROJECT", t("err.needsProject"));
  let idea: string | undefined;
  if (flags["idea-file"])
    try {
      idea = readFileSync(flags["idea-file"] === "-" ? 0 : flags["idea-file"], "utf8");
    } catch {
      stop(json, EXIT.usage, "FILE_UNREADABLE", t("err.file", { file: flags["idea-file"] }));
    }
  const { title, task, issue, profile, type, parent } = flags;
  const depends_on = listOf(flags["depends-on"]);
  return startIntent(home, flags.project, { title, task, issue, idea, profile, type, parent, depends_on }, CLI);
}

export async function intent(args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest, on } = parse(
    more,
    [
      "project",
      "title",
      "task",
      "issue",
      "idea-file",
      "profile",
      "type",
      "reason",
      "parent",
      "depends-on",
      "order",
      "file",
      "repo",
      "path",
    ],
    ["large", "release", "hold", "default"],
  );
  const home = forgeHome();
  const target = () => {
    const ref = rest[0];
    if (!ref || rest.length > 1) stop(json, EXIT.usage, "MISSING_INTENT", t("err.intentRef", { cmd: String(sub) }));
    return flags.project ? { project: flags.project, ref } : findIntent(home, ref);
  };
  const show = (i: IntentView) => (json ? print(JSON.stringify(ok({ intent: i }))) : print(line(i)));
  switch (sub) {
    /* where the requirements of the project's next intents go; alone, says where */
    case "location":
      return run(json, () => {
        const { project, repo, path } = flags;
        if (!project) stop(json, EXIT.usage, "MISSING_PROJECT", t("err.needsProject"));
        const reset = on.has("default");
        if (rest.length || (reset && (repo || path)) || (path && !repo))
          stop(json, EXIT.usage, "MISSING_VALUE", t("err.locationUsage"));
        const s =
          repo || reset
            ? writeSettings(home, project, { documents: reset ? null : { repo, path } })
            : readSettings(home, project);
        if (json) return print(JSON.stringify(ok({ documents: s.documents })));
        print(s.documents ? t("intent.inRepo", s.documents) : t("intent.inForge", { home }));
      });
    case "create":
      return runWait(json, async () => {
        const r = await create(home, json, flags);
        if (json) return print(JSON.stringify(ok(r)));
        print(t(r.existing ? "intent.existing" : "intent.created", { id: r.intent.id, title: r.intent.title }));
      });
    case "show":
      return run(json, () => {
        const { project, ref } = target();
        const i = getIntent(home, project, ref);
        const history = intentHistory(home, project, ref);
        const { rounds: interview, facts } = readInterview(home, project, ref);
        const children = childrenOf(home, project, ref);
        if (json) return print(JSON.stringify(ok({ intent: i, interview, facts, children, history })));
        print(`${i.id} · ${i.title}  (${project})`);
        if (i.madeBy) print(`  ${t("intent.byAi", { agent: i.madeBy })}`);
        if (i.invalid || i.status === "canceled") print(`  ${stageLine(i)}`);
        if (!i.invalid)
          for (const s of i.stages)
            print(
              `  ${t(`stage.${stageKey(i.profile, s.id)}`).padEnd(14)} ${s.available ? t(`state.${s.state}`) : t("intent.notAvailable")}`,
            );
        if (i.parent) print(`  ${t("intent.parent", { id: i.parent.id, title: i.parent.title })}`);
        for (const d of i.dependsOn)
          print(
            `  ${t("intent.dependsOn", { id: d.id, title: d.title })}${d.status === "active" ? "" : ` (${d.status})`}`,
          );
        for (const c of children) print(`  ${t("intent.phase", { n: c.phase })}${line(c)}`);
      });
    case "cancel":
      return run(json, () => {
        const { project, ref } = target();
        show(cancelIntent(home, project, ref, CLI));
      });
    case "delete":
      return runWait(json, async () => {
        const { project, ref } = target();
        const { title, id } = getIntent(home, project, ref);
        const r = deleteIntent(home, project, ref);
        for (const x of r.refs) await closeBuild(home, project, x);
        if (json) return print(JSON.stringify(ok({ project, ...r })));
        print(t("intent.deleted", { id, title }));
        print(t("intent.deletedUndo", { project, trash: r.trash }));
      });
    case "restore":
      return run(json, () => {
        const project = flags.project;
        if (!project || !rest[0])
          throw new ProjectError("invalid", "say which: forge intent restore <code> --project <p>");
        const r = restoreIntent(home, project, rest[0]);
        for (const x of r.refs) show(getIntent(home, project, x));
      });
    case "reopen":
      return run(json, () => {
        const { project, ref } = target();
        show(reopenIntent(home, project, ref, CLI));
      });
    case "next":
      return run(json, () => {
        const { project, ref } = target();
        const step = nextStep(home, project, ref, CLI);
        if (json) return print(JSON.stringify(ok(step)));
        print(line(step.intent));
        print(`\n${step.instructions}`);
        if (step.read) print(`\n${JSON.stringify(step.read, null, 2)}`);
        if (step.deliver) print(`\n${step.deliver.cli}`);
        if (step.or) print(step.or.cli);
      });
    case "propose":
      return run(json, () => {
        const { project, ref } = target();
        show(proposeProfile(home, project, ref, { ...flags, large: on.has("large") }, CLI));
      });
    case "split":
      return run(json, () => {
        const { project, ref } = target();
        const data = dataFrom(json, flags.file);
        show(proposeSplit(home, project, ref, isObject(data) ? data : {}, CLI));
      });
    case "relate":
      return run(json, () => {
        const { project, ref } = target();
        const { order, parent } = flags;
        const input = {
          depends_on: listOf(flags["depends-on"]),
          order: order === undefined ? undefined : order === "none" ? null : Number(order),
          parent: parent === "none" ? null : parent,
          release: on.has("release") ? true : on.has("hold") ? false : undefined,
        };
        show(setRelations(home, project, ref, input, CLI));
      });
    default:
      stop(json, EXIT.usage, "UNKNOWN_COMMAND", t("err.unknownCommand", { cmd: `intent ${sub ?? ""}`.trim() }));
  }
}

const numberOf = (json: boolean, v: string | undefined, flag: string): number => {
  if (v === undefined) stop(json, EXIT.usage, "MISSING_VALUE", t("err.missingValue", { flag }));
  const n = Number(v);
  if (!Number.isInteger(n)) stop(json, EXIT.usage, "MISSING_VALUE", t("err.missingValue", { flag }));
  return n;
};

/* `forge prd|spec submit <intent> --file f --base n [--note "…"]` (a Spec also takes `--requirements n`, the version it
   was made from) and `forge prd|spec show <intent> [--version n] [--compare n]` */
export function document(kind: DocKind, args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest } = parse(more, [
    "project",
    "file",
    "base",
    "note",
    "version",
    "compare",
    ...(kind === "spec" ? ["requirements", "repos"] : []),
  ]);
  const ref = rest[0];
  if ((sub !== "submit" && sub !== "show") || !ref || rest.length > 1)
    stop(json, EXIT.usage, "MISSING_INTENT", t(`err.${kind}Usage`));
  const home = forgeHome();
  run(json, () => {
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    if (sub === "submit") {
      const base = numberOf(json, flags.base, "--base");
      /* a diagnosis or a mini-spec is made from none, and says the repos instead */
      const requirements =
        flags.requirements === undefined ? undefined : numberOf(json, flags.requirements, "--requirements");
      const repos = flags.repos?.split(",").flatMap((r) => r.trim() || []);
      const input = { text: textFrom(json, flags.file), base, note: flags.note, requirements, repos };
      const i = submitDoc(home, at.project, at.ref, kind, input, CLI);
      return print(json ? JSON.stringify(ok({ intent: i })) : line(i));
    }
    const [version, compare] = (["version", "compare"] as const).map((k) =>
      flags[k] === undefined ? undefined : numberOf(json, flags[k], `--${k}`),
    );
    const r = readDoc(home, at.project, at.ref, kind, { version, compare });
    if (json) return print(JSON.stringify(ok(r)));
    if (!r.changes) print(r.text.trimEnd());
    else for (const c of r.changes) print(`${{ same: " ", gone: "-", new: "+" }[c.kind]} ${c.text}`);
    for (const p of r.problems) process.stderr.write(`forge: ${problemText(p)}\n`);
  });
}

/* the repos to create, beside the units; a file with only the list of units has none */
const reposIn = (data: unknown) =>
  data && typeof data === "object" && !Array.isArray(data) ? (data as { repos?: unknown }).repos : undefined;
const planIn = (data: unknown) => {
  const repos = reposIn(data);
  return { units: fieldOf(data, "units"), ...(repos === undefined ? {} : { repos }) };
};

/* `forge plan submit <intent> --file f --base n --spec n [--note "…"]` and `forge plan show <intent>` */
export function plan(args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest } = parse(more, ["project", "file", "base", "spec", "note"]);
  const ref = rest[0];
  if ((sub !== "submit" && sub !== "show") || !ref || rest.length > 1)
    stop(json, EXIT.usage, "MISSING_INTENT", t("err.planUsage"));
  const home = forgeHome();
  run(json, () => {
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    if (sub === "submit") {
      const base = numberOf(json, flags.base, "--base");
      const spec = numberOf(json, flags.spec, "--spec");
      const data = dataFrom(json, flags.file);
      const plan = { units: fieldOf(data, "units"), repos: reposIn(data) };
      const i = proposePlan(home, at.project, at.ref, { ...plan, base, spec, note: flags.note }, CLI);
      return print(json ? JSON.stringify(ok({ intent: i })) : line(i));
    }
    const i = getIntent(home, at.project, at.ref);
    const criteria = readCriteria(home, at.project, at.ref);
    if (json) return print(JSON.stringify(ok({ plan: i.plan, approved: i.planApproved, criteria })));
    if (!i.plan) return print(t("plan.none"));
    const { units } = i.plan;
    const phases = phasesOf(units);
    const title = (k: string) => units.find((u) => u.key === k)?.title || k;
    print(t("plan.head", { n: i.plan.version, spec: i.plan.spec }));
    for (const [n, u] of units.entries()) {
      print(`\n${n + 1}. ${u.title}  (${t("intent.phase", { n: phases.get(u.key) ?? 1 }).trim()})`);
      print(`   ${u.description.replaceAll("\n", "\n   ")}`);
      const about = [
        u.criteria.join(", ") || t("plan.prepares"),
        u.repos.join(", "),
        u.depends_on.length ? t("plan.after", { list: u.depends_on.map(title).join(", ") }) : "",
      ];
      print(`   ${about.filter(Boolean).join(" · ")}`);
    }
    for (const r of i.plan.repos ?? [])
      print(`\n${t(r.host ? "plan.repoThere" : "plan.repo", { name: r.name, folder: r.folder, host: r.host ?? "" })}`);
    const left = uncovered(units, criteria);
    if (left.length) print(`\n${t("plan.uncovered", { list: left.map((c) => c.id).join(", ") })}`);
  });
}

/* `forge changes <intent> prd|spec|plan --version n --file f`: what the dev wants different, in that version */
export function changes(args: string[]) {
  const { json, flags, rest } = parse(args, ["project", "version", "file"]);
  const [ref, what] = rest;
  if (!ref || (what !== "prd" && what !== "spec" && what !== "plan") || rest.length > 2)
    stop(json, EXIT.usage, "MISSING_INTENT", t("err.changesUsage"));
  const home = forgeHome();
  run(json, () => {
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const version = numberOf(json, flags.version, "--version");
    const comment = textFrom(json, flags.file);
    const i = decideOn(home, at.project, at.ref, { what, verdict: "changes", version, comment }, CLI);
    print(json ? JSON.stringify(ok({ intent: i })) : line(i));
  });
}

/* `forge approve <intent> triage --profile p --type t [--title "…"]`, or `triage --split`: the dev's decision, in full
   (never "as proposed"). `forge approve <intent> split --version n [--file f]`, or `split --one`: with no file, the
   list as it is in that version. `forge approve <intent> prd|spec|plan --version n`: in the version read (a plan takes
   `--file f`, the list as the dev wants it). `forge approve <intent> level --level l`: how much they take part in the
   technical decisions. */
export function approve(args: string[]) {
  const { json, flags, rest, on } = parse(
    args,
    ["project", "profile", "type", "title", "version", "file", "level"],
    ["split", "one"],
  );
  const [ref, what] = rest;
  const known = ["triage", "split", "prd", "level", "spec", "plan"] as const;
  if (!ref || !known.includes(what as (typeof known)[number]) || rest.length > 2)
    stop(json, EXIT.usage, "MISSING_INTENT", t("err.approveUsage"));
  const home = forgeHome();
  run(json, () => {
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const { profile, type, title, file } = flags;
    const input: AnyDecision =
      what === "triage"
        ? { what, verdict: on.has("split") ? "split" : "approved", profile, type, title }
        : what === "level"
          ? { what, level: flags.level }
          : what !== "split"
            ? {
                what,
                verdict: "approved",
                version: numberOf(json, flags.version, "--version"),
                ...(what === "plan" && file ? planIn(dataFrom(json, file)) : {}),
              }
            : on.has("one")
              ? { what, verdict: "one" }
              : {
                  what,
                  version: Number(flags.version),
                  items: file
                    ? fieldOf(dataFrom(json, file), "items")
                    : getIntent(home, at.project, at.ref).split?.items,
                };
    const i = decideOn(home, at.project, at.ref, input, CLI);
    if (json) return print(JSON.stringify(ok({ intent: i, children: childrenOf(home, at.project, i.ref) })));
    print(line(i));
    for (const c of childrenOf(home, at.project, i.ref)) print(line(c));
  });
}

/* `forge interview ask|answer|fact <intent> --file f` (`answer --recommended` takes every recommended answer) and
   `forge interview close <intent>` */
export function interview(args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest, on } = parse(more, ["project", "file"], ["recommended"]);
  const ref = rest[0];
  if (!["ask", "answer", "fact", "close"].includes(sub ?? "") || !ref || rest.length > 1)
    stop(json, EXIT.usage, "MISSING_INTENT", t("err.interviewUsage"));
  const home = forgeHome();
  run(json, () => {
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const all = sub === "answer" && on.has("recommended");
    const data = sub === "close" || (all && !flags.file) ? {} : dataFrom(json, flags.file);
    const i =
      sub === "ask"
        ? askQuestions(home, at.project, at.ref, fieldOf(data, "questions"), CLI)
        : sub === "fact"
          ? recordFacts(home, at.project, at.ref, fieldOf(data, "facts"), CLI)
          : sub === "close"
            ? closeInterview(home, at.project, at.ref, CLI)
            : answerQuestions(
                home,
                at.project,
                at.ref,
                {
                  answers: fieldOf(data, "answers"),
                  all_recommended: all,
                  comment: isObject(data) ? data.comment : undefined,
                },
                CLI,
              );
    const { rounds, facts } = readInterview(home, at.project, i.ref);
    print(json ? JSON.stringify(ok({ intent: i, interview: rounds, facts })) : line(i));
  });
}

/* runs the agent in this terminal, in the project's implementation folder, and leaves with its exit code */
async function runAgent(home: string, project: string, ref: string, agent?: string): Promise<never> {
  let r: ReturnType<typeof agentRun>;
  try {
    r = agentRun(home, project, ref, agent);
  } catch (e) {
    if (!(e instanceof ProjectError)) throw e;
    stop(false, e.code === "not-found" ? EXIT.usage : EXIT.gate, e.code, e.message);
  }
  if (r.agent.registered === null) process.stderr.write(`forge: ${t("agent.unknown", { name: r.agent.name })}\n`);
  /* Ctrl+C belongs to the agent */
  process.on("SIGINT", () => {});
  const p = Bun.spawn(r.cmd, { cwd: r.cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  process.exit(await p.exited);
}

/* `forge continue <intent> [--project p] [--agent a]` */
export async function resume(args: string[]) {
  const { json, flags, rest } = parse(args, ["project", "agent"]);
  const ref = rest[0];
  if (!ref || rest.length > 1) stop(json, EXIT.usage, "MISSING_INTENT", t("err.continueUsage"));
  const home = forgeHome();
  let at = { project: flags.project ?? "", ref };
  if (!flags.project)
    run(json, () => {
      at = findIntent(home, ref);
    });
  await runAgent(home, at.project, at.ref, flags.agent);
}

/* `forge issues --project p [--search q]`: the open issues of the project's repos */
export async function issues(args: string[]) {
  const { json, flags, rest } = parse(args, ["project", "search"]);
  if (rest.length) stop(json, EXIT.usage, "UNKNOWN_ARGUMENT", t("err.unknownCommand", { cmd: `issues ${rest[0]}` }));
  const { project, search } = flags;
  if (!project) stop(json, EXIT.usage, "MISSING_PROJECT", t("err.needsProject"));
  await runWait(json, async () => {
    const repos = await listIssues(forgeHome(), project, search);
    if (json) return print(JSON.stringify(ok({ repos })));
    if (!repos.length) return print(t("issues.noRepos"));
    for (const r of repos) {
      print(r.repo);
      if (r.error) print(`  ${r.error.message}`);
      else if (!r.issues.length) print(`  ${t("issues.none")}`);
      for (const i of r.issues) print(`  #${i.number}  ${i.title}${i.intent ? `  (${i.intent})` : ""}\n      ${i.url}`);
    }
  });
}

/* `forge start --project p (--task id | --idea-file f)`: creates the intent (or finds the task's) and opens the agent */
export async function start(args: string[]) {
  const { json, flags, rest } = parse(args, [
    "project",
    "task",
    "issue",
    "idea-file",
    "title",
    "agent",
    "parent",
    "depends-on",
  ]);
  if (rest.length) stop(json, EXIT.usage, "UNKNOWN_ARGUMENT", t("err.unknownCommand", { cmd: `start ${rest[0]}` }));
  const home = forgeHome();
  let made: IntentView | null = null;
  await runWait(json, async () => {
    const r = await create(home, json, flags);
    print(t(r.existing ? "intent.existing" : "intent.created", { id: r.intent.id, title: r.intent.title }));
    made = r.intent;
  });
  const i = made as IntentView | null;
  if (i) await runAgent(home, i.project, i.ref, flags.agent);
}
