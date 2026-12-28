/* Builds the desktop app for the system it runs on: `forge` (the engine) is compiled first and goes inside the installer,
   so the app needs nothing else to run.
     bun scripts/desktop.ts dev            Forge Dev, reloaded when the shell changes; shows `forge-dev ui` (5170)
     bun scripts/desktop.ts build [--dev]  the installer of Forge, or of Forge Dev (which carries no engine)
     bun scripts/desktop.ts icons          icons/ from icon.svg and icon-dev.svg
     bun scripts/desktop.ts check          rustfmt and clippy
   In WSL it builds the Windows app: the sources are copied to a Windows folder and compiled there by Windows' own tools,
   and what the build learns (Cargo.lock, icons) comes back. */
import { existsSync, mkdirSync, watch } from "node:fs";
import { join, resolve } from "node:path";

const TAURI = "npx --yes @tauri-apps/cli@2";
const DEV = "--config src-tauri/tauri.dev.conf.json";
const here = resolve(import.meta.dir, "..");
const wsl = process.platform === "linux" && (!!process.env.WSL_DISTRO_NAME || existsSync("/mnt/c/Windows"));

const run = async (cmd: string[], cwd = here) => {
  const code = await Bun.spawn(cmd, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
  if (code) process.exit(code);
};
const read = (cmd: string[], cwd = here) => {
  const r = Bun.spawnSync(cmd, { cwd, stderr: "inherit" });
  if (r.exitCode) process.exit(r.exitCode);
  return r.stdout.toString().replaceAll("\r", "").trim();
};

/* the release binary for the system, and the name Tauri looks for */
const ENGINES: Record<string, [asset: string, file: string]> = {
  "win32-x64": ["forge-windows-x64.exe", "forge-x86_64-pc-windows-msvc.exe"],
  "darwin-x64": ["forge-darwin-x64", "forge-x86_64-apple-darwin"],
  "darwin-arm64": ["forge-darwin-arm64", "forge-aarch64-apple-darwin"],
  "linux-x64": ["forge-linux-x64", "forge-x86_64-unknown-linux-gnu"],
  "linux-arm64": ["forge-linux-arm64", "forge-aarch64-unknown-linux-gnu"],
};
const engine = async () => {
  const target = ENGINES[wsl ? "win32-x64" : `${process.platform}-${process.arch}`];
  if (!target) throw new Error("desktop: no engine for this system");
  mkdirSync(join(here, "src-tauri", "binaries"), { recursive: true });
  await run(
    ["bun", "scripts/build.ts", "--only", target[0], join(here, "src-tauri", "binaries", target[1])],
    join(here, "..", "core"),
  );
};

/* where it is compiled, and by whose tools */
const place = () => {
  if (!wsl)
    return {
      dir: here,
      copy: async () => {},
      back: async () => {},
      tool: (line: string) => run(process.platform === "win32" ? ["cmd", "/c", line] : ["sh", "-c", line]),
    };
  const local = read(["powershell.exe", "-NoProfile", "-Command", "$env:LOCALAPPDATA"], "/mnt/c");
  const dir = join(read(["wslpath", "-u", local]), "forge-desktop-build");
  mkdirSync(dir, { recursive: true });
  const skip = ["target/", "gen/", "node_modules/"].map((x) => `--exclude=${x}`);
  return {
    dir,
    copy: () => run(["rsync", "-rt", "--delete", ...skip, `${here}/`, `${dir}/`]),
    back: () =>
      run([
        "rsync",
        "-rt",
        "--include=Cargo.lock",
        "--include=icons/***",
        "--include=src/***",
        "--exclude=*",
        `${dir}/src-tauri/`,
        `${here}/src-tauri/`,
      ]),
    tool: (line: string) =>
      run(
        [
          "powershell.exe",
          "-NoProfile",
          "-Command",
          `$env:PATH = "$env:USERPROFILE\\.cargo\\bin;$env:PATH"; ${line}; exit $LASTEXITCODE`,
        ],
        dir,
      ),
  };
};

const [what, flag] = process.argv.slice(2);
const dev = what === "dev" || flag === "--dev";
if (!["dev", "build", "icons", "check"].includes(what ?? "")) {
  console.error("desktop: dev | build [--dev] | icons | check");
  process.exit(2);
}
/* Tauri asks for the engine even to check the code */
if (!dev && what !== "icons") await engine();
const at = place();
await at.copy();
if (what === "dev") {
  let later: Timer | undefined;
  watch(here, { recursive: true }, () => {
    clearTimeout(later);
    later = setTimeout(at.copy, 200);
  });
  await at.tool(`${TAURI} dev ${DEV}`);
} else if (what === "build") {
  await at.tool(`${TAURI} build ${dev ? DEV : ""}`);
} else if (what === "check") {
  await at.tool("cargo fmt --manifest-path src-tauri/Cargo.toml");
  await at.tool("cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings");
} else {
  await at.tool(`${TAURI} icon src-tauri/icons/icon.svg -o src-tauri/icons`);
  await at.tool(`${TAURI} icon src-tauri/icons/icon-dev.svg -o src-tauri/icons/dev`);
  /* only what the desktop bundles use */
  const extra = 'cd "$1" && rm -rf android ios Square*.png StoreLogo.png 64x64.png "128x128@2x.png"';
  for (const set of ["icons", "icons/dev"]) await run(["sh", "-c", extra, "sh", join(at.dir, "src-tauri", set)]);
}
await at.back();
if (what === "build") console.log(`Built in ${join(at.dir, "src-tauri", "target", "release")}`);
process.exit(0); // the watcher of `dev` would hold it
