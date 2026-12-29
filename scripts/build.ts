/* Forge's programs, ready to be installed, in dist/<system>/: forge-core, forge and forge-app, of one version.
     bun scripts/build.ts                 for this system (in WSL without the app, unless --app asks for it)
     bun scripts/build.ts --windows       from WSL: for Windows
     bun scripts/build.ts --only core     only the engine and the terminal, without the interface
     bun scripts/build.ts --install …     and installs them: what comes next goes to `forge-core setup`
     bun scripts/build.ts --installer     on Windows or for it: also the installer, dist/Forge-setup.exe */
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { must, root, run, toWindows, windowsCargo, windowsCopy, windowsFolder, wsl } from "./machine.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--install");
const own = at < 0 ? args : args.slice(0, at);
const has = (flag: string) => own.includes(flag);
const windows = has("--windows") || process.platform === "win32";
const crossing = windows && wsl;
const app = own[own.indexOf("--only") + 1] !== "core" && (windows || !wsl || has("--app"));
const RELEASE = { FORGE_COMPILED: "1" };
const os = windows ? "windows" : process.platform;
const exe = windows ? ".exe" : "";
const out = join(root, "dist", os);

if (app) {
  rmSync(join(root, "packages/app/ui/out"), { recursive: true, force: true });
  await must(["bunx", "next", "build"], { cwd: join(root, "packages/app/ui") });
}
const from = crossing ? await windowsCopy() : root;
const build = async (rest: string[], cwd: string) => {
  const options = { cwd, env: RELEASE };
  const done = crossing
    ? await windowsCargo(["build", "--release", ...rest], options)
    : await run([windows ? "cargo" : join(root, "scripts/cargo-fresh"), "build", "--release", ...rest], options);
  if (!done.ok) process.exit(1);
};
await build(["-p", "forge-core", "-p", "forge"], from);
const shell = join(from, "packages/app/src-tauri");
/* custom-protocol: with the interface inside, not from a development server */
if (app)
  await build(
    ["--features", "tauri/custom-protocol", "--manifest-path", join("packages/app/src-tauri/Cargo.toml")],
    from,
  );

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of ["forge-core", "forge"])
  copyFileSync(join(from, "target/release", name + exe), join(out, name + exe));
if (app) copyFileSync(join(shell, "target/release", `forge-app${exe}`), join(out, `forge-app${exe}`));
console.log(`Built in ${out}`);

if (has("--installer")) {
  const nsis = ["C:\\Program Files (x86)\\NSIS\\makensis.exe", process.env.MAKENSIS ?? ""].filter(Boolean);
  const path = (p: string) => (crossing ? toWindows(p) : p);
  const program = nsis
    .map((p) => (crossing ? Bun.spawnSync(["wslpath", "-u", p]).stdout.toString().trim() : p))
    .find(existsSync);
  if (!program) throw new Error("the installer needs NSIS (https://nsis.sourceforge.io)");
  const version = /^version = "(.+)"$/m.exec(await Bun.file(join(root, "Cargo.toml")).text())?.[1];
  const icon = path(join(root, "packages/app/src-tauri/icons/icon.ico"));
  const values = { VERSION: version, FROM: path(out), TO: path(join(root, "dist", "Forge-setup.exe")), ICON: icon };
  const defines = Object.entries(values).map(([k, v]) => `/D${k}=${v}`);
  await must([program, "/V2", ...defines, path(join(root, "scripts/installer.nsi"))]);
}
if (at >= 0) {
  const rest = args.slice(at + 1);
  const program = join(out, `forge-core${exe}`);
  const p = Bun.spawn([program, "setup", ...rest, "--from", crossing ? toWindows(out) : out], {
    stdio: ["inherit", "inherit", "inherit"],
    cwd: crossing ? windowsFolder("LOCALAPPDATA") : root,
  });
  process.exit(await p.exited);
}
