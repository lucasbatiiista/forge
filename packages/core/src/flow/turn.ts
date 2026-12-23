/* One turn of an agent inside the page (D211), whatever its program: live.ts keeps the conversation, the queue and the
   state; a driver starts the program, says what it does and stops it. */
import { relative } from "node:path";
import type { LiveItem, LiveUsage } from "./types.ts";

export type NewItem = Omit<LiveItem, "id" | "at">;

export type TurnInput = {
  home: string;
  project: string;
  cwd: string;
  folders: string[]; // the project's other folders
  session: string | null; // to go on with
  message: string;
  tools: string[]; // Forge's tools for this turn, and no other
  /* one answer and nothing kept (llm/agent.ts): its own instructions, and the arguments of its own MCP server */
  once?: { system: string; server: string[] };
};
export type TurnEvents = {
  session: (id: string) => void;
  apiKey: (yes: boolean) => void;
  usage: (u: LiveUsage) => void;
  item: (x: NewItem) => void;
  partial: (text: string) => void; // what it is saying, so far
};
/* `lost`: it no longer has that session, and did nothing */
export type TurnEnd = { failure: string | null; lost?: boolean };
export type Driver = {
  pid: number;
  end: Promise<TurnEnd>;
  /* asks it to stop, as Esc does in its terminal */
  stop: () => void;
  kill: () => void;
};

/* the page says it in the user's language */
export const NOT_SIGNED_IN = "not-signed-in";
export const ACTED_ALONE = "acted-alone";

/* Forge's server in a conversation of the page, by a name of its own: the user may have `forge` registered, with every
   tool and other permissions */
export const PAGE_SERVER = "forge_page";

export const ONCE = `Your tools are in the MCP server ${PAGE_SERVER}; when you do not see them, look for them with tool_search if you have it. Use no other tool: no shell, files or web. Nobody is there to answer you: your last message is the whole answer.`;

/* a call to it, in Forge's words */
export function pageTool(tool: string, args: unknown): NewItem {
  const v = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  if (tool === "read_file") return { kind: "tool", tool: "read", text: String(v.path ?? "") };
  if (tool === "list_files" || tool === "search_files")
    return { kind: "tool", tool: "search", text: String(v.text ?? v.pattern ?? v.path ?? ".") };
  return { kind: "tool", tool, text: "" };
}

export const EMBEDDED = `You run inside the Forge page of this intent, not in a terminal. Beside this conversation the page shows the intent, and it draws questions, suggestions and lists as forms the user fills in or confirms. So after you deliver something, do not repeat it here: end with one short sentence. Do not tell the user to open the Forge UI, a terminal or another agent. When next_step says to ask the user, the page is already asking: stop there, unless the user wrote to you. Record a decision or an answer only from what the user wrote in this conversation. You can read the project's files and cannot change them.`;

/* a file or folder as the user knows it: from the project's implementation folder */
export function near(cwd: string, path: string): string {
  if (!path) return "";
  const r = relative(cwd, path) || ".";
  return r.startsWith("..") ? path : r;
}

/* a Forge started from inside an agent's own terminal must not look like a part of that session */
export const agentEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "CLAUDECODE"));

/* each line of a program's output that is a JSON object */
export async function eachMessage(out: ReadableStream<Uint8Array>, read: (m: Record<string, any>) => void) {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of out) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        continue; // a line that is not a message
      }
      if (typeof m === "object" && m !== null) read(m as Record<string, any>);
    }
  }
}
