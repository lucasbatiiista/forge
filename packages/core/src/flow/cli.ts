/* `forge status` and `forge intent …` (Spec section 8): the same core functions as the page and the MCP server.
   Text of any length comes from a file (`--idea-file f`, `-` for stdin), never from an argument (D92). */
import { readFileSync } from "node:fs";
import { EXIT, fail, ok, t } from "@forge/shared";
import { projectArea } from "../projects/areas.ts";
import { forgeHome, readProjects } from "../projects/home.ts";
import { ProjectError } from "../projects/projects.ts";
import { agentRun } from "./agents.ts";
import {
  type Actor,
  cancelIntent,
  decide,
  findIntent,
  getIntent,
  type IntentView,
  intentHistory,
  isStalled,
  listIntents,
  listIntentsAcross,
  proposeProfile,
  reopenIntent,
  startIntent,
} from "./intents.ts";
import { listIssues } from "./issues.ts";
import { nextStep } from "./next.ts";

const CLI: Actor = { via: "cli" };

const print = (s: string) => process.stdout.write(`${s}\n`);

function stop(json: boolean, exit: number, code: string, message: string): never {
  if (json) print(JSON.stringify(fail(code, message, exit === EXIT.usage ? t("err.seeHelp") : undefined)));
  else process.stderr.write(`forge: ${message}\n${exit === EXIT.usage ? `${t("err.seeHelp")}\n` : ""}`);
  process.exit(exit);
}

/* flags that take a value, plus --json and --all; anything else is an error */
function parse(args: string[], values: string[]) {
  const json = args.includes("--json");
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  let all = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--json") continue;
    if (a === "--all") all = true;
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
  return { json, all, flags, rest };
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
function refuse(json: boolean, e: unknown): never {
  if (!(e instanceof ProjectError)) throw e;
  const exit = e.code === "not-found" ? EXIT.usage : ENV_CODES.includes(e.code) ? EXIT.env : EXIT.gate;
  stop(json, exit, e.code.toUpperCase().replaceAll("-", "_"), e.message);
}

const stageLine = (i: IntentView) =>
  i.invalid
    ? t("intent.invalid", { reason: i.invalid })
    : i.status === "canceled"
      ? t("intent.canceled")
      : `${t(`stage.${i.stage.id}`)} · ${t(`state.${i.stage.state}`)}${i.stage.available ? "" : ` (${t("intent.notAvailable")})`}${isStalled(i, Date.now()) ? ` · ${t("intent.stalled")}` : ""}`;

const line = (i: IntentView) => `  ${i.needsYou ? "▲" : " "} ${i.id}  ${i.title}  —  ${stageLine(i)}`;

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
  const { title, task, issue, profile, type } = flags;
  return startIntent(home, flags.project, { title, task, issue, idea, profile, type }, CLI);
}

export async function intent(args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest } = parse(more, [
    "project",
    "title",
    "task",
    "issue",
    "idea-file",
    "profile",
    "type",
    "reason",
  ]);
  const home = forgeHome();
  const target = () => {
    const ref = rest[0];
    if (!ref || rest.length > 1) stop(json, EXIT.usage, "MISSING_INTENT", t("err.intentRef", { cmd: String(sub) }));
    return flags.project ? { project: flags.project, ref } : findIntent(home, ref);
  };
  const show = (i: IntentView) => (json ? print(JSON.stringify(ok({ intent: i }))) : print(line(i)));
  switch (sub) {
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
        if (json) return print(JSON.stringify(ok({ intent: i, history })));
        print(`${i.id} · ${i.title}  (${project})`);
        if (i.invalid || i.status === "canceled") print(`  ${stageLine(i)}`);
        if (!i.invalid)
          for (const s of i.stages)
            print(
              `  ${t(`stage.${s.id}`).padEnd(14)} ${s.available ? t(`state.${s.state}`) : t("intent.notAvailable")}`,
            );
      });
    case "cancel":
      return run(json, () => {
        const { project, ref } = target();
        show(cancelIntent(home, project, ref, CLI));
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
      });
    case "propose":
      return run(json, () => {
        const { project, ref } = target();
        show(proposeProfile(home, project, ref, flags, CLI));
      });
    default:
      stop(json, EXIT.usage, "UNKNOWN_COMMAND", t("err.unknownCommand", { cmd: `intent ${sub ?? ""}`.trim() }));
  }
}

/* `forge approve <intent> triage --profile p --type t [--title "…"]`: the dev's decision, in full (never "as proposed") */
export function approve(args: string[]) {
  const { json, flags, rest } = parse(args, ["project", "profile", "type", "title"]);
  const [ref, what] = rest;
  if (!ref || what !== "triage" || rest.length > 2) stop(json, EXIT.usage, "MISSING_INTENT", t("err.approveUsage"));
  const home = forgeHome();
  run(json, () => {
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const { profile, type, title } = flags;
    const i = decide(home, at.project, at.ref, { what, verdict: "approved", profile, type, title }, CLI);
    print(json ? JSON.stringify(ok({ intent: i })) : line(i));
  });
}

/* runs the agent in this terminal, in the project's folder, and leaves with its exit code */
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
  const { json, flags, rest } = parse(args, ["project", "task", "issue", "idea-file", "title", "agent"]);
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
