/* forge ui (D99, D188): Bun.serve on 127.0.0.1 while open; the page is a thin client of /api/harbor.
   Live updates: poll the home's signature every second and push through Server-Sent Events. */
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, ok } from "@forge/shared";
import page from "../../ui/index.html";
import { homeSignature } from "../harbor/home.ts";
import { loadHarbor } from "../harbor/index.ts";
import { ProjectError, createProject, imageFile, projectImagePath, updateProject } from "../harbor/projects.ts";
import { checkDescription, detectRepos, readSettings, settingsSummary, writeSettings } from "../harbor/settings.ts";
import { createTask, deleteTask, readBoard, taskSummary, updateTask, writeColumns } from "../harbor/tasks.ts";
import { addComment, deleteComment, editComment, listComments } from "../harbor/comments.ts";
import { draftSummary } from "../harbor/summary.ts";
import { LlmError, PROVIDERS, connection, detectLocal, keySource, keychainAvailable, listModels, readLlm, writeLlm } from "../llm/llm.ts";
import { computeHarbor } from "../harbor/compute.ts";
import { MACHINE_NAME_MAX, readMachineName, readProjects, writeMachineName } from "../harbor/home.ts";
import { hostname } from "node:os";
import { SyncError, enableSync, runSync, syncStatus } from "../sync/sync.ts";
import { AVATAR_MAX, LIMIT_RANGE, NAME_MAX, avatarFile, cleanLayout, cleanLimits, cleanProjectOrder, readProjectOrder, writeProjectOrder, isWebp, readHomeLayout, readLimits, readUserName, writeHomeLayout, writeLimits, writeUserName } from "../profile/profile.ts";

const PROJECT_STATUS = { "not-found": 404, invalid: 400, stale: 409, exists: 409 } as const;
const SYNC_STATUS = { "invalid-remote": 400, "already-on": 409, "not-on": 409, "no-git": 500, "git-failed": 502, conflict: 409 } as const;
async function syncCall(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(ok(await fn()));
  } catch (e) {
    if (e instanceof SyncError) return Response.json({ ...fail(e.code, e.message), ...(e.files ? { files: e.files } : {}) }, { status: SYNC_STATUS[e.code] });
    throw e;
  }
}

function projectCall(fn: () => unknown): Response {
  try {
    return Response.json(ok(fn()));
  } catch (e) {
    if (e instanceof ProjectError) return Response.json(fail(e.code, e.message), { status: PROJECT_STATUS[e.code] });
    throw e;
  }
}

async function llmCall(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(ok(await fn()));
  } catch (e) {
    if (e instanceof LlmError) return Response.json(fail(e.code, e.message), { status: e.code === "invalid" ? 400 : e.code === "not-configured" || e.code === "no-key" ? 409 : 502 });
    if (e instanceof ProjectError) return Response.json(fail(e.code, e.message), { status: PROJECT_STATUS[e.code] });
    throw e;
  }
}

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
      /* this machine's name, [machine] name in local/machine.toml (never synced); empty means the hostname */
      "/api/machine": {
        GET: () => Response.json(ok({ name: readMachineName(home), hostname: hostname(), max: MACHINE_NAME_MAX })),
        PUT: async (req) => {
          const name = ((await req.json().catch(() => null)) as { name?: unknown } | null)?.name;
          if (typeof name !== "string") return Response.json(fail("invalid-machine", "The name must be text."), { status: 400 });
          try { return Response.json(ok({ name: writeMachineName(home, name), hostname: hostname(), max: MACHINE_NAME_MAX })); }
          catch (e) { return Response.json(fail("invalid-machine", (e as Error).message), { status: 400 }); }
        },
      },
      /* git sync of ~/.forge (D185/D186): status, turn on with the dev's own remote, sync now */
      "/api/sync": { GET: async () => Response.json(ok(await syncStatus(home))) },
      "/api/sync/enable": { POST: async (req) => syncCall(async () => enableSync(home, ((await req.json().catch(() => null)) as { remote?: unknown } | null)?.remote)) },
      "/api/sync/run": {
        POST: async (req) => {
          const keep = ((await req.json().catch(() => null)) as { keep?: unknown } | null)?.keep;
          return syncCall(() => runSync(home, keep === "mine" || keep === "theirs" ? keep : undefined));
        },
      },
      /* the order the dev dragged the projects into, [ui.projects] in config.toml (synced) */
      "/api/project-order": {
        GET: () => Response.json(ok({ order: readProjectOrder(home) })),
        PUT: async (req) => {
          const order = cleanProjectOrder(((await req.json().catch(() => null)) as { order?: unknown } | null)?.order);
          if (!order) return Response.json(fail("invalid-order", "The order must be a list of project ids."), { status: 400 });
          writeProjectOrder(home, order);
          return Response.json(ok({ order }));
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
      /* every project, archived included, with each pulse's mtime for stale-write checks */
      "/api/projects": {
        GET: () => {
          const raw = readProjects(home);
          const data = computeHarbor({ projects: raw, machine: readMachineName(home), now: new Date(), limits: readLimits(home), includeArchived: true });
          const mtime = Object.fromEntries(raw.map((r) => [r.id, r.mtimeMs]));
          const updated = Object.fromEntries(raw.map((r) => { const p = r.result.ok ? r.result.pulse : r.result.partial; return [r.id, { updated: p.updated ?? null, machine: p.machine ?? null }]; }));
          const image = (id: string) => { try { return Math.round(statSync(imageFile(home, id)).mtimeMs); } catch { return null; } };
          return Response.json(ok({ ...data, order: readProjectOrder(home), projects: data.projects.map((p) => ({ ...p, mtime: mtime[p.id], ...updated[p.id], image: image(p.id), ...settingsSummary(home, p.id), ...taskSummary(home, p.id) })) }));
        },
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          // the description is required and lives in project.yaml: checked before anything is written
          return projectCall(() => {
            const { description, ...pulse } = (body ?? {}) as Record<string, unknown>;
            const text = checkDescription(description);
            const id = createProject(home, pulse);
            writeSettings(home, id, { description: text });
            return { id };
          });
        },
      },
      "/api/llm": {
        /* the key is write-only: the page learns where it comes from, never its value */
        GET: () => llmCall(async () => { const config = readLlm(home); return { config, key: await keySource(config), keychain: await keychainAvailable(), providers: PROVIDERS }; }),
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
          return llmCall(async () => { const config = await writeLlm(home, body ?? {}); return { config, key: await keySource(config) }; });
        },
      },
      "/api/llm/models": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
          return llmCall(async () => ({ models: await listModels(await connection(body ?? {}, readLlm(home))) }));
        },
      },
      "/api/llm/detect": { POST: () => llmCall(async () => ({ servers: await detectLocal() })) },
      "/api/projects/:id/summary/draft": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as { lang?: unknown } | null;
          return llmCall(() => draftSummary(home, req.params.id, typeof body?.lang === "string" ? body.lang : "en"));
        },
      },
      /* the Home's view across projects: every project's board, and the latest comments (who, where, when) */
      "/api/home/tasks": {
        GET: () => {
          const boards: Record<string, ReturnType<typeof readBoard>> = {};
          const comments: { project: string; task: string; author: string; machine: string; created: string }[] = [];
          for (const r of readProjects(home)) {
            try {
              const b = readBoard(home, r.id);
              boards[r.id] = b;
              for (const x of b.tasks) if (x.comments) for (const c of listComments(home, r.id, x.id)) comments.push({ project: r.id, task: x.id, author: c.author, machine: c.machine, created: c.created });
            } catch { /* a project without a readable board shows no tasks */ }
          }
          comments.sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
          return Response.json(ok({ boards, comments: comments.slice(0, 50) }));
        },
      },
      "/api/projects/:id/tasks": {
        GET: (req) => projectCall(() => readBoard(home, req.params.id)),
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => createTask(home, req.params.id, body && typeof body === "object" ? body : {}));
        },
      },
      "/api/projects/:id/tasks/:task": {
        PATCH: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => updateTask(home, req.params.id, req.params.task, body && typeof body === "object" ? body : {}));
        },
        DELETE: (req) => projectCall(() => deleteTask(home, req.params.id, req.params.task)),
      },
      "/api/projects/:id/tasks/:task/comments": {
        GET: (req) => projectCall(() => listComments(home, req.params.id, req.params.task)),
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => addComment(home, req.params.id, req.params.task, body && typeof body === "object" ? body : {}));
        },
      },
      "/api/projects/:id/tasks/:task/comments/:comment": {
        PATCH: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => editComment(home, req.params.id, req.params.task, req.params.comment, body && typeof body === "object" ? body : {}));
        },
        DELETE: (req) => projectCall(() => deleteComment(home, req.params.id, req.params.task, req.params.comment)),
      },
      "/api/projects/:id/board": {
        PUT: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => writeColumns(home, req.params.id, body && typeof body === "object" ? body : {}));
        },
      },
      "/api/projects/:id/settings": {
        GET: (req) => projectCall(() => readSettings(home, req.params.id)),
        PUT: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => writeSettings(home, req.params.id, body && typeof body === "object" ? body : {}));
        },
      },
      "/api/projects/:id/detect": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as { folder?: unknown } | null;
          return projectCall(() => { readSettings(home, req.params.id); return { repos: detectRepos(body?.folder) }; });
        },
      },
      "/api/projects/:id/image": {
        GET: (req) => {
          try {
            const file = projectImagePath(home, req.params.id);
            return existsSync(file) ? new Response(Bun.file(file), { headers: { "Content-Type": "image/webp", "Cache-Control": "no-cache" } }) : new Response(null, { status: 404 });
          } catch { return new Response(null, { status: 404 }); }
        },
        PUT: async (req) => {
          const bytes = new Uint8Array(await req.arrayBuffer());
          if (bytes.length > AVATAR_MAX || !isWebp(bytes)) return Response.json(fail("invalid-image", "The image must be a WebP under 512 KB."), { status: 400 });
          return projectCall(() => { writeFileSync(projectImagePath(home, req.params.id), bytes); return {}; });
        },
        DELETE: (req) => projectCall(() => { rmSync(projectImagePath(home, req.params.id), { force: true }); return {}; }),
      },
      "/api/projects/:id": {
        PATCH: async (req) => {
          const body = (await req.json().catch(() => null)) as { patch?: unknown; mtime?: number } | null;
          return projectCall(() => ({ mtime: updateProject(home, req.params.id, body?.patch, body?.mtime) }));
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
              return m(join(home, "config.toml")) + m(avatarFile(home)) + m(join(home, "local", "machine.toml")); // the machine name shows everywhere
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
