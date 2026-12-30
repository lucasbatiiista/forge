/* `bun run test:e2e [part of a file's name…]`: the window of Forge, built from the source with the interface inside it,
   driven through WebDriver as a person uses it, on the real engine and sample data. On a screen nobody sees, so nothing
   opens over the user's work. Only on Linux (WSL included): it is where a window can be driven without one. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cargo, root, run } from "./machine.ts";

function fail(why: string): never {
  console.error(`test:e2e: ${why}`);
  process.exit(1);
}
if (process.platform !== "linux") fail("these tests only run on Linux; CI runs them on every push");
const missing = ["WebKitWebDriver", "xvfb-run", "dbus-run-session"].filter((p) => !Bun.which(p));
if (missing.length || !(await run(["pkg-config", "--exists", "webkit2gtk-4.1"], { quiet: true }).catch(() => null))?.ok)
  fail(
    `what drives and builds the window is not installed${missing.length ? ` (${missing.join(", ")})` : ""}. On Debian and Ubuntu:
  sudo apt-get install -y pkg-config libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libxdo-dev webkit2gtk-driver xvfb dbus
  (from Ubuntu 26.04 on, webkitgtk-webdriver in place of webkit2gtk-driver)`,
  );

const folder = "packages/app/e2e";
const asked = process.argv.slice(2);
const files = readdirSync(join(root, folder))
  .filter((f) => f.endsWith(".e2e.ts") && (!asked.length || asked.some((a) => f.includes(a) || a.endsWith(f))))
  .map((f) => `./${folder}/${f}`);
if (!files.length) fail(`no ${asked.join(", ") || "*.e2e.ts"} in ${folder}`);

/* another identifier: the user's Forge and Forge Dev may be open, and a second start only shows the first */
const config = { productName: "Forge (Test)", identifier: "io.github.lucasbatiiista.forge.test" };
const app = join(root, "packages/app/src-tauri/target/e2e");
const from = performance.now();
const made = await Promise.all([
  run(["bun", "run", "build:ui"], { quiet: true }),
  cargo(["build", "-p", "forge-core"], { quiet: true }),
]);
for (const { ok, text } of made) if (!ok) fail(`it does not build:\n${text}`);
/* cargo compares times, and under WSL the clock may step back: a page that changed is made newer than the last build */
const page = join(root, "packages/app/ui/out/index.html");
const mark = join(app, ".page");
const now = Bun.hash(readFileSync(page)).toString();
if (existsSync(mark) && readFileSync(mark, "utf8") !== now) {
  const program = Bun.file(join(app, "debug/forge-app")).lastModified;
  const later = new Date(Math.max(Date.now(), program) + 2000);
  utimesSync(page, later, later);
}
const window = await cargo(
  [
    ..."build --manifest-path packages/app/src-tauri/Cargo.toml --features tauri/custom-protocol --target-dir".split(
      " ",
    ),
    app,
  ],
  { quiet: true, env: { TAURI_CONFIG: JSON.stringify(config) } },
);
if (!window.ok) fail(`the window does not build:\n${window.text}`);
mkdirSync(app, { recursive: true });
writeFileSync(mark, now);
console.log(`built in ${((performance.now() - from) / 1000).toFixed(1)} s`);

/* a bus of its own that starts no service of the desktop */
const own = mkdtempSync(join(tmpdir(), "forge-e2e-"));
const bus = join(own, "bus.conf");
writeFileSync(
  bus,
  `<busconfig><type>session</type><listen>unix:tmpdir=${own}</listen><policy context="default">
<allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`,
);
const { ok } = await run(
  [
    ..."xvfb-run -a -s".split(" "),
    "-screen 0 1400x900x24",
    "dbus-run-session",
    `--config-file=${bus}`,
    "--",
    ..."bun test --timeout 30000".split(" "),
    ...files,
  ],
  {
    env: {
      FORGE_E2E_APP: join(app, "debug/forge-app"),
      FORGE_E2E_CORE: join(root, "target/debug/forge-core"),
      FORGE_E2E_TEMP: own,
    },
  },
);
rmSync(own, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
