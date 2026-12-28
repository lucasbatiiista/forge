/* A `claude` that does what plan.json, in the folder of the test, says for each turn, and writes down in calls.jsonl what
   it was asked. */

/* each turn takes the next move of its role: files to write, what to say, or how to fail */
export const fakeClaude = (root: string) => `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "mcp" || args[0] === "--version") process.exit(0);
const root = ${JSON.stringify(root)};
const after = (f) => args[args.indexOf(f) + 1] ?? "";
const say = (o) => console.log(JSON.stringify({ session_id: args.includes("--resume") ? after("--resume") : "s-" + process.pid, ...o }));
let left = "";
process.stdin.on("data", async (d) => {
  left += d;
  const lines = left.split("\\n");
  left = lines.pop();
  for (const l of lines) {
    const m = JSON.parse(l);
    if (m.type === "control_request") { say({ type: "result", subtype: "success", is_error: false, result: "" }); process.exit(0); }
    await play(m.message.content);
  }
});
process.stdin.on("end", () => process.exit(0));
async function play(text) {
  const system = args.includes("--system-prompt") ? after("--system-prompt") : "";
  const role = system.includes("what was agreed: with all") ? "whole-spec" : system.includes("how the parts fit") ? "whole-code"
    : system.includes("what was agreed: does") ? "review-spec" : system.includes("is the code:") ? "review-code"
    : system ? "review-tests" : text.includes("Write the acceptance tests of this work unit") || /The tests? you wrote pass/.test(text) ? "tests" : "code";
  const plan = JSON.parse(readFileSync(root + "/plan.json", "utf8"));
  /* reviewers run together: the last line may be one another is still writing */
  const n = existsSync(root + "/calls.jsonl") ? readFileSync(root + "/calls.jsonl", "utf8").split("\\n").slice(0, -1).filter((l) => JSON.parse(l).role === role).length : 0;
  appendFileSync(root + "/calls.jsonl", JSON.stringify({ role, text, args, cwd: process.cwd() }) + "\\n");
  const moves = plan[role] ?? [];
  const move = moves[Math.min(n, moves.length - 1)] ?? {};
  say({ type: "system", subtype: "init", apiKeySource: "none" });
  if (move.fail) return say({ type: "result", subtype: "success", is_error: true, result: move.fail });
  if (move.wait) await Bun.sleep(20000);
  for (const [f, body] of Object.entries(move.files ?? {})) {
    mkdirSync(dirname(resolve(f)), { recursive: true });
    writeFileSync(f, body);
    say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: process.cwd() + "/" + f } }] } });
  }
  const said = move.say ?? (/^(review|whole)/.test(role) ? '{"findings": [], "risk": ""}' : "done");
  say({ type: "assistant", message: { content: [{ type: "text", text: said }] } });
  say({ type: "result", subtype: "success", is_error: false, result: said });
}
`;
