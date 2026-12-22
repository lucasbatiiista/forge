/* `forge status` and `forge intent …` (Spec section 8): the same core functions as the page and the MCP server.
   Text of any length comes from a file (`--idea-file f`, `-` for stdin), never from an argument (D92). */
import { readFileSync } from "node:fs";
import { EXIT, fail, ok, t } from "@forge/shared";
import { projectArea } from "../projects/areas.ts";
import { forgeHome, readProjects } from "../projects/home.ts";
import { ProjectError } from "../projects/projects.ts";
import {
  type Actor,
  cancelIntent,
  createIntent,
  findIntent,
  getIntent,
  type IntentView,
  intentHistory,
  listIntents,
  listIntentsAcross,
  reopenIntent,
} from "./intents.ts";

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
    if (!(e instanceof ProjectError)) throw e;
    const code = e.code.toUpperCase().replace("-", "_");
    stop(json, e.code === "not-found" ? EXIT.usage : EXIT.gate, code, e.message);
  }
}

const stageLine = (i: IntentView) =>
  i.invalid
    ? t("intent.invalid", { reason: i.invalid })
    : i.status === "canceled"
      ? t("intent.canceled")
      : `${t(`stage.${i.stage.id}`)} · ${t(`state.${i.stage.state}`)}${i.stage.available ? "" : ` (${t("intent.notAvailable")})`}`;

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

export function intent(args: string[]) {
  const [sub, ...more] = args;
  const { json, flags, rest } = parse(more, ["project", "title", "task", "idea-file", "profile", "type"]);
  const home = forgeHome();
  const target = () => {
    const ref = rest[0];
    if (!ref || rest.length > 1) stop(json, EXIT.usage, "MISSING_INTENT", t("err.intentRef", { cmd: String(sub) }));
    return flags.project ? { project: flags.project, ref } : findIntent(home, ref);
  };
  const show = (i: IntentView) => (json ? print(JSON.stringify(ok({ intent: i }))) : print(line(i)));
  switch (sub) {
    case "create":
      return run(json, () => {
        if (!flags.project) stop(json, EXIT.usage, "MISSING_PROJECT", t("err.needsProject"));
        let idea: string | undefined;
        if (flags["idea-file"])
          try {
            idea = readFileSync(flags["idea-file"] === "-" ? 0 : flags["idea-file"], "utf8");
          } catch {
            stop(json, EXIT.usage, "FILE_UNREADABLE", t("err.file", { file: flags["idea-file"] }));
          }
        const r = createIntent(
          home,
          flags.project,
          { title: flags.title, task: flags.task, idea, profile: flags.profile, type: flags.type },
          CLI,
        );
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
    default:
      stop(json, EXIT.usage, "UNKNOWN_COMMAND", t("err.unknownCommand", { cmd: `intent ${sub ?? ""}`.trim() }));
  }
}
