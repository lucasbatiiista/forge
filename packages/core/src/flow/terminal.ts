/* The agent's own terminal inside the page (D215): the same `forge continue <intent>` that a terminal window would run,
   on a pseudo-terminal of the UI's server, for every agent. One for each intent; it outlives the page that shows it, and
   ends with Forge. Whoever writes to it can make the agent do anything the user can: every call needs the terminal's
   own id, which only the page that may read Forge's answers knows. */
import { resolve } from "node:path";
import { ProjectError } from "../projects/projects.ts";
import { chooseAgent, continueCommand, folderOf, openable, rememberAgent } from "./agents.ts";
import { getIntent } from "./intents.ts";
import { chooseFor, chosenFor, endWithForge, keepChoice, keyOf, liveView, TERMINAL, tellView } from "./live.ts";
import type { TerminalEvent } from "./types.ts";

const MAX_TERMINALS = 4;
const KEEP_BYTES = 512 * 1024; // what a page that comes back gets again
const INPUT_MAX = 200_000;
const KILL_MS = 2_000;

type Terminal = {
  id: string;
  home: string;
  project: string;
  ref: string;
  agent: string;
  proc: Bun.Subprocess;
  pty: Bun.Terminal;
  kept: Uint8Array[];
  size: number;
  viewer: ((e: TerminalEvent) => void) | null;
  seen: boolean; // a page showed it already
  stopped: boolean;
};
const open = new Map<string, Terminal>();
export const openTerminals = () => open.size;

/* Bun has no pseudo-terminal on Windows */
export const canTerminal = process.platform !== "win32";
export const terminalOf = (home: string, project: string, ref: string) =>
  open.get(keyOf(home, project, ref))?.id ?? null;

const within = (n: unknown, min: number, max: number, or: number) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : or;
const cols = (n: unknown) => within(n, 20, 500, 100);
const rows = (n: unknown) => within(n, 5, 200, 28);

export type TerminalInput = { agent?: unknown; cols?: unknown; rows?: unknown };

/* Opens it, or answers with the one that is open. Like any terminal, it takes the intent over from the page's chat. */
export function startTerminal(home: string, project: string, wanted: unknown, input: TerminalInput): { id: string } {
  if (!canTerminal) throw new ProjectError("unsupported", "a terminal inside the page does not run on Windows yet");
  const i = getIntent(home, project, wanted);
  openable(i);
  const key = keyOf(home, project, i.ref);
  const agent = chooseAgent(home, project, input.agent);
  const before = open.get(key);
  if (before && before.agent === agent.id && !before.stopped) return { id: before.id };
  /* two on the same session would write over each other */
  if (["running", "stopping"].includes(liveView(home, project, i.ref).state))
    throw new ProjectError("invalid", "the agent is working on this intent inside Forge; stop it first");
  if (open.size - (before ? 1 : 0) >= MAX_TERMINALS)
    throw new ProjectError("invalid", `${MAX_TERMINALS} terminals are already open; end one first`);
  const cwd = folderOf(home, project);
  if (before) end(before);
  endWithForge();

  const t: Omit<Terminal, "proc" | "pty"> & Partial<Pick<Terminal, "proc" | "pty">> = {
    id: crypto.randomUUID(),
    home,
    project,
    ref: i.ref,
    agent: agent.id,
    kept: [],
    size: 0,
    viewer: null,
    seen: false,
    stopped: false,
  };
  /* a Forge started from inside an agent's own terminal must not look like a part of that session */
  const env: Record<string, string | undefined> = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
  env.FORGE_HOME = resolve(home);
  delete env.CLAUDECODE;
  const proc = Bun.spawn(continueCommand(i, agent.id), {
    cwd,
    env,
    terminal: {
      cols: cols(input.cols),
      rows: rows(input.rows),
      data(_, piece) {
        const bytes = new Uint8Array(piece); // Bun may use its buffer again
        t.kept.push(bytes);
        t.size += bytes.length;
        while (t.size > KEEP_BYTES && t.kept.length > 1) t.size -= t.kept.shift()!.length;
        t.viewer?.({ type: "data", data: Buffer.from(bytes).toString("base64") });
      },
    },
  });
  t.proc = proc;
  t.pty = proc.terminal!;
  const term = t as Terminal;
  open.set(key, term);
  rememberAgent(home, project, agent.id);
  keepChoice(home, project, i.ref, agent.inside ? agent.id + TERMINAL : agent.id);
  void proc.exited.then(async (code) => {
    await Bun.sleep(30); // its last words
    if (open.get(key) === term) {
      open.delete(key);
      backToPage(term);
    }
    if (!term.pty.closed) term.pty.close();
    term.viewer?.({ type: "end", code: proc.signalCode ? null : code, stopped: term.stopped });
    term.viewer = null;
    tellView(home, project, i.ref);
  });
  return { id: term.id };
}

/* it ended here, and did not go to a window of its own: the page's chat is where the agent goes on again */
function backToPage(t: Terminal) {
  try {
    if (chosenFor(t.home, t.project, t.ref) === t.agent + TERMINAL) chooseFor(t.home, t.project, t.ref, t.agent);
  } catch {
    /* the intent was canceled or went away meanwhile */
  }
}

function find(home: string, project: string, wanted: unknown, id: unknown): Terminal {
  const t = open.get(keyOf(home, project, getIntent(home, project, wanted).ref));
  if (!t || typeof id !== "string" || t.id !== id) throw new ProjectError("not-found", "that terminal is not open");
  return t;
}

/* the page that shows it: the newest one, since two of different sizes would fight over it */
export function watchTerminal(
  home: string,
  project: string,
  wanted: unknown,
  id: unknown,
  viewer: (e: TerminalEvent) => void,
): () => void {
  const t = find(home, project, wanted, id);
  t.viewer?.({ type: "taken" });
  t.viewer = viewer;
  viewer({ type: "all", data: Buffer.concat(t.kept).toString("base64"), first: !t.seen });
  t.seen = true;
  return () => {
    if (t.viewer === viewer) t.viewer = null;
  };
}

export function typeInTerminal(home: string, project: string, wanted: unknown, id: unknown, data: unknown) {
  const t = find(home, project, wanted, id);
  if (typeof data !== "string" || data.length > INPUT_MAX)
    throw new ProjectError("invalid", `what is typed is a text of up to ${INPUT_MAX} characters`);
  if (!t.pty.closed) t.pty.write(data);
  return { written: true };
}

export function sizeTerminal(home: string, project: string, wanted: unknown, id: unknown, c: unknown, r: unknown) {
  const t = find(home, project, wanted, id);
  if (!t.pty.closed) t.pty.resize(cols(c), rows(r));
  return { cols: cols(c), rows: rows(r) };
}

/* as closing its window does: the agent and what it started get the hang-up; what ignores it is ended */
function end(t: Terminal) {
  if (t.stopped) return;
  t.stopped = true;
  const { pid } = t.proc;
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s); // the whole session's group
    } catch {
      t.proc.kill(s);
    }
  };
  signal("SIGHUP");
  if (!t.pty.closed) t.pty.close();
  const later = setTimeout(() => signal("SIGKILL"), KILL_MS);
  void t.proc.exited.then(() => clearTimeout(later));
}

export function stopTerminal(home: string, project: string, wanted: unknown, id: unknown) {
  end(find(home, project, wanted, id));
  return { stopped: true };
}

/* the page's chat takes the intent back, or the intent is canceled */
export function endTerminalOf(home: string, project: string, ref: string) {
  const t = open.get(keyOf(home, project, ref));
  if (t) {
    open.delete(keyOf(home, project, ref));
    end(t);
  }
}

export function stopAllTerminals() {
  for (const [key, t] of [...open]) {
    end(t);
    /* Forge is leaving: nobody is here to do it when the agent ends */
    open.delete(key);
    backToPage(t);
  }
}
