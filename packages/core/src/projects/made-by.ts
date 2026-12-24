/* Who creates what: an item an agent created keeps the agent's name in `made_by` (tasks, comments, notes, projects and
   intents in their own file; a saved file in a hidden one beside it), and one the user created has none. It says who
   created the item, not who changed it last: that is in the activity.
   The name is never an argument: the MCP server runs each tool as the agent on the other side (`asAgent`), and whatever
   writes asks `agentNow`. The page and the terminal run outside of it, so nothing they send can claim an agent. */
import { AsyncLocalStorage } from "node:async_hooks";

const agent = new AsyncLocalStorage<string>();
export const asAgent = <T>(name: string, run: () => T): T => agent.run(name, run);
export const agentNow = (): string | null => agent.getStore() ?? null;

/* what a file says; anything else in it is nobody's name */
export const madeByIn = (v: unknown): string | null =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused on purpose
  typeof v === "string" && v.trim() && v.length <= 60 && !/[\u0000-\u001f]/.test(v) ? v.trim() : null;
