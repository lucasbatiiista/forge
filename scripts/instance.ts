/* What tells one Forge Dev from another, so that two worktrees can have their windows open side by side
   (`forge-dev app --as <name>`). Without a name it is the usual one. */
import { join } from "node:path";

export type Instance = {
  /** The first port to try for the interface. */
  port: number;
  /** The folder in `%LOCALAPPDATA%` where Windows builds it. */
  build: string;
  /** The folder in `%LOCALAPPDATA%\Programs` where its window is. */
  folder: string;
  /** The window's program: it is closed by this name, so no two may share it. */
  program: string;
  /** What changes in tauri.dev.conf.json. */
  config: { productName?: string; mainBinaryName?: string; identifier?: string };
};

/** Lower case, digits and single hyphens: it goes into file names and into the identifier of the window. */
export const isName = (name: string) => name.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);

export function instance(name: string): Instance {
  if (!name) return { port: 5175, build: "forge-build", folder: "Forge Dev", program: "forge-app-dev.exe", config: {} };
  return {
    // the same one each time: what the page keeps in the window goes by its address
    port: 5200 + Number(Bun.hash.crc32(name) % 200),
    build: `forge-build-${name}`,
    folder: `Forge Dev (${name})`,
    program: `forge-app-dev-${name}.exe`,
    config: {
      productName: `Forge Dev (${name})`,
      mainBinaryName: `forge-app-dev-${name}`,
      identifier: `io.github.lucasbatiiista.forge.dev.${name}`,
    },
  };
}

/** Where a named one keeps its data and its marks: they go away with the worktree. */
export const placeOf = (root: string, name: string) => join(root, "target/as", name);

/** The first port from `from` on that nobody listens on. */
export function freePort(from: number) {
  for (let port = from; port < from + 100; port++)
    try {
      Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
      return port;
    } catch {
      // taken: the next one
    }
  throw new Error(`no free port from ${from} on`);
}
