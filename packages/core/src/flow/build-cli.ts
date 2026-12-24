/* `forge build <intent> [status|start|approve|changes|evaluate|merge|mode|diff|log|stop]`: the construction and the
   closing in a terminal. It runs here, in this process, and says each step as it goes; Ctrl+C stops the agents, and what
   was done stays. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ok as okOf, t } from "@forge/shared";
import { forgeHome } from "../projects/home.ts";
import { ProjectError } from "../projects/projects.ts";
import {
  buildDiff,
  buildView,
  chosen,
  decideUnit,
  evaluateBuild,
  mergeBuild,
  refreshBuild,
  setBuildMode,
  startBuild,
  stopBuild,
} from "./build.ts";
import { fieldOf, parse, print, refuse } from "./cli.ts";
import { flowSummary } from "./flow-state.ts";
import { findIntent, getIntent } from "./intents.ts";
import { readRepos } from "./plan.ts";
import { readCriteria } from "./prd.ts";
import { ATTEMPTS, type BuildView, CLOSING, type Commands, type FlowEvent } from "./types.ts";
import { flowEvents } from "./units.ts";

const CLI = { via: "cli" };
const SUBS = [
  ...["status", "start", "approve", "changes", "evaluate", "merge", "mode", "diff", "log", "stop"],
] as const;
const ok = (data: object) => JSON.stringify(okOf(data));
const tail = (text: string) => text.split("\n").slice(-12).join("\n    ");

function lines(v: BuildView, criteria: { id: string; text: string }[]): string[] {
  const c = v.closing.record;
  const making = v.repos.filter((r) => r.state !== "ready");
  return [
    ...(v.problem ? [v.problem.message] : []),
    ...making.map((r) => `  ${t(`build.repo.${r.state}`, { name: r.name, path: r.path })}`),
    ...v.units.map(({ unit, record: r }) => {
      const now = v.now.filter((n) => n.unit === unit.key).map((n) => t(`build.role.${n.role}`));
      const state = t(`state.${r?.state ?? "pending"}`);
      const at = r && r.state !== "done" ? ` · ${t(`build.step.${r.step}`)}` : "";
      const tries = r && r.attempt > 1 ? ` · ${t("build.attempt", { n: r.attempt, of: ATTEMPTS })}` : "";
      const why = r?.block ? `\n    ${t(`build.why.${r.block.why}`)}\n    ${tail(r.block.detail)}` : "";
      const risk = r?.risk && r.state === "waiting" ? `\n    ${t("build.risk", { risk: r.risk })}` : "";
      return `  ${unit.key} · ${unit.title}: ${state}${at}${tries}${now.length ? ` (${now.join(", ")})` : ""}${why}${risk}`;
    }),
    ...(c ? [`  ${t("stage.closing")}: ${t(`build.step.${c.step}`)}`] : []),
    ...(c?.block ? [`    ${t(`build.why.${c.block.why}`)}\n    ${tail(c.block.detail)}`] : []),
    ...(c?.step === "evaluate"
      ? [
          ...v.closing.folders.map((f) => `    ${t("build.tryAt", { path: f.path })}`),
          ...criteria.map((k) => {
            const seen = c.seen.find((s) => s.id === k.id);
            return `    ${k.id} · ${k.text}${seen?.how ? `\n         ${seen.how}` : ""}`;
          }),
        ]
      : []),
    ...(c?.step === "merge"
      ? v.closing.ways.map((w) => {
          const m = c.merges.find((x) => x.repo === w.repo);
          return `    ${w.name} → ${w.into}: ${m ? `${t(`build.merge.${m.state}`)} ${m.url ?? m.error ?? ""}`.trim() : w.modes.join(", ")}`;
        })
      : []),
  ];
}
const flowLine = (e: FlowEvent) =>
  [
    e.unit === CLOSING ? t("stage.closing") : e.unit || e.repo,
    ["begin", "end", "tool", "text"].includes(e.kind) ? t(`build.role.${e.role}`) : e.kind,
    e.step ? t(`build.step.${e.step}`) : "",
    e.state ? t(`state.${e.state}`) : "",
    e.ok === false ? t("build.failed") : "",
    `${e.tool ?? ""} ${e.text.split("\n")[0] ?? ""}`.trim(),
  ]
    .filter(Boolean)
    .join(" · ");

export async function build(args: string[]) {
  const { json, flags, rest, on } = parse(
    args,
    ["project", "mode", "prepare", "test", "check", "text", "file", "unit", "commands", "repos", "folder", "after"],
    ["yes", "accept", "push", "ok"],
  );
  const home = forgeHome();
  const dataOf = (file: string): unknown => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new ProjectError("invalid", `${file}: ${(e as Error).message}`);
    }
  };
  try {
    const [ref, wanted = "status"] = rest;
    const sub = SUBS.find((s) => s === wanted);
    if (!ref || !sub || rest.length > (sub === "mode" ? 3 : 2)) throw new ProjectError("invalid", t("err.buildUsage"));
    const at = flags.project ? { project: flags.project, ref } : findIntent(home, ref);
    const intent = () => getIntent(home, at.project, at.ref);
    const view = () => buildView(home, at.project, at.ref);
    const show = async () => {
      const v = await view();
      if (json) return print(ok({ intent: intent(), construction: v }));
      const criteria = readCriteria(home, at.project, intent().ref);
      print([intent().title, ...lines(v, criteria), t("build.branch", { branch: v.branch })].join("\n"));
    };
    /* waits for it, saying each step */
    const follow = async (end: Promise<void>) => {
      const { ref: folder } = intent();
      let last = (flowEvents(home, at.project, folder).at(-1)?.n ?? -1) + 1;
      const tell = () => {
        for (const e of flowEvents(home, at.project, folder, last)) {
          last = e.n + 1;
          if (!json && !["text", "end", "note"].includes(e.kind)) print(flowLine(e));
        }
      };
      const timer = setInterval(tell, 1_000);
      process.once("SIGINT", () => stopBuild(home, at.project, at.ref));
      await end.finally(() => clearInterval(timer));
      tell();
      await show();
    };
    if (sub === "status") {
      await refreshBuild(home, at.project, at.ref, CLI);
      return await show();
    }
    if (sub === "log") {
      const events = flowEvents(home, at.project, intent().ref, Number(flags.after ?? 0) || 0, flags.unit);
      if (json) return print(ok({ events, summary: flowSummary(events) }));
      return print(events.map((e) => `${e.at.slice(0, 19).replace("T", " ")}  ${flowLine(e)}`).join("\n"));
    }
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
      let repos = flags.repos === undefined ? undefined : fieldOf(dataOf(flags.repos), "repos");
      if (flags.folder !== undefined && repos === undefined) {
        const make = (await view()).repos.filter((r) => r.folder !== null);
        if (make.length !== 1) throw new ProjectError("invalid", t("build.whichFolder"));
        const { name, host } = make[0]!;
        /* as the shell means it: from where the user is */
        const folder = /^~/.test(flags.folder) ? flags.folder : resolve(flags.folder);
        repos = [{ name, folder, ...(host ? { host } : {}) }];
      }
      const v = await buildView(
        home,
        at.project,
        at.ref,
        repos === undefined ? undefined : chosen(home, intent(), readRepos(repos, CLI)),
      );
      if (v.problem) throw new ProjectError("invalid", v.problem.message);
      const given = ["prepare", "test", "check"].some((k) => flags[k] !== undefined);
      const one = v.commandsFor.length === 1 ? v.commandsFor[0]! : v.repos[0]!.name;
      if (given && v.repos.length > 1 && v.commandsFor.length !== 1)
        throw new ProjectError("invalid", t("build.whichRepo"));
      const own = v.repos.find((r) => r.name === one)!.commands;
      const commands: Record<string, Commands> = given
        ? {
            [one]: {
              prepare: flags.prepare ?? own.prepare,
              test: flags.test ?? own.test,
              checks: flags.check === undefined ? own.checks : [flags.check],
            },
          }
        : flags.commands
          ? (dataOf(flags.commands) as Record<string, Commands>)
          : Object.fromEntries(v.repos.filter((r) => v.commandsFor.includes(r.name)).map((r) => [r.name, r.commands]));
      /* the user has to see what is created and what is going to run before it does, once */
      const making = v.repos.filter((r) => ["new", "files", "link"].includes(r.state) || (r.host && !r.key));
      const unseen = v.commandsFor.filter((n) => !given && !flags.commands && commands[n]);
      /* linking a repo that is there changes nothing in it */
      const creating = making.some((r) => r.state !== "link");
      if (!on.has("yes") && (unseen.length || creating)) {
        const list = [
          ...making.map((r) => `  ${t(`build.repo.${r.state}`, { name: r.name, path: r.path })}`),
          ...making.flatMap((r) => (r.host ? [`    ${t("build.repoThere", { host: r.host })}`] : [])),
          ...making.flatMap((r) =>
            r.files.length ? [`    ${t("build.repoFiles", { list: r.files.join(", ") })}`] : [],
          ),
          ...making.flatMap((r) => (r.out.length ? [`    ${t("build.repoOut", { list: r.out.join(", ") })}`] : [])),
          ...unseen.flatMap((n) => {
            const c = commands[n]!;
            const all = [c.prepare, c.test, ...c.checks].filter(Boolean);
            return [`  ${n}:`, ...(all.length ? all.map((x) => `    ${x}`) : [`    ${t("build.none")}`])];
          }),
        ];
        throw new ProjectError("invalid", t("build.confirm", { list: list.join("\n") }));
      }
      const { end } = await startBuild(
        home,
        at.project,
        at.ref,
        {
          mode: flags.mode,
          text: flags.text,
          ...(Object.keys(commands).length ? { commands } : {}),
          ...(repos === undefined ? {} : { repos }),
          ...(on.has("yes") ? { files: true } : {}),
          ...(on.has("accept") ? { accept: true } : {}),
        },
        CLI,
      );
      return await follow(end);
    }
    const v = await view();
    if (sub === "evaluate") {
      const all = readCriteria(home, at.project, intent().ref);
      if (!on.has("ok") && !flags.file) throw new ProjectError("invalid", t("build.evaluateHow"));
      const criteria = on.has("ok")
        ? all.map((c) => ({ id: c.id, ok: true }))
        : fieldOf(dataOf(flags.file!), "criteria");
      const { end } = await evaluateBuild(home, at.project, at.ref, { criteria, head: v.closing.head }, CLI);
      return await follow(end);
    }
    if (sub === "merge") {
      const modes = flags.mode ? Object.fromEntries(v.repos.map((r) => [r.name, flags.mode])) : {};
      await mergeBuild(home, at.project, at.ref, { modes, push: on.has("push") }, CLI);
      return await show();
    }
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
