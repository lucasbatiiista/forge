/* What the scripts share: running programs, and building for Windows from WSL with Windows' own tools, on a copy of the
   sources in a Windows folder (its cargo cannot build well over the WSL's files). */
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dir, "..");
export const wsl = process.platform === "linux" && (!!process.env.WSL_DISTRO_NAME || existsSync("/mnt/c/Windows"));

type Options = { cwd?: string; env?: Record<string, string>; quiet?: boolean };
/** Runs it and says whether it went well, with what it said when `quiet`. */
export async function run(cmd: string[], { cwd = root, env = {}, quiet = false }: Options = {}) {
  const out = quiet ? "pipe" : "inherit";
  const p = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdin: "ignore", stdout: out, stderr: out });
  const said = quiet ? await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]) : [];
  return { ok: (await p.exited) === 0, text: said.join("") };
}
export async function must(cmd: string[], options?: Options) {
  if (!(await run(cmd, options)).ok) throw new Error(`failed: ${cmd.slice(0, 3).join(" ")}`);
}
const ask = (cmd: string[], cwd = root) => {
  const r = Bun.spawnSync(cmd, { cwd, stderr: "inherit" });
  if (!r.success) throw new Error(`failed: ${cmd[0]}`);
  return r.stdout.toString().replaceAll("\r", "").trim();
};
/** A folder of Windows, as WSL sees it: `LOCALAPPDATA`, `APPDATA`. */
export const windowsFolder = (name: string) =>
  ask(["wslpath", "-u", ask(["powershell.exe", "-NoProfile", "-Command", `$env:${name}`], "/mnt/c")]);
export const toWindows = (path: string) => ask(["wslpath", "-w", path]);

/** The copy of the sources that Windows builds; only what changed goes. */
export async function windowsCopy(folder = "forge-build") {
  const dir = join(windowsFolder("LOCALAPPDATA"), folder);
  mkdirSync(join(dir, "packages", "app"), { recursive: true });
  /* by content, and with the time Windows gives them: the two clocks can be minutes apart, and cargo there would take
     what just changed for older than its last build */
  const sync = (from: string, to: string, ...more: string[]) =>
    must(["rsync", "-rc", "--delete", ...more, `${root}/${from}`, `${dir}/${to}`]);
  const skip = ["target/", "gen/"].map((x) => `--exclude=${x}`);
  await must(["rsync", "-c", `${root}/Cargo.toml`, `${root}/Cargo.lock`, `${dir}/`]);
  await sync("crates/", "crates/", ...skip);
  await sync("packages/app/src-tauri/", "packages/app/src-tauri/", ...skip);
  if (existsSync(join(root, "packages/app/ui/out"))) {
    mkdirSync(join(dir, "packages", "app", "ui"), { recursive: true });
    await sync("packages/app/ui/out/", "packages/app/ui/out/");
  }
  return dir;
}
/** Windows' cargo on that copy. The variables of `env` have to be named for WSL to pass them. */
export const windowsCargo = (args: string[], options: Options) => {
  const cargo = join(
    ask(["wslpath", "-u", ask(["cmd.exe", "/c", "echo %USERPROFILE%"], "/mnt/c")]),
    ".cargo/bin/cargo.exe",
  );
  const env = {
    ...options.env,
    WSLENV: [process.env.WSLENV, ...Object.keys(options.env ?? {})].filter(Boolean).join(":"),
  };
  return run([cargo, ...args], { ...options, env });
};
export const cargo = (args: string[], options?: Options) => run([join(root, "scripts/cargo-fresh"), ...args], options);
