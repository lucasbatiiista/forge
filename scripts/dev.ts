/* `forge-dev`: Forge from the source, from any folder. It never opens the real data by itself: the default is a folder
   of its own (~/.forge-dev, or where its settings moved it).
     forge-dev app              the engine, the interface (Next, hot reload) and the window Forge Dev
     forge-dev tui              the engine and the terminal's screen, opened again when it changes
     forge-dev core             only the engine, with what it says
     forge-dev mcp install      the agents use the engine being edited (`forge-core setup` or the app puts Forge's back)
     forge-dev <command> …      any command of forge
   Before the command: --demo, with sample data, made again each time one of the first three opens; --live, with the real data, once the installed
   engine is not running; --as <name>, one more Forge Dev beside the usual one, for another worktree: a window, a port and
   data of its own, which start as the sample and stay (with --demo, they are made again).
   When Rust changes, it is built and the engine gives its place to the new one between two steps of an agent; `r` does
   it at once. With an error, the one that runs goes on. */
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { freePort, instance, isName, placeOf } from "./instance.ts";
import { cargo, must, root, run, toWindows, windowsCargo, windowsCopy, windowsFolder, wsl } from "./machine.ts";

const args = process.argv.slice(2);
let demo = false;
let live = false;
let as = "";
/** Takes the option at `at`, if it is one of these. */
function option(at: number) {
  const a = args[at];
  if (a === "--demo") demo = true;
  else if (a === "--live") live = true;
  else if (a === "--as") {
    as = args[at + 1] ?? "";
    if (!isName(as)) fail("--as needs a name in lower case, digits and hyphens, as in --as page-list", 2);
    args.splice(at, 1);
  } else return false;
  args.splice(at, 1);
  return true;
}
while (option(0));
const what = args[0] ?? "";
if (["app", "core", "tui"].includes(what))
  while (args.length > 1) if (!option(1)) fail(`unknown option ${args[1]} (there are --demo, --live and --as)`, 2);
if (demo && live) fail("--demo or --live, not both", 2);
if (as && live) fail("--as has data of its own: it does not go with --live", 2);
const me = instance(as);
const place = placeOf(root, as);
if (!what || what === "--help") {
  console.log(
    readFileSync(import.meta.path, "utf8")
      .split("*/")[0]!
      .replace(/^\/\* ?|^ {3}/gm, ""),
  );
  process.exit(what ? 0 : 2);
}

/* where the user keeps the data, when they moved it (crates/forge-protocol/src/home.rs) */
const chosen = join(homedir(), process.platform === "win32" ? "AppData/Roaming/Forge" : ".config/forge", "data-folder");
const real = existsSync(chosen) ? readFileSync(chosen, "utf8").trim() : join(homedir(), ".forge");
/* Forge Dev's own, so that its data can be moved too */
const pointer = join(homedir(), ".forge-dev-folder");
const home = () =>
  live
    ? real
    : as
      ? join(place, "home")
      : demo
        ? join(root, "target/demo-home")
        : existsSync(pointer)
          ? readFileSync(pointer, "utf8").trim()
          : usual;
const usual = join(homedir(), ".forge-dev");
if (!live && !demo && !as && !existsSync(pointer)) writeFileSync(pointer, `${usual}\n`);
const env: Record<string, string> =
  live || demo || as
    ? {
        FORGE_HOME: home(),
        FORGE_DATA_FILE: "",
        FORGE_LIVE: live ? "1" : "",
        // the user's own keys are only for their own data
        ...((demo || as) && { FORGE_KEYCHAIN_SERVICE: as ? `forge-dev-${as}` : "forge-dev" }),
      }
    : { FORGE_DATA_FILE: pointer, FORGE_HOME: "", FORGE_LIVE: "" };
const bin = join(root, "target/debug");
const core = join(bin, "forge-core");

function fail(why: string, code = 1): never {
  console.error(`forge-dev: ${why}`);
  process.exit(code);
}
const say = (text: string) => console.log(`\x1b[2m${new Date().toTimeString().slice(0, 8)}\x1b[0m ${text}`);
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
/** The engine of this home, if it runs. */
const engine = (): { pid: number; version: string } | null => {
  try {
    const place = JSON.parse(read(join(home(), "local/core.json")));
    process.kill(place.pid, 0);
    return place;
  } catch {
    return null;
  }
};
const programOf = (pid: number) =>
  Bun.spawnSync(["readlink", `/proc/${pid}/exe`])
    .stdout.toString()
    .trim();
const sample = () => cpSync(join(root, "crates/forge-engine/fixtures/home"), home(), { recursive: true });
const build = (quiet = false) => cargo(["build", "-p", "forge-core", "-p", "forge"], { quiet });

if (live) {
  const there = engine();
  if (there && process.platform === "linux" && !programOf(there.pid).startsWith(bin))
    fail("the installed Forge is open on your data: close it first, then `forge-core leave`");
}
if (!["app", "core", "tui"].includes(what)) {
  const { ok, text } = await build(true);
  if (!ok) fail(`it does not build:\n${text}`);
  if ((demo || as) && !existsSync(join(home(), "projects"))) sample(); // what one command changes, the next one finds
  mkdirSync(home(), { recursive: true });
  const program = what === "mcp" && args[1] !== undefined ? core : join(bin, "forge");
  const cwd = process.env.FORGE_DEV_CWD ?? process.cwd();
  const p = Bun.spawn([program, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(await p.exited);
}

// ---------- what stays open ----------

/** Asks, and kills only when told to: an agent may be in the middle of a step. */
let swapping: Promise<void> | null = null;
let force = false;
function swap() {
  swapping ??= (async () => {
    for (let told = false; engine(); ) {
      if (force) {
        const now = engine();
        if (now) process.kill(now.pid, "SIGTERM");
      } else if ((await run([core, "leave"], { env, quiet: true })).ok) {
        await Bun.sleep(50);
        continue;
      } else if (!told) {
        told = true;
        say("an agent is working: the new engine comes in when this step ends (r: now)");
      }
      await Bun.sleep(force ? 200 : 1000);
    }
    force = false;
    start();
    say("the engine is the new one");
  })().finally(() => {
    swapping = null;
  });
}
/** On its own, as an entry starts it: the loser of a race leaves at once. */
function start() {
  if (!existsSync(home())) return; // the disk with the data is not connected: the window says it
  mkdirSync(join(home(), "local"), { recursive: true });
  const said = openSync(join(home(), "local/core.log"), "a");
  Bun.spawn([core, "serve", "--home", home()], {
    cwd: home(),
    env: { ...process.env, ...env },
    stdio: ["ignore", "ignore", said],
    detached: true,
  }).unref();
  closeSync(said);
}
/** What the engine says goes to its file, whoever started it. */
function follow() {
  let file = "";
  let at = 0;
  setInterval(() => {
    const now = join(home(), "local/core.log");
    if (now !== file) {
      at = file || !existsSync(now) ? 0 : statSync(now).size; // the data was moved, or this just began
      file = now;
    }
    const size = existsSync(file) ? statSync(file).size : 0;
    if (size < at) at = 0;
    if (size > at) {
      process.stdout.write(readFileSync(file).subarray(at, size));
      at = size;
    }
  }, 300);
}

const stamp = (name: string) => {
  const file = join(bin, name);
  return existsSync(file) ? Bun.hash(readFileSync(file)).toString() : "";
};
/** One build at a time, and one more when something changed meanwhile. */
function onChange(folders: string[], act: () => Promise<void>) {
  let later: Timer | undefined;
  let busy = false;
  let again = false;
  const go = async () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    do {
      again = false;
      /* one that fails, as when Windows does not answer, must not end the rest */
      await act().catch((e) => say(`it was not done: ${e instanceof Error ? e.message : e}`));
    } while (again);
    busy = false;
  };
  for (const f of folders)
    watch(join(root, f), { recursive: true }, (_, name) => {
      if (name && /(^|\/)(target|gen|tests)\//.test(name)) return;
      clearTimeout(later);
      later = setTimeout(go, 250);
    });
}

const ending: (() => void)[] = [];
let over = false;
function end(code = 0) {
  if (over) return;
  over = true;
  for (const f of ending) f();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  /* only what this command started; an agent at work goes on with the engine */
  void run([core, "leave"], { env, quiet: true }).finally(() => process.exit(code));
}
process.on("SIGINT", () => end());
process.on("SIGTERM", () => end());

if (demo) {
  const last = engine();
  await run([core, "leave"], { env, quiet: true }).catch(() => {});
  /* it says it leaves before it ends, and until then it still uses the folder */
  for (let n = 0; last && n < 100; n++) {
    try {
      process.kill(last.pid, 0);
    } catch {
      break;
    }
    await Bun.sleep(100);
  }
  rmSync(home(), { recursive: true, force: true });
  sample();
} else if (as && !existsSync(join(home(), "projects"))) sample();
mkdirSync(join(home(), "local"), { recursive: true });
say("building the engine…");
if (!(await build()).ok) fail("it does not build");
if (engine()) swap();
else start();
await swapping;
say(`data: ${home()}${live ? "  (your real data)" : ""}`);

if (what === "tui") {
  const program = join(bin, "forge");
  let failed = "";
  let child: Bun.Subprocess | null = null;
  let reopen = true;
  onChange(["crates"], async () => {
    const before = [stamp("forge"), stamp("forge-core")];
    const { ok, text } = await build(true);
    failed = ok ? "" : text;
    if (!ok) return;
    if (stamp("forge-core") !== before[1]) swap();
    if (stamp("forge") !== before[0]) {
      reopen = true;
      child?.kill("SIGTERM");
    }
  });
  ending.push(() => child?.kill("SIGTERM"));
  while (reopen && !over) {
    reopen = false;
    child = Bun.spawn([program], { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
    await child.exited;
    if (reopen) Bun.spawnSync(["stty", "sane"], { stdin: "inherit" });
  }
  if (failed) console.error(`The last change does not build:\n${failed}`);
  end();
} else {
  follow();
  setInterval(() => !engine() && !swapping && !over && start(), 2000); // it leaves by itself when nobody uses it
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.on("data", (d: Buffer) => {
      const key = d.toString();
      if (key === "\x03" || key === "q") end();
      if (key === "r") {
        force = true;
        swap();
      }
    });
  }
  onChange(["crates"], async () => {
    const before = stamp("forge-core");
    const at = performance.now();
    if (!(await build()).ok) return say("it does not build: the engine that runs goes on");
    if (stamp("forge-core") === before) return;
    say(`built in ${((performance.now() - at) / 1000).toFixed(1)} s`);
    swap();
    /* what the interface knows of the actions comes from the engine */
    const types = await cargo(["test", "-q", "-p", "forge-engine", "--test", "types"], {
      env: { FORGE_WRITE: "1" },
      quiet: true,
    });
    if (!types.ok) say(`the interface's types were not written:\n${types.text.slice(-1500)}`);
  });
  if (what === "app") await app();
  if (!over) say(`${what === "app" ? "Forge Dev is open. " : ""}r: change the engine now · Ctrl+C: end`);
}

// ---------- the window ----------

async function app() {
  const port = as ? freePort(me.port) : me.port;
  const next = Bun.spawn(["bunx", "next", "dev", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: join(root, "packages/app/ui"),
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  ending.push(() => process.kill(-next.pid, "SIGTERM"));
  void next.exited.then(() => over || end(1));

  const page = `http://localhost:${port}`;
  const own = wsl ? windowsFolder("LOCALAPPDATA") : "";
  const program = wsl
    ? join(own, "Programs", me.folder, me.program)
    : join(as ? join(place, "window") : join(root, "packages/app/src-tauri/target"), "debug/forge-app");
  /* With the data of Forge Dev the user chooses between Windows and WSL, as in the installed one; sample or real data, and
     that of a named one, is only of this side. */
  const choice = wsl && !live && !demo && !as;
  // "\\wsl.localhost\<name>\": the variable with the name is not in every shell
  const distro = wsl ? (toWindows("/").split("\\")[3] ?? "") : "";
  if (choice) {
    const list = join(windowsFolder("APPDATA"), "Forge/machines-dev.json");
    if (!existsSync(list)) {
      mkdirSync(join(list, ".."), { recursive: true });
      writeFileSync(list, JSON.stringify({ wsl: distro, chosen: true }));
    }
  }
  const settings =
    wsl && !choice
      ? {
          relay: [
            ..."wsl.exe -d".split(" "),
            distro,
            ..."--cd ~ -e env".split(" "),
            ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
            `PATH=${process.env.PATH}`,
            core,
            "relay",
          ],
          page,
        }
      : { page };
  const file = join(wsl ? join(own, me.build) : as ? place : join(root, "target"), "engine-dev.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2));

  let window: Bun.Subprocess | null = null;
  const open = () => {
    window = Bun.spawn([program], {
      cwd: wsl ? own : root,
      env: {
        ...process.env,
        ...env,
        FORGE_APP_CONFIG: wsl ? toWindows(file) : file,
        FORGE_WSL_CORE: core,
        WSLENV: [process.env.WSLENV, "FORGE_APP_CONFIG", choice && "FORGE_WSL_CORE"].filter(Boolean).join(":"),
      },
      stdio: ["ignore", "inherit", "inherit"],
    });
  };
  /* killing the process here does not end the program on Windows, and one left open would take the place of the next,
     with the settings it was opened with */
  const close = () => {
    if (!wsl) return window?.kill();
    const ask = (...force: string[]) =>
      Bun.spawnSync(["taskkill.exe", ...force, "/IM", basename(program)], {
        cwd: own,
        stdio: ["ignore", "pipe", "pipe"],
      }).success;
    if (!ask()) return;
    Bun.sleepSync(700); // it keeps its size and place on the way out
    ask("/F");
  };
  const make = async () => {
    const usual = await Bun.file(join(root, "packages/app/src-tauri/tauri.dev.conf.json")).json();
    const config = { TAURI_CONFIG: JSON.stringify({ ...usual, ...me.config }) };
    const line = ["build", "--manifest-path", "packages/app/src-tauri/Cargo.toml"];
    if (!wsl) return (await cargo(as ? [...line, "--target-dir", join(place, "window")] : line, { env: config })).ok;
    const from = await windowsCopy(me.build);
    if (!(await windowsCargo(line, { cwd: from, env: config })).ok) return false;
    close();
    mkdirSync(join(program, ".."), { recursive: true });
    await must(["cp", join(from, "packages/app/src-tauri/target/debug/forge-app.exe"), program]);
    return true;
  };
  /* the engine of the Windows side, beside the window */
  const coreMark = join(root, "target/.windows-core");
  const makeCore = async () => {
    if (!choice) return;
    const files = ["crates/**/*.{rs,toml,md}", "Cargo.lock"].flatMap((p) => [...new Bun.Glob(p).scanSync(root)]);
    const now = files
      .sort()
      .map((f) => Bun.hash(readFileSync(join(root, f))))
      .join();
    const to = join(program, "../forge-core.exe");
    if (existsSync(to) && read(coreMark) === now) return;
    say("building the engine for Windows…");
    const from = await windowsCopy();
    if (!(await windowsCargo(["build", "-p", "forge-core"], { cwd: from })).ok)
      return say("the engine for Windows does not build: the one before goes on");
    mkdirSync(join(program, ".."), { recursive: true });
    /* one at work does not leave, and its file cannot be written: it is put aside until the next time */
    if (existsSync(to)) {
      await run([to, "leave"], { cwd: own, quiet: true });
      const aside = join(program, "../forge-core.old.exe");
      try {
        rmSync(aside, { force: true });
        renameSync(to, aside);
      } catch {
        return say("the engine for Windows is at work: the new one comes in with the next change");
      }
    }
    await must(["cp", join(from, "target/debug/forge-core.exe"), to]);
    writeFileSync(coreMark, now);
  };
  /* the window only passes things on: it is built once, and when its own code changes */
  const mark = as ? join(program, "../.window") : join(root, "target/.window");
  const sources = () => {
    // one by one: Bun finds nothing with braces inside braces
    const files = [
      "packages/app/src-tauri/{src,icons}/**",
      "packages/app/src-tauri/*.{toml,json,rs}",
      "crates/forge-protocol/**/*.{rs,toml}",
    ].flatMap((p) => [...new Bun.Glob(p).scanSync(root)]);
    return files
      .sort()
      .map((f) => Bun.hash(readFileSync(join(root, f))))
      .join();
  };
  const renew = async () => {
    const now = sources();
    if (existsSync(program) && read(mark) === now) return true;
    say("building the window…");
    if (!(await make())) return false;
    writeFileSync(mark, now);
    return true;
  };
  if (!(await renew()) && !existsSync(program)) {
    say("the window does not build");
    return end(1);
  }
  for (let n = 0; n < 240; n++) {
    if (
      await fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false,
      )
    )
      break;
    await Bun.sleep(250);
  }
  await makeCore();
  close();
  open();
  ending.push(close);
  onChange(["crates"], makeCore);
  onChange(["packages/app/src-tauri", "crates/forge-protocol/src"], async () => {
    const before = read(mark);
    if (!(await renew())) return say("the window does not build: the one that is open goes on");
    if (read(mark) === before) return;
    close();
    open();
    say("the window was opened again");
  });
}
