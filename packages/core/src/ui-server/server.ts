/* forge ui (D99, D188): Bun.serve on 127.0.0.1 while open; the page is a thin client of /api/home.
   Live updates: poll the home's signature every second and push through Server-Sent Events. */

import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { fail, ok } from "@forge/shared";
import pkg from "../../package.json" with { type: "json" };
import { knownAgents, lastAgent, openAgent } from "../flow/agents.ts";
import {
  buildDiff,
  buildView,
  chosen,
  closeBuild,
  decideUnit,
  evaluateBuild,
  mergeBuild,
  refreshBuild,
  setBuildMode,
  startBuild,
  stopBuild,
} from "../flow/build.ts";
import { deleteIntent, restoreIntent } from "../flow/delete.ts";
import {
  type Actor,
  cancelIntent,
  childrenOf,
  getIntent,
  intentHistory,
  listIntents,
  listIntentsAcross,
  readIssue,
  reopenIntent,
  startIntent,
} from "../flow/intents.ts";
import { issueToShow, listIssues } from "../flow/issues.ts";
import {
  andGoOn,
  chooseFor,
  endLeftovers,
  liveItems,
  livePartial,
  liveView,
  startLive,
  startReview,
  stopLive,
  subscribe,
} from "../flow/live.ts";
import { readRepos } from "../flow/plan.ts";
import { readCriteria, readDoc, submitDoc } from "../flow/prd.ts";
import { readReviewPrefs, writeReviewPrefs } from "../flow/review-settings.ts";
import { reviewsVersion } from "../flow/reviews.ts";
import { answerQuestions, readInterview } from "../flow/rounds.ts";
import { decideOn, setRelations } from "../flow/split.ts";
import {
  endTerminalOf,
  sizeTerminal,
  startTerminal,
  stopTerminal,
  type TerminalInput,
  typeInTerminal,
  watchTerminal,
} from "../flow/terminal.ts";
import type { DocKind } from "../flow/types.ts";
import { buildVersion, flowEvents } from "../flow/units.ts";
import { answeringAgents, usableAgents } from "../llm/agent.ts";
import {
  connection,
  detectLocal,
  keychainAvailable,
  keySource,
  LlmError,
  listModels,
  PROVIDERS,
  readLlm,
  writeLlm,
} from "../llm/llm.ts";
import {
  AVATAR_MAX,
  avatarFile,
  cleanLayout,
  cleanLimits,
  cleanProjectOrder,
  isWebp,
  LIMIT_RANGE,
  NAME_MAX,
  readHomeLayout,
  readLimits,
  readProjectOrder,
  readUserName,
  writeHomeLayout,
  writeLimits,
  writeProjectOrder,
  writeUserName,
} from "../profile/profile.ts";
import { readTaskWidget, writeTaskWidget } from "../profile/task-widget.ts";
import { activitySince, logActivity, readActivity, readActivityAcross } from "../projects/activity.ts";
import {
  AREA_COLORS,
  AREA_ICONS,
  areaCounts,
  isLoose,
  looseIds,
  projectArea,
  readAreas,
  readCurrentArea,
  saveAreas,
  setProjectArea,
  writeCurrentArea,
} from "../projects/areas.ts";
import { addComment, deleteComment, editComment, listComments } from "../projects/comments.ts";
import { listCode, listPlaces, onDisk, placeFile, placePaths } from "../projects/explorer.ts";
import {
  addFile,
  addFolder,
  deleteFile,
  FILE_MAX,
  fileAt,
  listFiles,
  moveFile,
  orderFiles,
  restoreFile,
  serveFile,
  transferFile,
} from "../projects/files.ts";
import { homeSignature, MACHINE_NAME_MAX, readMachineName, readProjects, writeMachineName } from "../projects/home.ts";
import { computeByArea, loadHome } from "../projects/index.ts";
import {
  createFolder,
  createNote,
  deleteNote,
  filesShown,
  listNotes,
  moveNote,
  nameOldNotes,
  noteImageFile,
  readNote,
  recentNotes,
  reorderNotes,
  restoreNote,
  saveNote,
  saveNoteImage,
  searchNotes,
  transferNote,
} from "../projects/notes.ts";
import {
  createProject,
  imageFile,
  ProjectError,
  projectImagePath,
  renameProject,
  updateProject,
} from "../projects/projects.ts";
import {
  checkDescription,
  detectRepos,
  expand,
  readSettings,
  settingsSummary,
  tilde,
  writeSettings,
} from "../projects/settings.ts";
import { forgetFailures, refreshSummary, stateInList, summaryVersion, writeSummary } from "../projects/summary-run.ts";
import { readSummaryTtl, TTL_RANGE, writeSummaryTtl } from "../projects/summary-ttl.ts";
import {
  createTask,
  deleteTask,
  nameOldTasks,
  readBoard,
  taskSummary,
  updateTask,
  writeColumns,
} from "../projects/tasks.ts";
import type { ProjectView } from "../projects/types.ts";
import {
  enableSync,
  isSyncRunning,
  runSync,
  SyncError,
  startAutoSync,
  syncStatus,
  writeSyncPrefs,
} from "../sync/sync.ts";
import { lookAgain, readTools } from "../tools.ts";
import {
  applyUpdate,
  canRestart,
  restartUi,
  UpdateError,
  type UpdatePrefs,
  updateStatus,
  writeUpdatePrefs,
} from "../update/update.ts";
import { endWithApp, heldByApp, isBusy, windDown } from "./app.ts";
import { fileManager, reveal } from "./launch.ts";
import { canPick, pickFolder } from "./pick-folder.ts";
import { staticHandler } from "./static.ts";

/* another site must not open windows here (the dev page comes through a proxy, on another local port) */
const fromElsewhere = (req: Request) => {
  const origin = req.headers.get("origin");
  return !!origin && !["127.0.0.1", "localhost"].includes(URL.parse(origin)?.hostname ?? "");
};

/* a page of another site whose name was pointed at this machine: its requests carry no Origin, but do carry its name */
const strangeHost = (req: Request) =>
  !["127.0.0.1", "localhost"].includes(URL.parse(`http://${req.headers.get("host") ?? ""}`)?.hostname ?? "");
/* server-sent events until the page leaves; `begin` sends what there is and returns how to stop listening */
function eventStream(req: Request, begin: (send: (event: string, data: unknown) => void) => () => void): Response {
  let end = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      const put = (text: string) => {
        try {
          controller.enqueue(enc.encode(text));
        } catch {
          end();
        }
      };
      const off = begin((event, data) => put(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      const beat = setInterval(() => put(": keep-alive\n\n"), 15_000);
      end = () => {
        off();
        clearInterval(beat);
        try {
          controller.close();
        } catch {}
      };
      req.signal.addEventListener("abort", () => end());
    },
    cancel: () => end(),
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

const onlyForge = (what: string) =>
  Response.json(fail("forbidden", `Only the Forge page can ${what}.`), { status: 403 });

const PROJECT_STATUS = {
  "not-found": 404,
  invalid: 400,
  stale: 409,
  exists: 409,
  "tool-missing": 424,
  "not-logged-in": 424,
  "no-access": 424,
  unavailable: 502,
  unsupported: 501,
} as const;
const SYNC_STATUS = {
  "invalid-remote": 400,
  "already-on": 409,
  "not-on": 409,
  "no-git": 500,
  "git-failed": 502,
  conflict: 409,
} as const;
async function syncCall(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(ok(await fn()));
  } catch (e) {
    if (e instanceof SyncError)
      return Response.json(
        { ...fail(e.code, e.message), ...(e.files ? { files: e.files } : {}) },
        { status: SYNC_STATUS[e.code] },
      );
    throw e;
  }
}

const refused = (e: unknown): Response => {
  if (e instanceof ProjectError)
    return Response.json(fail(e.code, e.message, e.hint), { status: PROJECT_STATUS[e.code] });
  throw e;
};

function projectCall(fn: () => unknown): Response {
  try {
    return Response.json(ok(fn()));
  } catch (e) {
    return refused(e);
  }
}

async function projectWait(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(ok(await fn()));
  } catch (e) {
    return refused(e);
  }
}

async function llmCall(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(ok(await fn()));
  } catch (e) {
    if (e instanceof LlmError)
      return Response.json(fail(e.code, e.message), {
        status:
          e.code === "invalid"
            ? 400
            : ["not-configured", "no-key", "not-signed-in", "not-installed"].includes(e.code)
              ? 409
              : 502,
      });
    if (e instanceof ProjectError) return Response.json(fail(e.code, e.message), { status: PROJECT_STATUS[e.code] });
    throw e;
  }
}

const UI: Actor = { via: "ui" };

export function startUi(home: string, port: number, app = false) {
  endLeftovers(home);
  const scopes = [...looseIds(home), ...readProjects(home).map((p) => p.id)];
  nameOldTasks(home, scopes);
  nameOldNotes(home, scopes);
  const page = staticHandler();
  const filesPage = (id: string) => {
    const kept = listFiles(home, id);
    const shown = filesShown(home, id);
    return {
      ...kept,
      entries: kept.entries.map((e) => (shown.has(e.path) ? { ...e, shownIn: shown.get(e.path) } : e)),
      places: listPlaces(home, id),
      roots: placePaths(home, id),
      manager: fileManager(),
    };
  };
  const stopAutoSync = startAutoSync(home);
  let restartPending = false;
  /* with how each summary stands: the page shows none that is being written again */
  const withState = <P extends ProjectView>(p: P) => ({ ...p, summaryState: stateInList(home, p) });
  const json = () => {
    const data = loadHome(home);
    return ok({ ...data, projects: data.projects.map(withState) });
  };
  const avatarVersion = () => {
    try {
      return Math.round(statSync(avatarFile(home)).mtimeMs);
    } catch {
      return null;
    }
  };
  const profile = () => ({
    name: readUserName(home),
    limits: readLimits(home),
    limitRange: LIMIT_RANGE,
    avatar: avatarVersion(),
  });
  /* a document of an intent: a version (?version), what changed since another (?compare), and the user's own edit */
  const documentRoute = (kind: DocKind) => ({
    GET: (req: Bun.BunRequest<"/api/projects/:id/intents/:intent/prd">) => {
      const q = new URL(req.url).searchParams;
      const [version, compare] = ["version", "compare"].map((k) => (q.has(k) ? Number(q.get(k)) : undefined));
      return projectCall(() => readDoc(home, req.params.id, req.params.intent, kind, { version, compare }));
    },
    PUT: async (req: Bun.BunRequest<"/api/projects/:id/intents/:intent/prd">) => {
      const body = await req.json().catch(() => null);
      const { id, intent } = req.params;
      if (fromElsewhere(req)) return onlyForge("change a document");
      return projectCall(() => submitDoc(home, id, intent, kind, body && typeof body === "object" ? body : {}, UI));
    },
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0, // SSE connections stay open
    maxRequestBodySize: FILE_MAX + 1024,
    routes: {
      /* identity, so a second `forge ui` can reuse this one instead of failing (D192) */
      "/api/forge": () =>
        Response.json(
          ok({ app: "forge-ui", home, version: pkg.version, pid: process.pid, held: heldByApp(), busy: isBusy() }),
        ),
      /* updates (D193): the state, "Check now", and the automatic check's preferences */
      "/api/update": async () => Response.json(ok(await updateStatus(home))),
      "/api/update/check": { POST: async () => Response.json(ok(await updateStatus(home, true))) },
      /* the Update button (D206): installs the newest release, answers, then becomes the new version on this port. Only
         this page may ask: another site's request carries its own Origin. */
      "/api/update/install": {
        POST: async (req, server) => {
          const origin = req.headers.get("origin");
          if (origin && URL.parse(origin)?.host !== req.headers.get("host"))
            return Response.json(fail("forbidden", "Only the Forge page can update Forge."), { status: 403 });
          try {
            const done = await applyUpdate();
            const restarting = done.updated && canRestart();
            if (restarting && !restartPending) {
              restartPending = true;
              setTimeout(async () => {
                await windDown(home, stopAutoSync);
                const port = server.port!;
                await server.stop(true);
                restartUi(port, heldByApp());
              }, 300); // the answer goes out first
            }
            return Response.json(ok({ ...done, restarting }));
          } catch (e) {
            if (e instanceof UpdateError)
              return Response.json(fail(e.code, e.message), { status: e.code === "from-source" ? 409 : 502 });
            throw e;
          }
        },
      },
      "/api/update/prefs": {
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as { check?: unknown; intervalMinutes?: unknown } | null;
          const patch: Partial<UpdatePrefs> = {};
          if (body?.check !== undefined) patch.check = body.check as boolean;
          if (body?.intervalMinutes !== undefined) patch.intervalMinutes = body.intervalMinutes as number;
          if (!writeUpdatePrefs(home, patch))
            return Response.json(fail("invalid", "Invalid update preferences."), { status: 400 });
          return Response.json(ok(await updateStatus(home)));
        },
      },
      /* the programs parts of Forge need; POST looks for what was installed since it started */
      "/api/tools": {
        GET: () => Response.json(ok({ tools: readTools() })),
        POST: async (req) =>
          fromElsewhere(req) ? onlyForge("look for programs") : Response.json(ok({ tools: lookAgain() })),
      },
      "/api/home": () => Response.json(json()),
      "/api/layout": {
        GET: () => Response.json(ok({ layout: readHomeLayout(home) })),
        PUT: async (req) => {
          const layout = cleanLayout(await req.json().catch(() => null));
          if (!layout) return Response.json(fail("invalid-layout", "The layout is not valid."), { status: 400 });
          writeHomeLayout(home, layout);
          return Response.json(ok({ layout }));
        },
      },
      /* what the Home's Tasks widget shows, [ui.tasks_widget] in config.toml (synced) */
      "/api/tasks-widget": {
        GET: () => Response.json(ok(readTaskWidget(home))),
        PUT: async (req) => {
          const body = await req.json().catch(() => null);
          if (!body || typeof body !== "object")
            return Response.json(fail("invalid", "The choices are not valid."), { status: 400 });
          return Response.json(ok(writeTaskWidget(home, body)));
        },
      },
      /* this machine's name, [machine] name in local/machine.toml (never synced); empty means the hostname */
      "/api/machine": {
        GET: () => Response.json(ok({ name: readMachineName(home), hostname: hostname(), max: MACHINE_NAME_MAX })),
        PUT: async (req) => {
          const name = ((await req.json().catch(() => null)) as { name?: unknown } | null)?.name;
          if (typeof name !== "string")
            return Response.json(fail("invalid-machine", "The name must be text."), { status: 400 });
          try {
            return Response.json(
              ok({ name: writeMachineName(home, name), hostname: hostname(), max: MACHINE_NAME_MAX }),
            );
          } catch (e) {
            return Response.json(fail("invalid-machine", (e as Error).message), { status: 400 });
          }
        },
      },
      /* git sync of ~/.forge (D185/D186): status, turn on with the dev's own remote, sync now */
      "/api/sync": { GET: async () => Response.json(ok(await syncStatus(home))) },
      "/api/sync/enable": {
        POST: async (req) =>
          syncCall(async () =>
            enableSync(home, ((await req.json().catch(() => null)) as { remote?: unknown } | null)?.remote),
          ),
      },
      "/api/sync/prefs": {
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as { auto?: unknown; intervalMinutes?: unknown } | null;
          const patch: { auto?: boolean; intervalMinutes?: number } = {};
          if (body && "auto" in body) {
            if (typeof body.auto !== "boolean")
              return Response.json(fail("invalid", "auto must be a boolean"), { status: 400 });
            patch.auto = body.auto;
          }
          if (body && "intervalMinutes" in body) {
            if (typeof body.intervalMinutes !== "number" || !Number.isFinite(body.intervalMinutes))
              return Response.json(fail("invalid", "intervalMinutes must be a number"), { status: 400 });
            patch.intervalMinutes = body.intervalMinutes;
          }
          if (!Object.keys(patch).length) return Response.json(fail("invalid", "nothing to update"), { status: 400 });
          return syncCall(() => {
            writeSyncPrefs(home, patch);
            return syncStatus(home);
          });
        },
      },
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
          if (!order)
            return Response.json(fail("invalid-order", "The order must be a list of project ids."), { status: 400 });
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
              return Response.json(fail("invalid-name", `The name must have 1 to ${NAME_MAX} characters.`), {
                status: 400,
              });
            }
          }
          const limits = body.limits === undefined ? undefined : cleanLimits(body.limits);
          if (limits === null)
            return Response.json(fail("invalid-limits", "A limit is out of range."), { status: 400 });
          if (name) writeUserName(home, name);
          if (limits && Object.keys(limits).length) writeLimits(home, limits);
          return Response.json(ok(profile()));
        },
      },
      /* every project, archived included, with each pulse's mtime for stale-write checks */
      "/api/projects": {
        GET: () => {
          const raw = readProjects(home);
          const data = computeByArea(home, raw, new Date(), true, readAreas(home), "all"); // signals by each project's own area focus
          const mtime = Object.fromEntries(raw.map((r) => [r.id, r.mtimeMs]));
          const updated = Object.fromEntries(
            raw.map((r) => {
              const p = r.result.ok ? r.result.pulse : r.result.partial;
              return [r.id, { updated: p.updated ?? null, machine: p.machine ?? null }];
            }),
          );
          const image = (id: string) => {
            try {
              return Math.round(statSync(imageFile(home, id)).mtimeMs);
            } catch {
              return null;
            }
          };
          const areas = readAreas(home);
          return Response.json(
            ok({
              ...data,
              order: readProjectOrder(home),
              projects: data.projects.map((p) => ({
                ...withState(p),
                area: projectArea(home, p.id, areas),
                mtime: mtime[p.id],
                ...updated[p.id],
                image: image(p.id),
                ...settingsSummary(home, p.id),
                ...taskSummary(home, p.id),
              })),
            }),
          );
        },
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          // the description is required and lives in project.yaml: checked before anything is written
          return projectCall(() => {
            const { description, area, ...pulse } = (body ?? {}) as Record<string, unknown>;
            const text = checkDescription(description);
            if (area !== undefined && !readAreas(home).some((a) => a.id === area))
              throw new ProjectError("invalid", "no such area");
            const id = createProject(home, pulse);
            writeSettings(home, id, { description: text });
            if (area !== undefined) setProjectArea(home, id, area);
            return { id };
          });
        },
      },
      /* areas above projects: the list (config.toml, synced), this machine's choice (machine.toml), a project's area */
      "/api/areas": {
        GET: () =>
          projectCall(() => {
            const areas = readAreas(home);
            return {
              areas,
              current: readCurrentArea(home, areas),
              counts: areaCounts(
                home,
                readProjects(home).map((r) => r.id),
              ),
              colors: AREA_COLORS,
              icons: AREA_ICONS,
            };
          }),
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as { areas?: unknown } | null;
          return projectCall(() => ({
            areas: saveAreas(
              home,
              body?.areas,
              readProjects(home).map((r) => r.id),
            ),
          }));
        },
      },
      "/api/areas/current": {
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as { area?: unknown } | null;
          return projectCall(() => writeCurrentArea(home, body?.area));
        },
      },
      "/api/projects/:id/area": {
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as { area?: unknown } | null;
          return projectCall(() => setProjectArea(home, req.params.id, body?.area));
        },
      },
      "/api/llm": {
        /* the key is write-only: the page learns where it comes from, never its value */
        GET: () =>
          llmCall(async () => {
            const config = readLlm(home);
            return {
              config,
              key: await keySource(config),
              keychain: await keychainAvailable(),
              providers: PROVIDERS,
              agents: answeringAgents(),
            };
          }),
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
          return llmCall(async () => {
            const config = await writeLlm(home, body ?? {}, usableAgents());
            forgetFailures(home);
            return { config, key: await keySource(config) };
          });
        },
      },
      "/api/llm/models": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
          return llmCall(async () => ({ models: await listModels(await connection(body ?? {}, readLlm(home))) }));
        },
      },
      "/api/llm/detect": { POST: () => llmCall(async () => ({ servers: await detectLocal() })) },
      "/api/projects/:id/rename": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as { id?: unknown } | null;
          return projectCall(() => ({ id: renameProject(home, req.params.id, body?.id) }));
        },
      },
      /* `force`: the user asked, and waits for it; without it, only one past its validity is written, in the background */
      "/api/projects/:id/summary": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as { lang?: unknown; force?: unknown } | null;
          const lang = typeof body?.lang === "string" ? body.lang : "en";
          return llmCall(async () =>
            body?.force === true ? writeSummary(home, req.params.id, lang) : refreshSummary(home, req.params.id, lang),
          );
        },
      },
      "/api/intents/review": {
        GET: () => Response.json(ok({ review: readReviewPrefs(home), agents: answeringAgents() })),
        PUT: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() => ({
            review: writeReviewPrefs(home, body, usableAgents()),
            agents: answeringAgents(),
          }));
        },
      },
      "/api/summary/prefs": {
        GET: () => Response.json(ok({ ttlMinutes: readSummaryTtl(home), range: TTL_RANGE })),
        PUT: async (req) => {
          const body = (await req.json().catch(() => null)) as { ttlMinutes?: unknown } | null;
          return projectCall(() => ({ ttlMinutes: writeSummaryTtl(home, body?.ttlMinutes), range: TTL_RANGE }));
        },
      },
      /* the Home's view across projects: every project's board, and the latest comments (who, where, when) */
      "/api/home/notes": {
        GET: (req) => {
          const raw = Number(new URL(req.url).searchParams.get("limit") || 40);
          const limit = Number.isFinite(raw) ? Math.max(1, Math.min(500, Math.floor(raw))) : 40;
          return Response.json(
            ok(recentNotes(home, [...looseIds(home), ...readProjects(home).map((r) => r.id)], limit)),
          );
        },
      },
      /* the activity log (src/projects/activity.ts): newest first; `since` = where each scope's log starts */
      "/api/projects/:id/activity": {
        GET: (req) =>
          projectCall(() => {
            const u = new URL(req.url);
            const id = req.params.id;
            if (!isLoose(id)) projectImagePath(home, id); // validates the id, 404 for an unknown project
            const limit = Math.min(Math.max(Number(u.searchParams.get("limit")) || 50, 1), 500);
            return {
              events: readActivity(home, id, limit, u.searchParams.get("before") ?? undefined),
              since: activitySince(home, id),
            };
          }),
      },
      "/api/home/activity": {
        GET: (req) => {
          const limit = Math.min(Math.max(Number(new URL(req.url).searchParams.get("limit")) || 60, 1), 500);
          const ids = [...looseIds(home), ...readProjects(home).map((r) => r.id)];
          const since: Record<string, string> = {};
          for (const id of ids) {
            const s = activitySince(home, id);
            if (s) since[id] = s;
          }
          return Response.json(ok({ events: readActivityAcross(home, ids, limit), since }));
        },
      },
      "/api/home/tasks": {
        GET: () => {
          const boards: Record<string, ReturnType<typeof readBoard>> = {};
          const comments: { project: string; task: string; author: string; machine: string; created: string }[] = [];
          for (const id of [...looseIds(home), ...readProjects(home).map((r) => r.id)]) {
            try {
              const b = readBoard(home, id);
              boards[id] = b;
              for (const x of b.tasks)
                if (x.comments)
                  for (const c of listComments(home, id, x.id))
                    comments.push({
                      project: id,
                      task: x.id,
                      author: c.author,
                      machine: c.machine,
                      created: c.created,
                    });
            } catch {
              /* a project without a readable board shows no tasks */
            }
          }
          comments.sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
          return Response.json(ok({ boards, comments: comments.slice(0, 50) }));
        },
      },
      /* the software factory's intents (src/flow/intents.ts) */
      "/api/home/intents": {
        GET: () =>
          projectCall(() =>
            listIntentsAcross(
              home,
              loadHome(home).projects.map((p) => p.id),
            ),
          ),
      },
      "/api/projects/:id/intents": {
        GET: (req) => projectCall(() => listIntents(home, req.params.id)),
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          if (fromElsewhere(req)) return onlyForge("create an intent");
          return projectWait(() => startIntent(home, req.params.id, body && typeof body === "object" ? body : {}, UI));
        },
      },
      /* the open issues of the project's repos, read with the user's gh or glab */
      "/api/projects/:id/issues": {
        GET: (req) => {
          if (fromElsewhere(req)) return Response.json(fail("forbidden", "Only for the Forge page."), { status: 403 });
          return projectWait(() => listIssues(home, req.params.id, new URL(req.url).searchParams.get("q")));
        },
      },
      "/api/projects/:id/intents/:intent": {
        GET: (req) =>
          projectCall(() => ({
            intent: getIntent(home, req.params.id, req.params.intent),
            history: intentHistory(home, req.params.id, req.params.intent),
            ...readInterview(home, req.params.id, req.params.intent),
            children: childrenOf(home, req.params.id, req.params.intent),
            issue: issueToShow(readIssue(home, req.params.id, req.params.intent)),
            criteria: readCriteria(home, req.params.id, req.params.intent),
          })),
      },
      "/api/projects/:id/intents/:intent/decisions": {
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          const { id, intent } = req.params;
          if (fromElsewhere(req)) return onlyForge("decide");
          return projectCall(() =>
            andGoOn(home, id, intent, () =>
              decideOn(home, id, intent, body && typeof body === "object" ? body : {}, UI),
            ),
          );
        },
      },
      "/api/projects/:id/intents/:intent/answers": {
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          const { id, intent } = req.params;
          if (fromElsewhere(req)) return onlyForge("answer");
          return projectCall(() =>
            andGoOn(home, id, intent, () =>
              answerQuestions(home, id, intent, body && typeof body === "object" ? body : {}, UI),
            ),
          );
        },
      },
      "/api/projects/:id/intents/:intent/prd": documentRoute("prd"),
      "/api/projects/:id/intents/:intent/spec": documentRoute("spec"),
      "/api/projects/:id/intents/:intent/relations": {
        PUT: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() =>
            setRelations(home, req.params.id, req.params.intent, body && typeof body === "object" ? body : {}, UI),
          );
        },
      },
      /* the agents installed here, and the last one opened on this project (C17) */
      "/api/projects/:id/agents": {
        GET: (req) =>
          projectCall(() => {
            readSettings(home, req.params.id);
            return { agents: knownAgents(), last: lastAgent(home, req.params.id) };
          }),
      },
      /* the agent working inside the page (D211): how it is, starting it or writing to it, stopping it */
      "/api/projects/:id/intents/:intent/agent": {
        /* the user changes the agent, which may stop the one at work */
        PUT: async (req) => {
          if (fromElsewhere(req) || strangeHost(req)) return onlyForge("change the agent");
          const body = await req.json().catch(() => null);
          return projectCall(() => chooseFor(home, req.params.id, req.params.intent, body?.agent));
        },
        GET: (req) =>
          strangeHost(req) ? onlyForge("see it") : projectCall(() => liveView(home, req.params.id, req.params.intent)),
        POST: async (req) => {
          if (fromElsewhere(req) || strangeHost(req)) return onlyForge("start an agent");
          const body = await req.json().catch(() => null);
          return projectCall(() =>
            startLive(home, req.params.id, req.params.intent, body && typeof body === "object" ? body : {}),
          );
        },
      },
      "/api/projects/:id/intents/:intent/agent/stop": {
        POST: (req) =>
          fromElsewhere(req) || strangeHost(req)
            ? onlyForge("stop an agent")
            : projectCall(() => stopLive(home, req.params.id, req.params.intent)),
      },
      /* the construction: where it stands, and what the user does on it (flow/build.ts) */
      "/api/projects/:id/intents/:intent/construction": {
        GET: (req) => projectWait(() => buildView(home, req.params.id, req.params.intent)),
        POST: async (req) => {
          if (fromElsewhere(req) || strangeHost(req)) return onlyForge("start an agent");
          const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
          const { id, intent } = req.params;
          return projectWait(async () => {
            if (body.action === "stop") return stopBuild(home, id, intent);
            if (body.action === "mode") return setBuildMode(home, id, intent, body.mode, UI);
            if (body.action === "merge") return mergeBuild(home, id, intent, body, UI);
            if (body.action === "refresh") return refreshBuild(home, id, intent, UI);
            /* how it would be with these repos; nothing is made */
            if (body.action === "look")
              return buildView(home, id, intent, chosen(home, getIntent(home, id, intent), readRepos(body.repos, UI)));
            const act = body.action === "decide" ? decideUnit : body.action === "evaluate" ? evaluateBuild : startBuild;
            return (await act(home, id, intent, body, UI)).intent;
          });
        },
      },
      "/api/projects/:id/intents/:intent/construction/diff": (req) => {
        const unit = new URL(req.url).searchParams.get("unit") ?? undefined;
        return projectWait(() => buildDiff(home, req.params.id, req.params.intent, unit));
      },
      /* the log, from a line on: the page asks only for what it does not have */
      "/api/projects/:id/intents/:intent/construction/log": (req) => {
        const after = Number(new URL(req.url).searchParams.get("after") ?? 0);
        return projectCall(() =>
          flowEvents(
            home,
            req.params.id,
            getIntent(home, req.params.id, req.params.intent).ref,
            Number.isInteger(after) && after > 0 ? after : 0,
          ),
        );
      },
      /* another agent reads the document that waits for the user; stopping it is the same as stopping the agent */
      "/api/projects/:id/intents/:intent/review": {
        POST: async (req) => {
          if (fromElsewhere(req) || strangeHost(req)) return onlyForge("start an agent");
          const body = (await req.json().catch(() => null)) as { document?: unknown } | null;
          return projectCall(() => startReview(home, req.params.id, req.params.intent, body?.document));
        },
      },
      /* its conversation: everything so far, then each change. A page that reconnects gets everything again. */
      "/api/projects/:id/intents/:intent/agent/events": (req) => {
        if (fromElsewhere(req) || strangeHost(req)) return onlyForge("see it");
        const project = req.params.id;
        let ref: string;
        try {
          ref = getIntent(home, project, req.params.intent).ref;
        } catch {
          return Response.json(fail("not-found", "intent not found"), { status: 404 });
        }
        return eventStream(req, (send) => {
          send("all", {
            view: liveView(home, project, ref),
            items: liveItems(home, project, ref),
            partial: livePartial(home, project, ref),
          });
          return subscribe(home, project, ref, (c) => send("change", c));
        });
      },
      /* the agent's own terminal inside the page (D215): opening it, what it shows, typing, its size, ending it */
      "/api/projects/:id/intents/:intent/terminal": {
        POST: async (req) => {
          if (fromElsewhere(req) || strangeHost(req)) return onlyForge("open a terminal");
          const body = (await req.json().catch(() => null)) as TerminalInput | null;
          return projectCall(() => startTerminal(home, req.params.id, req.params.intent, body ?? {}));
        },
      },
      "/api/projects/:id/intents/:intent/terminal/:term/events": (req) => {
        if (fromElsewhere(req) || strangeHost(req)) return onlyForge("see it");
        const { id, intent, term } = req.params;
        try {
          return eventStream(req, (send) => watchTerminal(home, id, intent, term, (e) => send(e.type, e)));
        } catch {
          return Response.json(fail("not-found", "that terminal is not open"), { status: 404 });
        }
      },
      "/api/projects/:id/intents/:intent/terminal/:term/:act": {
        POST: async (req) => {
          if (fromElsewhere(req) || strangeHost(req)) return onlyForge("use a terminal");
          const { id, intent, term, act } = req.params;
          const b = (await req.json().catch(() => null)) as { data?: unknown; cols?: unknown; rows?: unknown } | null;
          if (act === "input") return projectCall(() => typeInTerminal(home, id, intent, term, b?.data));
          if (act === "size") return projectCall(() => sizeTerminal(home, id, intent, term, b?.cols, b?.rows));
          if (act === "stop") return projectCall(() => stopTerminal(home, id, intent, term));
          return Response.json(fail("not-found", "unknown action"), { status: 404 });
        },
      },
      /* opens a terminal with the agent on the intent; answers with the command to copy too (C16, C18) */
      "/api/projects/:id/intents/:intent/open": {
        POST: async (req) => {
          if (fromElsewhere(req))
            return Response.json(fail("forbidden", "Only the Forge page can open an agent."), { status: 403 });
          const body = (await req.json().catch(() => null)) as { agent?: unknown } | null;
          return projectWait(() => openAgent(home, req.params.id, req.params.intent, body?.agent));
        },
      },
      "/api/projects/:id/intents/:intent/cancel": {
        POST: (req) =>
          projectCall(() => {
            const i = cancelIntent(home, req.params.id, req.params.intent, UI);
            stopLive(home, i.project, i.ref);
            stopBuild(home, i.project, i.ref);
            endTerminalOf(home, i.project, i.ref);
            return i;
          }),
      },
      "/api/projects/:id/intents/:intent/delete": {
        POST: (req) =>
          projectWait(async () => {
            const gone = deleteIntent(home, req.params.id, req.params.intent);
            for (const ref of gone.refs) await closeBuild(home, req.params.id, ref);
            return gone;
          }),
      },
      "/api/projects/:id/deleted-intents/:trash/restore": {
        POST: (req) => projectCall(() => restoreIntent(home, req.params.id, req.params.trash)),
      },
      "/api/projects/:id/intents/:intent/reopen": {
        POST: (req) => projectCall(() => reopenIntent(home, req.params.id, req.params.intent, UI)),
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
          return projectCall(() =>
            updateTask(home, req.params.id, req.params.task, body && typeof body === "object" ? body : {}),
          );
        },
        DELETE: (req) => projectCall(() => deleteTask(home, req.params.id, req.params.task)),
      },
      "/api/projects/:id/tasks/:task/comments": {
        GET: (req) => projectCall(() => listComments(home, req.params.id, req.params.task)),
        POST: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() =>
            addComment(home, req.params.id, req.params.task, body && typeof body === "object" ? body : {}),
          );
        },
      },
      "/api/projects/:id/tasks/:task/comments/:comment": {
        PATCH: async (req) => {
          const body = await req.json().catch(() => null);
          return projectCall(() =>
            editComment(
              home,
              req.params.id,
              req.params.task,
              req.params.comment,
              body && typeof body === "object" ? body : {},
            ),
          );
        },
        DELETE: (req) => projectCall(() => deleteComment(home, req.params.id, req.params.task, req.params.comment)),
      },
      /* the files of every project and of none */
      "/api/files": {
        GET: () =>
          projectCall(() =>
            Object.fromEntries(
              [...looseIds(home), ...readProjects(home).map((p) => p.id)].map((id) => [id, filesPage(id)]),
            ),
          ),
      },
      "/api/files/transfer": {
        POST: async (req) => {
          if (fromElsewhere(req)) return onlyForge("change files");
          const b = await req.json().catch(() => null);
          return projectCall(() => transferFile(home, b && typeof b === "object" ? b : {}));
        },
      },
      /* a project's own files (src/projects/files.ts), and the rest of its folder (explorer.ts) */
      "/api/projects/:id/files": {
        GET: (req) => projectCall(() => filesPage(req.params.id)),
        /* the file's raw bytes; its name and folder in the address */
        POST: async (req) => {
          if (fromElsewhere(req)) return onlyForge("add files");
          const q = new URL(req.url).searchParams;
          return projectWait(() =>
            addFile(
              home,
              req.params.id,
              {
                folder: q.get("folder") ?? "",
                name: q.get("name"),
                size: Number(req.headers.get("content-length")) || undefined,
              },
              req.body,
            ),
          );
        },
      },
      /* one folder of the implementation folder */
      "/api/projects/:id/files/code": {
        GET: (req) => projectCall(() => listCode(home, req.params.id, new URL(req.url).searchParams.get("dir"))),
      },
      /* in the system's file manager */
      "/api/projects/:id/files/reveal": {
        POST: async (req) => {
          if (fromElsewhere(req)) return onlyForge("open folders");
          const b = (await req.json().catch(() => null)) as { path?: unknown } | null;
          return projectCall(() => {
            const { at, folder } = onDisk(home, req.params.id, typeof b?.path === "string" ? b.path : "");
            reveal(at, folder);
            return { path: at };
          });
        },
      },
      "/api/projects/:id/files/raw": {
        GET: (req) => {
          const q = new URL(req.url).searchParams;
          try {
            const path = q.get("path") ?? "";
            const file = path.startsWith(":")
              ? placeFile(home, req.params.id, path)
              : fileAt(home, req.params.id, path).file;
            return serveFile(file, {
              range: req.headers.get("range"),
              download: q.has("download"),
              lasting: q.has("v"),
            });
          } catch (e) {
            return refused(e);
          }
        },
      },
      "/api/projects/:id/files/:action": {
        POST: async (req) => {
          if (fromElsewhere(req)) return onlyForge("change files");
          const actions = new Map<string, (home: string, id: string, input: Record<string, unknown>) => unknown>([
            ["folder", addFolder],
            ["move", moveFile],
            ["order", orderFiles],
            ["delete", deleteFile],
            ["restore", restoreFile],
          ]);
          const run = actions.get(req.params.action);
          if (!run) return Response.json(fail("not-found", "no such action"), { status: 404 });
          const b = await req.json().catch(() => null);
          return projectCall(() => run(home, req.params.id, b && typeof b === "object" ? b : {}));
        },
      },
      /* notes: plain markdown in projects/<id>/notes/ (src/projects/notes.ts) */
      "/api/projects/:id/notes": { GET: (req) => projectCall(() => listNotes(home, req.params.id)) },
      "/api/projects/:id/notes/file": {
        GET: (req) => projectCall(() => readNote(home, req.params.id, new URL(req.url).searchParams.get("path"))),
        POST: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => createNote(home, req.params.id, b ?? {}));
        },
        PUT: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => saveNote(home, req.params.id, b ?? {}));
        },
      },
      "/api/projects/:id/notes/folder": {
        POST: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => createFolder(home, req.params.id, b ?? {}));
        },
      },
      "/api/projects/:id/notes/move": {
        POST: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => moveNote(home, req.params.id, b ?? {}));
        },
      },
      "/api/projects/:id/notes/order": {
        PUT: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => reorderNotes(home, req.params.id, b ?? {}));
        },
      },
      "/api/notes/transfer": {
        POST: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => transferNote(home, b ?? {}));
        },
      },
      "/api/projects/:id/notes/delete": {
        POST: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => deleteNote(home, req.params.id, b ?? {}));
        },
      },
      "/api/projects/:id/notes/restore": {
        POST: async (req) => {
          const b = await req.json().catch(() => ({}));
          return projectCall(() => restoreNote(home, req.params.id, b ?? {}));
        },
      },
      /* images in notes: upload the raw bytes with their Content-Type; read by name */
      "/api/projects/:id/notes/image": {
        POST: async (req) => {
          const bytes = new Uint8Array(await req.arrayBuffer());
          const note = new URL(req.url).searchParams.get("note") ?? "";
          return projectCall(() =>
            saveNoteImage(home, req.params.id, req.headers.get("content-type") ?? "", bytes, note),
          );
        },
        GET: (req) => {
          try {
            const { file } = noteImageFile(home, req.params.id, new URL(req.url).searchParams.get("name"));
            /* not kept for good: a deleted image's name can be another's */
            return serveFile(file, { range: null, download: false, lasting: false });
          } catch (e) {
            if (e instanceof ProjectError)
              return Response.json(fail(e.code, e.message), { status: PROJECT_STATUS[e.code] });
            throw e;
          }
        },
      },
      "/api/projects/:id/notes/search": {
        GET: (req) => projectCall(() => searchNotes(home, req.params.id, new URL(req.url).searchParams.get("q"))),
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
          return projectCall(() =>
            writeSettings(home, req.params.id, body && typeof body === "object" ? body : {}, usableAgents()),
          );
        },
      },
      /* the system's folder dialog, for the page's "Browse" buttons; it answers when the user closes it */
      "/api/pick-folder": {
        GET: () => Response.json(ok({ available: canPick() })),
        POST: async (req) => {
          if (fromElsewhere(req))
            return Response.json(fail("forbidden", "Only the Forge page can open a dialog."), { status: 403 });
          const body = (await req.json().catch(() => null)) as { start?: unknown; title?: unknown } | null;
          const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 1000) : "");
          try {
            const path = await pickFolder(text(body?.title) || "Forge", expand(text(body?.start)) || null);
            return Response.json(ok({ path: path && tilde(resolve(path)) }));
          } catch (e) {
            return Response.json(fail("no-dialog", (e as Error).message), { status: 409 });
          }
        },
      },
      "/api/projects/:id/detect": {
        POST: async (req) => {
          const body = (await req.json().catch(() => null)) as { folder?: unknown } | null;
          return projectCall(() => {
            readSettings(home, req.params.id);
            return { repos: detectRepos(body?.folder, req.params.id) };
          });
        },
      },
      "/api/projects/:id/image": {
        GET: (req) => {
          try {
            const file = projectImagePath(home, req.params.id);
            return existsSync(file)
              ? new Response(Bun.file(file), { headers: { "Content-Type": "image/webp", "Cache-Control": "no-cache" } })
              : new Response(null, { status: 404 });
          } catch {
            return new Response(null, { status: 404 });
          }
        },
        PUT: async (req) => {
          const bytes = new Uint8Array(await req.arrayBuffer());
          if (bytes.length > AVATAR_MAX || !isWebp(bytes))
            return Response.json(fail("invalid-image", "The image must be a WebP under 512 KB."), { status: 400 });
          return projectCall(() => {
            writeFileSync(projectImagePath(home, req.params.id), bytes);
            logActivity(home, req.params.id, { kind: "project.image", to: "set" });
            return {};
          });
        },
        DELETE: (req) =>
          projectCall(() => {
            const file = projectImagePath(home, req.params.id);
            if (existsSync(file)) logActivity(home, req.params.id, { kind: "project.image", to: "removed" });
            rmSync(file, { force: true });
            return {};
          }),
      },
      "/api/projects/:id": {
        PATCH: async (req) => {
          const body = (await req.json().catch(() => null)) as { patch?: unknown; mtime?: number } | null;
          return projectCall(() => ({ mtime: updateProject(home, req.params.id, body?.patch, body?.mtime) }));
        },
      },
      "/api/avatar": {
        GET: () =>
          existsSync(avatarFile(home))
            ? new Response(Bun.file(avatarFile(home)), {
                headers: { "Content-Type": "image/webp", "Cache-Control": "no-cache" },
              })
            : new Response(null, { status: 404 }),
        PUT: async (req) => {
          const bytes = new Uint8Array(await req.arrayBuffer());
          if (bytes.length > AVATAR_MAX || !isWebp(bytes))
            return Response.json(fail("invalid-avatar", "The photo must be a WebP image under 512 KB."), {
              status: 400,
            });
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
            let lastSyncRunning = isSyncRunning(home);
            const configMtime = () => {
              const m = (f: string) => {
                try {
                  return statSync(f).mtimeMs;
                } catch {
                  return 0;
                }
              };
              return (
                m(join(home, "config.toml")) +
                m(avatarFile(home)) +
                m(join(home, "local", "machine.toml")) +
                m(join(home, "local", "sync.json"))
              ); // machine name & sync state show everywhere
            };
            let day = new Date().toDateString();
            let beat = 0;
            const tick = () => {
              try {
                const sig = `${homeSignature(home)} s:${summaryVersion()} r:${reviewsVersion()} b:${buildVersion()}`;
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
                const syncRunning = isSyncRunning(home);
                if (syncRunning !== lastSyncRunning) {
                  lastSyncRunning = syncRunning;
                  controller.enqueue(enc.encode(`event: sync\ndata: {}\n\n`));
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
              try {
                controller.close();
              } catch {}
            });
          },
          cancel() {
            clearInterval(timer);
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          },
        });
      },
    },
    /* everything that is not /api: the page and its assets (the Next static export, src/ui-server/static.ts) */
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.startsWith("/api/") || req.method !== "GET") return new Response("Not found", { status: 404 });
      return page(decodeURIComponent(path));
    },
  });
  if (app) endWithApp(home, stopAutoSync); // only once the port is ours
  return server;
}
