/* The desktop app's side of `forge ui --app` (D235, packages/desktop): the app starts this process and holds its stdin
   open. When the app ends, in any way (closed, crashed, killed), stdin ends and so does Forge, like in an update: agents
   first, and never in the middle of a sync. */

import { liveTurns, stopAllLive } from "../flow/live.ts";
import { openTerminals } from "../flow/terminal.ts";
import { runningBuilds } from "../flow/units.ts";
import { runningAnswers, stopAgentAnswers } from "../llm/agent.ts";
import { syncIdle } from "../sync/sync.ts";

const SYNC_WAIT_MS = 8_000; // a git run that hangs must not keep Forge alive

/* something would be cut if Forge ended now: the app asks before closing */
export const isBusy = () => liveTurns() + openTerminals() + runningBuilds() + runningAnswers() > 0;

/* ends what runs inside this process, before it ends or becomes its new version */
export async function windDown(home: string, stopAutoSync: () => void): Promise<void> {
  stopAllLive();
  stopAgentAnswers();
  stopAutoSync();
  await syncIdle(home);
}

let held = false;
/* the app holds this process: an update has to start the new version the same way */
export const heldByApp = () => held;

export function endWithApp(home: string, stopAutoSync: () => void): void {
  held = true;
  let ending = false;
  const end = async () => {
    if (ending) return;
    ending = true;
    await Promise.race([windDown(home, stopAutoSync), Bun.sleep(SYNC_WAIT_MS)]);
    process.exit(0);
  };
  process.stdin.on("end", end);
  process.stdin.on("close", end);
  process.stdin.on("error", end);
  process.stdin.resume();
}
