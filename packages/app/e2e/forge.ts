/* What the tests of the window share: a Forge opened on a copy of the sample data, with nothing of the user's in it. */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { remote } from "webdriverio";
import { mouse } from "./mouse.ts";

/* What waits here and in WebdriverIO counts by the clock, and under WSL it may jump minutes ahead. */
const [began, zero] = [Date.now(), performance.now()];
Date.now = () => began + performance.now() - zero;

type Page = Awaited<ReturnType<typeof remote>>;
type Found = ReturnType<Page["$"]>;

const root = resolve(import.meta.dir, "../../..");
const needs = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error("run these tests with `bun run test:e2e`: it builds the window and gives it a screen");
  return value;
};
const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

/** The engine that the window started on this data. */
const pidOf = (home: string): number | undefined => {
  const file = join(home, "local/core.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).pid : undefined;
};
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Ends what a test that ran out of time left behind: with its window open, no other one opens on this screen. Only
    what these tests started is found, by the folder it was given. */
const endLeft = async (temp: string) => {
  const isLeft = (pid: string) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8").includes(`FORGE_APP_CONFIG=${join(temp, "run-")}`);
    } catch {
      return false; // it ended meanwhile, or it is of another user
    }
  };
  const left = readdirSync("/proc").filter((pid) => /^\d+$/.test(pid) && isLeft(pid));
  for (const pid of left) if (runs(+pid)) process.kill(+pid, "SIGKILL");
  for (let n = 0; n < 60 && left.some((pid) => runs(+pid)); n++) await Bun.sleep(50);
};

/** `files`: what is added to the sample data before it opens, by path (`projects/acme-portal/notes/alpha.md`). */
export async function openForge(files: Record<string, string> = {}) {
  const [app, core] = [needs("FORGE_E2E_APP"), needs("FORGE_E2E_CORE")];
  const temp = needs("FORGE_E2E_TEMP");
  await endLeft(temp);
  const own = mkdtempSync(join(temp, "run-"));
  const home = join(own, "home");
  cpSync(join(root, "crates/forge-engine/fixtures/home"), home, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  }
  writeFileSync(join(own, "engine.json"), JSON.stringify({ home }));
  const { WAYLAND_DISPLAY: _, FORGE_DATA_FILE: __, FORGE_LIVE: ___, ...around } = process.env;
  const env = {
    ...around,
    FORGE_HOME: home,
    FORGE_CORE: core,
    FORGE_APP_CONFIG: join(own, "engine.json"),
    FORGE_MACHINES_FILE: join(own, "machines.json"),
    FORGE_KEYCHAIN_SERVICE: "forge-test",
    XDG_CONFIG_HOME: join(own, "config"),
    XDG_DATA_HOME: join(own, "data"),
    XDG_CACHE_HOME: join(own, "cache"),
    XDG_STATE_HOME: join(own, "state"),
    TAURI_WEBVIEW_AUTOMATION: "true", // the window lets itself be driven only when told to
    GDK_BACKEND: "x11",
    NO_AT_BRIDGE: "1",
    LANG: "C.UTF-8",
  };
  const port = await freePort();
  const log = openSync(join(own, "driver.log"), "w");
  const driver = Bun.spawn(["WebKitWebDriver", `--port=${port}`], { env, stdio: ["ignore", log, log] });
  const end = async () => {
    driver.kill();
    await driver.exited;
    /* it says it leaves before it ends, and until then it still writes in its folder */
    const engine = pidOf(home);
    await Bun.spawn([core, "leave"], { env, stdio: ["ignore", "ignore", "ignore"] }).exited;
    for (let n = 0; engine && runs(engine); n++) {
      if (n === 60) process.kill(engine, "SIGKILL");
      await Bun.sleep(50);
    }
    rmSync(own, { recursive: true, force: true });
  };
  const page = await remote({
    hostname: "127.0.0.1",
    port,
    logLevel: "error",
    waitforTimeout: 10_000,
    capabilities: {
      "webkitgtk:browserOptions": { binary: app, args: [] },
    } as WebdriverIO.Capabilities,
  }).catch(async (e) => {
    const said = readFileSync(join(own, "driver.log"), "utf8");
    await end();
    throw new Error(`the window did not open: ${e}\n${said}`);
  });
  /* By script, and before any search: one that comes while the page still loads can leave it blank for good. */
  for (let n = 0; !(await page.execute(() => !!document.querySelector("nav"))); n++) {
    if (n === 100) {
      await end();
      throw new Error("the window opened, but its page did not show");
    }
    await Bun.sleep(150);
  }
  const centre = async (what: Found) => {
    const e = await what.getElement();
    await e.waitForDisplayed();
    const [at, size] = [await e.getLocation(), await e.getSize()];
    return { x: at.x + size.width / 2, y: at.y + size.height / 2 };
  };
  return {
    page,
    home,
    /** Opens a page by its name in the sidebar. */
    async go(name: string) {
      await page.$(`//nav//*[self::a or self::button][normalize-space()='${name}']`).click();
    },
    has: (path: string) => existsSync(join(home, path)),
    /** Takes hold of `what` and starts to drag it; `over` and `drop` go on. The window covers the screen from its corner. */
    async grab(what: Found) {
      const { x, y } = await centre(what);
      await mouse.move(x, y);
      await mouse.down();
      await mouse.move(x + 8, y + 8, 4);
      return {
        over: async (target: Found) => {
          const to = await centre(target);
          await mouse.move(to.x, to.y);
          await mouse.move(to.x, to.y + 2, 4);
        },
        to: (px: number, py: number) => mouse.move(px, py),
        drop: () => mouse.up(),
      };
    },
    async close() {
      await page.deleteSession().catch(() => {});
      await end();
    },
  };
}
