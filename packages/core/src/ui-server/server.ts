/* forge ui (D99, D188): Bun.serve on 127.0.0.1 while open; the page is a thin client of /api/harbor.
   Live updates: poll the home's signature every second and push through Server-Sent Events. */
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, ok } from "@forge/shared";
import page from "../../ui/index.html";
import { homeSignature } from "../harbor/home.ts";
import { loadHarbor } from "../harbor/index.ts";
import { AVATAR_MAX, LIMIT_RANGE, NAME_MAX, avatarFile, cleanLayout, cleanLimits, isWebp, readHomeLayout, readLimits, readUserName, writeHomeLayout, writeLimits, writeUserName } from "../profile/profile.ts";

export function startUi(home: string, port: number) {
  const json = () => ok(loadHarbor(home));
  const avatarVersion = () => { try { return Math.round(statSync(avatarFile(home)).mtimeMs); } catch { return null; } };
  const profile = () => ({ name: readUserName(home), limits: readLimits(home), limitRange: LIMIT_RANGE, avatar: avatarVersion() });
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0, // SSE connections stay open
    development: process.env.NODE_ENV !== "production" && !process.env.FORGE_COMPILED ? { hmr: true } : false,
    routes: {
      "/": page,
      "/api/harbor": () => Response.json(json()),
      "/api/layout": {
        GET: () => Response.json(ok({ layout: readHomeLayout(home) })),
        PUT: async (req) => {
          const layout = cleanLayout(await req.json().catch(() => null));
          if (!layout) return Response.json(fail("invalid-layout", "The layout is not valid."), { status: 400 });
          writeHomeLayout(home, layout);
          return Response.json(ok({ layout }));
        },
      },
      "/api/profile": {
        GET: () => Response.json(ok(profile())),
        /* partial update: any of name, limits */
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as { name?: unknown; limits?: unknown } | null;
          if (!body) return Response.json(fail("invalid-profile", "The body must be JSON."), { status: 400 });
          let name: string | undefined;
          if (body.name !== undefined) {
            name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
            if (!name || name.length > NAME_MAX) {
              return Response.json(fail("invalid-name", `The name must have 1 to ${NAME_MAX} characters.`), { status: 400 });
            }
          }
          const limits = body.limits === undefined ? undefined : cleanLimits(body.limits);
          if (limits === null) return Response.json(fail("invalid-limits", "A limit is out of range."), { status: 400 });
          if (name) writeUserName(home, name);
          if (limits && Object.keys(limits).length) writeLimits(home, limits);
          return Response.json(ok(profile()));
        },
      },
      "/api/avatar": {
        GET: () => (existsSync(avatarFile(home)) ? new Response(Bun.file(avatarFile(home)), { headers: { "Content-Type": "image/webp", "Cache-Control": "no-cache" } }) : new Response(null, { status: 404 })),
        PUT: async (req) => {
          const bytes = new Uint8Array(await req.arrayBuffer());
          if (bytes.length > AVATAR_MAX || !isWebp(bytes)) return Response.json(fail("invalid-avatar", "The photo must be a WebP image under 512 KB."), { status: 400 });
          writeFileSync(avatarFile(home), bytes);
          return Response.json(ok(profile()));
        },
        DELETE: () => {
          rmSync(avatarFile(home), { force: true });
          return Response.json(ok(profile()));
        },
      },
      "/api/events": (req) => {
        let timer: ReturnType<typeof setInterval> | undefined;
        const stream = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            let last = "";
            let lastConfig: number | null = null;
            const configMtime = () => {
              const m = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
              return m(join(home, "config.toml")) + m(avatarFile(home));
            };
            let day = new Date().toDateString();
            let beat = 0;
            const tick = () => {
              try {
                const sig = homeSignature(home);
                const today = new Date().toDateString();
                if (sig !== last || today !== day) {
                  last = sig;
                  day = today;
                  controller.enqueue(enc.encode(`data: ${JSON.stringify(json())}\n\n`));
                }
                /* config.toml changed (another tab, or the sync brought the other machine's version): the page refetches name and layout */
                const cfg = configMtime();
                if (lastConfig === null) lastConfig = cfg;
                else if (cfg !== lastConfig) {
                  lastConfig = cfg;
                  controller.enqueue(enc.encode(`event: config\ndata: {}\n\n`));
                  controller.enqueue(enc.encode(`data: ${JSON.stringify(json())}\n\n`)); // limits change the Home's signals
                }
                if (++beat % 15 === 0) {
                  controller.enqueue(enc.encode(`: keep-alive\n\n`));
                }
              } catch {
                /* the next tick tries again */
              }
            };
            tick();
            timer = setInterval(tick, 1000);
            req.signal.addEventListener("abort", () => {
              clearInterval(timer);
              try { controller.close(); } catch {}
            });
          },
          cancel() {
            clearInterval(timer);
          },
        });
        return new Response(stream, {
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
        });
      },
    },
    fetch() {
      return new Response("Not found", { status: 404 });
    },
  });
}
