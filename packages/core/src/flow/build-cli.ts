/* `forge build <intent> [status|start|approve|changes|mode|diff|stop]`: the construction in a terminal. It runs here,
   in this process, and says each step as it goes; Ctrl+C stops the agents, and what was done stays. */
import { readFileSync } from "node:fs";
import { ok as okOf, t } from "@forge/shared";
import { forgeHome } from "../projects/home.ts";
import { ProjectError } from "../projects/projects.ts";
import { buildDiff, buildView, decideUnit, setBuildMode, startBuild, stopBuild } from "./build.ts";
import { parse, print, refuse } from "./cli.ts";
import { findIntent, getIntent } from "./intents.ts";
import { ATTEMPTS, type BuildView } from "./types.ts";
import { buildItems } from "./units.ts";

const CLI = { via: "cli" };
const SUBS = ["status", "start", "approve", "changes", "mode", "diff", "stop"];
const ok = (data: object) => JSON.stringify(okOf(data));

function lines(v: BuildView): string[] {
  return [
    ...(v.problem ? [v.problem.message] : []),
    ...v.units.map(({ unit, record: r }) => {
      const now = v.now.filter((n) => n.unit === unit.key).map((n) => t(`build.role.${n.role}`));
      const state = t(`state.${r?.state ?? "pending"}`);
      const at = r && r.state !== "done" ? ` · ${t(`build.step.${r.step}`)}` : "";
      const tries = r && r.attempt > 1 ? ` · ${t("build.attempt", { n: r.attempt, of: ATTEMPTS })}` : "";
      const why = r?.block
        ? `\n    ${t(`build.why.${r.block.why}`)}\n    ${r.block.detail.split("\n").slice(-12).join("\n    ")}`
        : "";
      const risk = r?.risk && r.state === "waiting" ? `\n    ${t("build.risk", { risk: r.risk })}` : "";
      return `  ${unit.key} · ${unit.title}: ${state}${at}${tries}${now.length ? ` (${now.join(", ")})` : ""}${why}${risk}`;
    }),
  ];
}

export async function build(args: string[]) {
  const { json, flags, rest } = parse(
    args,
    ["project", "mode", "prepare", "test", "check", "text", "file", "unit"],
    [],
  );
  const home = forgeHome();
  try {
    const [ref, sub = "status"] = rest;
    if (!ref || !SUBS.includes(sub) || rest.length > (sub === "mode" ? 3 : 2))
      throw new ProjectError("invalid", t("err.buildUsage"));
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const view = () => buildView(home, at.project, at.ref);
    const show = async () => {
      const v = await view();
      if (json) return print(ok({ intent: getIntent(home, at.project, at.ref), construction: v }));
      print(
        [getIntent(home, at.project, at.ref).title, ...lines(v), t("build.branch", { branch: v.branch })].join("\n"),
      );
    };
    /* waits for it, saying each step */
    const follow = async (end: Promise<void>) => {
      const { ref: folder } = getIntent(home, at.project, at.ref);
      let last = "";
      const tell = () => {
        const x = buildItems(home, at.project, folder)
          .filter((i) => i.kind !== "text")
          .at(-1);
        const line = x ? `${x.unit} · ${t(`build.role.${x.role}`)} · ${x.tool ?? ""} ${x.text}`.trim() : "";
        if (line && line !== last && !json) print(line);
        last = line;
      };
      const timer = setInterval(tell, 1_000);
      process.once("SIGINT", () => stopBuild(home, at.project, at.ref));
      await end.finally(() => clearInterval(timer));
      await show();
    };
    if (sub === "status") return await show();
    if (sub === "diff") {
      const d = await buildDiff(home, at.project, at.ref, flags.unit);
      return print(json ? ok(d) : d.text);
    }
    if (sub === "stop") {
      stopBuild(home, at.project, at.ref);
      return print(json ? ok({ stopping: true }) : t("build.stopping"));
    }
    if (sub === "mode") {
      setBuildMode(home, at.project, at.ref, rest[2] ?? flags.mode, CLI);
      return await show();
    }
    if (sub === "start") {
      const v = await view();
      if (v.problem) throw new ProjectError("invalid", v.problem.message);
      const given = ["prepare", "test", "check"].some((k) => flags[k] !== undefined);
      const commands = {
        prepare: flags.prepare ?? v.commands.prepare,
        test: flags.test ?? v.commands.test,
        checks: flags.check === undefined ? v.commands.checks : [flags.check],
      };
      /* the user has to see what is going to run before it does, once */
      if (!v.confirmed && !given) {
        const list = [commands.prepare, commands.test, ...commands.checks].filter(Boolean).map((c) => `  ${c}`);
        throw new ProjectError("invalid", t("build.confirm", { list: list.join("\n") || `  ${t("build.none")}` }));
      }
      const { end } = await startBuild(
        home,
        at.project,
        at.ref,
        { mode: flags.mode, text: flags.text, ...(given ? { commands } : {}) },
        CLI,
      );
      return await follow(end);
    }
    const v = await view();
    const waiting = v.units.find((u) => u.record?.state === "waiting")?.record;
    const { end } = await decideUnit(
      home,
      at.project,
      at.ref,
      {
        verdict: sub === "approve" ? "approved" : "changes",
        head: waiting?.head,
        comment: flags.file ? readFileSync(flags.file, "utf8") : flags.text,
      },
      CLI,
    );
    await follow(end);
  } catch (e) {
    refuse(json, e);
  }
}
