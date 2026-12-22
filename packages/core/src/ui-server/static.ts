/* The page: the UI's Next static export (D188). The compiled binary carries it embedded (scripts/build.ts puts a
   map of URL path → embedded file on globalThis before the CLI starts); from source it is read from ui/out/ after
   `bun run build`. In development the page comes from `forge-dev ui` (Next dev) and this serves only a pointer. */

import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

declare global {
  var __FORGE_UI__: Record<string, string> | undefined;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/* the client's own views (routeFrom in ui/App.tsx): a link opened directly gets the page that renders it */
const VIEWS: [RegExp, string][] = [
  [/^\/projects(\/.*)?$/, "/projects.html"],
  [/^\/tasks(\/.*)?$/, "/tasks.html"],
  [/^\/intents(\/.*)?$/, "/intents.html"],
  [/^\/notes(\/.*)?$/, "/notes.html"],
  [/^\/files(\/.*)?$/, "/files.html"],
  [/^\/settings(\/.*)?$/, "/settings.html"],
];

function fromDisk(dir: string): Record<string, string> | null {
  if (!existsSync(join(dir, "index.html"))) return null;
  const files: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[`/${relative(dir, p).split("\\").join("/")}`] = p;
    }
  };
  walk(dir);
  return files;
}

const NO_BUILD = `<!doctype html><meta charset="utf-8"><title>Forge</title>
<body style="font:15px system-ui;margin:3rem;max-width:40rem">
<h1>Forge</h1><p>The UI is not built. For development run <code>forge-dev ui</code>; to build it run <code>bun run build</code>.</p>`;

/* answers a page or asset request, or null to fall through to 404 */
export function staticHandler(): (path: string) => Response {
  const files = globalThis.__FORGE_UI__ ?? fromDisk(join(import.meta.dir, "..", "..", "ui", "out"));
  const send = (key: string, status = 200) => {
    const file = files?.[key];
    if (!file) return null;
    const immutable = key.startsWith("/_next/static/");
    return new Response(Bun.file(file), {
      status,
      headers: {
        "Content-Type": TYPES[extname(key)] ?? "application/octet-stream",
        "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      },
    });
  };
  return (path) => {
    if (!files) return new Response(NO_BUILD, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (path === "/") return send("/index.html")!;
    const direct = send(path) ?? send(`${path}.html`);
    if (direct) return direct;
    const view = VIEWS.find(([re]) => re.test(path));
    if (view) return send(view[1]) ?? new Response("Not found", { status: 404 });
    return send("/404.html", 404) ?? new Response("Not found", { status: 404 });
  };
}
