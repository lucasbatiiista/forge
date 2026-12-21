#!/usr/bin/env bun
/* forge (core). Phase 0 · Home slice 1: forge, forge home [--json], forge ui [--port n]. */
import { EXIT, fail, ok, t } from "@forge/shared";
import "./messages.ts";
import pkg from "../package.json" with { type: "json" };
import { HomeError } from "./projects/home.ts";
import { forgeHome, loadHome } from "./projects/index.ts";
import { renderTerminal } from "./projects/terminal.ts";

const DEFAULT_PORT = 5170;

function print(s: string) {
  process.stdout.write(`${s}\n`);
}

function usage(json: boolean, code: string, message: string): never {
  if (json) print(JSON.stringify(fail(code, message, t("err.seeHelp"))));
  else process.stderr.write(`forge: ${message}\n${t("err.seeHelp")}\n`);
  process.exit(EXIT.usage);
}

function envError(json: boolean, code: string, message: string, hint: string): never {
  if (json) print(JSON.stringify(fail(code, message, hint)));
  else process.stderr.write(`forge: ${message}\n${hint}\n`);
  process.exit(EXIT.env);
}

function showHome(args: string[], bare: boolean) {
  const json = args.includes("--json");
  for (const a of args) if (a !== "--json") usage(json, "UNKNOWN_FLAG", t("err.unknownFlag", { flag: a }));
  const home = forgeHome();
  let data: ReturnType<typeof loadHome>;
  try {
    data = loadHome(home);
  } catch (e) {
    if (e instanceof HomeError) envError(json, "HOME_UNREADABLE", `${t("err.home")}: ${e.message}`, t("err.homeHint"));
    throw e;
  }
  if (json) return print(JSON.stringify(ok(data)));
  if (bare && data.projects.length === 0) {
    print(t("help.body", { version: pkg.version }));
    return print(`\n${t("help.noProjects", { home })}`);
  }
  print(renderTerminal(data));
}

async function ui(args: string[]) {
  let port = DEFAULT_PORT;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port") {
      const v = Number(args[++i]);
      if (!Number.isInteger(v) || v < 0 || v > 65535)
        usage(false, "BAD_PORT", t("err.badPort", { port: String(args[i]) }));
      port = v;
    } else usage(false, "UNKNOWN_FLAG", t("err.unknownFlag", { flag: args[i]! }));
  }
  const { startUi } = await import("./ui-server/server.ts");
  try {
    const server = startUi(forgeHome(), port);
    print(t("ui.listening", { url: `http://127.0.0.1:${server.port}/` }));
  } catch (e) {
    if ((e as { code?: string }).code === "EADDRINUSE")
      envError(false, "PORT_IN_USE", t("err.port", { port }), t("err.portHint"));
    throw e;
  }
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case undefined:
    showHome([], true);
    break;
  case "home":
    showHome(rest, false);
    break;
  case "--json":
    showHome(["--json", ...rest], false);
    break;
  case "ui":
    await ui(rest);
    break;
  case "--help":
  case "-h":
  case "help":
    print(t("help.body", { version: pkg.version }));
    break;
  case "--version":
  case "-v":
    print(pkg.version);
    break;
  default:
    usage(process.argv.includes("--json"), "UNKNOWN_COMMAND", t("err.unknownCommand", { cmd }));
}
