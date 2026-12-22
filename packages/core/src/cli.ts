#!/usr/bin/env bun
/* forge (core). Phase 0 · Home slice 1: forge, forge home [--json], forge ui [--port n], forge update [--check],
   forge mcp [install|uninstall|status] (D194). */
import { EXIT, fail, ok, t } from "@forge/shared";
import "./messages.ts";
import { resolve } from "node:path";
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
  let open = true;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port") {
      const v = Number(args[++i]);
      if (!Number.isInteger(v) || v < 0 || v > 65535)
        usage(false, "BAD_PORT", t("err.badPort", { port: String(args[i]) }));
      port = v;
    } else if (args[i] === "--no-open") open = false;
    else usage(false, "UNKNOWN_FLAG", t("err.unknownFlag", { flag: args[i]! }));
  }
  const { openBrowser, probeUi } = await import("./ui-server/launch.ts");
  const home = forgeHome();
  /* D192: a Forge UI already on the port is reused (same home) or refused (another home), before binding */
  const running = port === 0 ? null : await probeUi(port);
  if (running) {
    const url = `http://127.0.0.1:${port}/`;
    if (resolve(running.home) !== resolve(home))
      envError(false, "PORT_IN_USE", t("err.portOtherHome", { port, home: running.home }), t("err.portHint"));
    print(t("ui.reused", { url, version: running.version }));
    if (open) openBrowser(url);
    return;
  }
  const { startUi } = await import("./ui-server/server.ts");
  try {
    const server = startUi(home, port);
    const url = `http://127.0.0.1:${server.port}/`;
    print(t("ui.listening", { url }));
    if (open) openBrowser(url);
  } catch (e) {
    if ((e as { code?: string }).code === "EADDRINUSE")
      envError(false, "PORT_IN_USE", t("err.port", { port }), t("err.portHint"));
    throw e;
  }
}

async function update(args: string[]) {
  const json = args.includes("--json");
  const check = args.includes("--check");
  for (const a of args)
    if (a !== "--json" && a !== "--check") usage(json, "UNKNOWN_FLAG", t("err.unknownFlag", { flag: a }));
  const up = await import("./update/update.ts");
  const current = up.currentVersion();
  let rel: Awaited<ReturnType<typeof up.latestRelease>>;
  try {
    rel = await up.latestRelease();
  } catch (e) {
    if (e instanceof up.UpdateError) envError(json, "UPDATE_UNREACHABLE", e.message, t("err.updateHint"));
    throw e;
  }
  const newer = up.compareVersions(rel.version, current) > 0;
  const data = { current, latest: rel.version, newer, page: rel.page, updated: false };
  if (!newer || check) {
    if (json) return print(JSON.stringify(ok(data)));
    return print(newer ? t("update.available", { current, latest: rel.version }) : t("update.latest", { current }));
  }
  if (!up.isCompiled()) envError(json, "FROM_SOURCE", t("err.updateFromSource"), t("err.updateFromSourceHint"));
  if (!json) print(t("update.installing", { current, latest: rel.version }));
  try {
    await up.installRelease(rel);
  } catch (e) {
    if (e instanceof up.UpdateError)
      envError(json, `UPDATE_${e.code.toUpperCase().replace("-", "_")}`, e.message, t("err.updateHint"));
    throw e;
  }
  /* the new binary registers its MCP server with the agents found (D194), as the install scripts do; this process is
     still the old binary, so the file now at execPath runs it. FORGE_NO_MCP=1 skips it; a failure only prints. */
  let mcp: unknown = null;
  if (process.env.FORGE_NO_MCP !== "1") {
    if (!json) print(t("update.mcp"));
    const p = Bun.spawnSync([process.execPath, "mcp", "install", ...(json ? ["--json"] : [])], {
      stdin: "ignore",
      stdout: json ? "pipe" : "inherit",
      stderr: json ? "pipe" : "inherit",
      timeout: 120_000,
    });
    if (json) {
      try {
        mcp = JSON.parse(p.stdout?.toString() ?? "").data?.agents ?? null;
      } catch {
        mcp = null;
      }
    } else if (p.exitCode !== 0) print(t("update.mcpFailed"));
  }
  if (json) return print(JSON.stringify(ok({ ...data, updated: true, mcp })));
  print(t("update.done", { latest: rel.version }));
}

async function mcp(args: string[]) {
  const [sub, ...flags] = args;
  if (sub === undefined) {
    /* stdout is the protocol from here on: nothing else may print to it */
    const { serveMcp } = await import("./mcp/server.ts");
    return serveMcp(forgeHome());
  }
  const json = flags.includes("--json");
  for (const a of flags) if (a !== "--json") usage(json, "UNKNOWN_FLAG", t("err.unknownFlag", { flag: a }));
  const m = await import("./mcp/install.ts");
  const results =
    sub === "install"
      ? m.mcpInstall()
      : sub === "uninstall"
        ? m.mcpUninstall()
        : sub === "status"
          ? m.mcpStatus()
          : usage(json, "UNKNOWN_COMMAND", t("err.unknownCommand", { cmd: `mcp ${sub}` }));
  if (json) return print(JSON.stringify(ok({ agents: results })));
  const found = results.filter((r) => r.found);
  if (!found.length) return print(t("mcp.none"));
  for (const r of results) {
    if (!r.found) {
      if (sub === "status") print(t("mcp.notFound", { name: r.name }));
      continue;
    }
    if (!r.ok) {
      print(t("mcp.failed", { name: r.name, message: r.message ?? "" }));
      if (r.manual) print(t("mcp.manual", { manual: r.manual }));
    } else if (r.registered === null) print(t("mcp.unknown", { name: r.name }));
    else if (r.registered)
      print(t(sub === "uninstall" ? "mcp.failed" : "mcp.registered", { name: r.name, message: "" }));
    else print(t(sub === "uninstall" ? "mcp.removed" : "mcp.notRegistered", { name: r.name }));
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
  case "update":
    await update(rest);
    break;
  case "mcp":
    await mcp(rest);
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
