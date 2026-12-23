/* The LLM Forge uses for small drafting jobs (e.g. a project's summary). Set per machine, since the model or the key
   lives on the machine: [llm] in local/machine.toml (provider, base_url, model, api_key_env), or the user's own agent
   with their subscription (provider "agent", agent; llm/agent.ts runs it, llm/ask.ts picks). Local by default
   (Ollama, LM Studio, llama.cpp: any server with the OpenAI chat API); hosted providers take an API key, which never
   goes into a file: the OS keychain when this machine has one, or an environment variable (D13 covers the coding
   agents, which use the subscription; a drafting model may use a key). Two adapters: the OpenAI chat API, and the
   Anthropic Messages API through the official SDK. */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { writeTomlSection } from "../profile/profile.ts";

export const PROVIDERS = {
  local: {
    name: "Local server",
    baseUrl: "http://127.0.0.1:11434/v1",
    protocol: "openai",
    keyEnv: null,
    needsKey: false,
  },
  openai: {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai",
    keyEnv: "OPENAI_API_KEY",
    needsKey: true,
  },
  anthropic: {
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    protocol: "anthropic",
    keyEnv: "ANTHROPIC_API_KEY",
    needsKey: true,
  },
  gemini: {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    protocol: "openai",
    keyEnv: "GEMINI_API_KEY",
    needsKey: true,
  },
  openrouter: {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai",
    keyEnv: "OPENROUTER_API_KEY",
    needsKey: true,
  },
  custom: { name: "Other (OpenAI API)", baseUrl: "", protocol: "openai", keyEnv: null, needsKey: false },
} as const;
export type Provider = keyof typeof PROVIDERS;
const isProvider = (v: unknown): v is Provider => typeof v === "string" && v in PROVIDERS;

export type ApiConfig = { provider: Provider; baseUrl: string; model: string; keyEnv: string | null };
export type LlmConfig = ApiConfig | { provider: "agent"; agent: string };
type Conn = { provider: Provider; baseUrl: string; apiKey: string | null };
export class LlmError extends Error {
  constructor(
    public code:
      | "not-configured"
      | "unreachable"
      | "invalid"
      | "bad-answer"
      | "no-key"
      | "not-signed-in"
      | "not-installed",
    message: string,
  ) {
    super(message);
  }
}

/* where local servers usually listen */
export const KNOWN_LOCAL = [
  { name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  { name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
  { name: "llama.cpp", baseUrl: "http://127.0.0.1:8080/v1" },
];

const machineFile = (home: string) => join(home, "local", "machine.toml");
const ENV_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;

export function readLlm(home: string): LlmConfig | null {
  const file = machineFile(home);
  if (!existsSync(file)) return null;
  try {
    const llm = (Bun.TOML.parse(readFileSync(file, "utf8")) as { llm?: Record<string, unknown> }).llm;
    if (llm?.provider === "agent")
      return typeof llm.agent === "string" && llm.agent ? { provider: "agent", agent: llm.agent } : null;
    if (!llm || typeof llm.base_url !== "string" || typeof llm.model !== "string" || !llm.base_url || !llm.model)
      return null;
    const provider = isProvider(llm.provider) ? llm.provider : "local"; // older files had no provider
    const keyEnv = typeof llm.api_key_env === "string" && ENV_RE.test(llm.api_key_env) ? llm.api_key_env : null;
    return { provider, baseUrl: llm.base_url, model: llm.model, keyEnv };
  } catch {
    return null;
  }
}

export function cleanBaseUrl(v: unknown): string {
  if (typeof v !== "string" || v.length > 300) throw new LlmError("invalid", "invalid address");
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    throw new LlmError("invalid", "invalid address");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new LlmError("invalid", "invalid address");
  return u.toString().replace(/\/+$/, "");
}

/* ---------- the API key: keychain, or an environment variable; never a file ---------- */

const secretName = (p: Provider) => ({ service: "forge", name: `llm-${p}` });
let keychainOk: boolean | undefined;
export async function keychainAvailable(): Promise<boolean> {
  if (keychainOk === undefined) {
    try {
      await Bun.secrets.get(secretName("local"));
      keychainOk = true;
    } catch {
      keychainOk = false;
    }
  }
  return keychainOk;
}

export type KeySource = { kind: "env"; name: string } | { kind: "keychain" } | null;

async function findKey(provider: Provider, keyEnv: string | null): Promise<{ key: string; source: KeySource } | null> {
  for (const name of [keyEnv, PROVIDERS[provider].keyEnv]) {
    if (name && process.env[name]) return { key: process.env[name]!, source: { kind: "env", name } };
  }
  if (await keychainAvailable()) {
    const key = await Bun.secrets.get(secretName(provider)).catch(() => null);
    if (key) return { key, source: { kind: "keychain" } };
  }
  return null;
}

export async function keySource(cfg: LlmConfig | null): Promise<KeySource> {
  return cfg && cfg.provider !== "agent" ? ((await findKey(cfg.provider, cfg.keyEnv))?.source ?? null) : null;
}

/* ---------- reading and writing the setting ---------- */

/* `agents`: the ones installed here that can answer */
export async function writeLlm(
  home: string,
  input: Record<string, unknown>,
  agents: string[] = [],
): Promise<LlmConfig | null> {
  if (input.provider !== "agent" && (input.baseUrl === "" || input.baseUrl === null)) {
    writeTomlSection(machineFile(home), "llm", "");
    return null;
  }
  if (input.provider === "agent") {
    const { agent } = input;
    if (typeof agent !== "string" || !agents.includes(agent))
      throw new LlmError("invalid", `pick an agent installed here${agents.length ? `: ${agents.join(", ")}` : ""}`);
    writeTomlSection(machineFile(home), "llm", `provider = "agent"\nagent = ${JSON.stringify(agent)}`);
    return { provider: "agent", agent };
  }
  const provider = isProvider(input.provider) ? input.provider : "local";
  const baseUrl = cleanBaseUrl(input.baseUrl ?? PROVIDERS[provider].baseUrl); // the page always says it
  if (typeof input.model !== "string" || !input.model.trim() || input.model.length > 200)
    throw new LlmError("invalid", "pick a model");
  const model = input.model.trim();
  const keyEnv = typeof input.keyEnv === "string" && input.keyEnv.trim() ? input.keyEnv.trim() : null;
  if (keyEnv && !ENV_RE.test(keyEnv)) throw new LlmError("invalid", "invalid variable name");
  /* a new key goes to the keychain first, so a refusal leaves the file as it was */
  if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    if (!(await keychainAvailable())) throw new LlmError("no-key", "this machine has no keychain");
    await Bun.secrets.set({ ...secretName(provider), value: input.apiKey.trim() });
  } else if (input.clearKey === true && (await keychainAvailable())) {
    await Bun.secrets.delete(secretName(provider)).catch(() => {});
  }
  const lines = [
    `provider = ${JSON.stringify(provider)}`,
    `base_url = ${JSON.stringify(baseUrl)}`,
    `model = ${JSON.stringify(model)}`,
  ];
  if (keyEnv) lines.push(`api_key_env = ${JSON.stringify(keyEnv)}`);
  writeTomlSection(machineFile(home), "llm", lines.join("\n"));
  return { provider, baseUrl, model, keyEnv };
}

/* the connection to test or use: a key typed in the page (not saved yet) wins over the stored one */
export async function connection(input: Record<string, unknown>, saved: LlmConfig | null): Promise<Conn> {
  const provider = isProvider(input.provider) ? input.provider : "local";
  const baseUrl = cleanBaseUrl(input.baseUrl);
  const keyEnv =
    typeof input.keyEnv === "string" && ENV_RE.test(input.keyEnv.trim())
      ? input.keyEnv.trim()
      : saved && saved.provider !== "agent" && saved.provider === provider
        ? saved.keyEnv
        : null;
  const typed = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : null;
  return { provider, baseUrl, apiKey: typed ?? (await findKey(provider, keyEnv))?.key ?? null };
}

function anthropicClient(c: Conn, timeout: number) {
  /* without a key here the SDK still finds ANTHROPIC_API_KEY or an `ant auth login` sign-in */
  return new Anthropic({ ...(c.apiKey ? { apiKey: c.apiKey } : {}), baseURL: c.baseUrl, timeout, maxRetries: 1 });
}

function anthropicError(e: unknown, c: Conn): LlmError {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new LlmError("no-key", "the API key was refused");
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new LlmError("unreachable", "the model took too long");
  if (e instanceof Anthropic.APIError && e.status)
    return new LlmError("unreachable", `${c.baseUrl} answered ${e.status}: ${e.message.slice(0, 200)}`);
  if (e instanceof Error && /credentials|api key|apiKey|authToken/i.test(e.message))
    return new LlmError("no-key", "no API key on this machine");
  return new LlmError("unreachable", `no answer from ${c.baseUrl}`);
}

const authHeaders = (c: Conn): Record<string, string> => (c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {});

/* the models a server offers; also the connection test */
export async function listModels(c: Conn, timeoutMs = 6000): Promise<string[]> {
  if (PROVIDERS[c.provider].protocol === "anthropic") {
    try {
      const ids: string[] = [];
      for await (const m of anthropicClient(c, timeoutMs).models.list({ limit: 100 })) ids.push(m.id);
      return ids;
    } catch (e) {
      throw anthropicError(e, c);
    }
  }
  if (PROVIDERS[c.provider].needsKey && !c.apiKey) throw new LlmError("no-key", "no API key on this machine");
  let r: Response;
  try {
    r = await fetch(`${c.baseUrl}/models`, { headers: authHeaders(c), signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new LlmError("unreachable", `no answer from ${c.baseUrl}`);
  }
  if (r.status === 401 || r.status === 403) throw new LlmError("no-key", "the API key was refused");
  if (!r.ok) throw new LlmError("unreachable", `${c.baseUrl} answered ${r.status}`);
  const body = (await r.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
  let ids = (body?.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
  /* OpenAI lists embeddings, audio, image and moderation models too: keep the chat ones */
  if (c.provider === "openai")
    ids = ids.filter((id) => /^(gpt|o\d|chatgpt)/.test(id) && !/audio|realtime|image|transcribe|tts|search/.test(id));
  if (c.provider === "gemini")
    ids = ids
      .map((id) => id.replace(/^models\//, ""))
      .filter((id) => /gemini/.test(id) && !/embedding|image|tts/.test(id));
  return ids.sort();
}

/* the known local servers that answer right now, with their models */
export async function detectLocal(): Promise<{ name: string; baseUrl: string; models: string[] }[]> {
  const found = await Promise.all(
    KNOWN_LOCAL.map(async (s) => {
      try {
        return { ...s, models: await listModels({ provider: "local", baseUrl: s.baseUrl, apiKey: null }, 1500) };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((x): x is NonNullable<typeof x> => x !== null);
}

/* the outer JSON object of a model's answer, tolerant of thinking aloud and of wrapping */
export function parseObject(content: string): Record<string, unknown> {
  const text = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    const v = JSON.parse(json);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    /* fall through */
  }
  throw new LlmError("bad-answer", "the model's answer was not the expected JSON");
}

/* Claude models that take server-side fallbacks on a refusal (the API re-runs the request on another model) */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;

/* one request asking for a JSON object back */
export async function chatJson(
  _home: string,
  cfg: ApiConfig,
  system: string,
  user: string,
  timeoutMs = 240_000,
): Promise<Record<string, unknown>> {
  const c = await connection({ provider: cfg.provider, baseUrl: cfg.baseUrl, keyEnv: cfg.keyEnv ?? undefined }, cfg);
  if (PROVIDERS[cfg.provider].protocol === "anthropic") {
    try {
      const res = await anthropicClient(c, timeoutMs).beta.messages.create({
        model: cfg.model,
        max_tokens: 16000,
        system,
        messages: [{ role: "user", content: user }],
        output_config: { effort: "low" }, // a short draft: no need for long reasoning
        ...(FALLBACK_MODELS.test(cfg.model)
          ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
          : {}),
      });
      if (res.stop_reason === "refusal") throw new LlmError("bad-answer", "the model declined to answer");
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      return parseObject(text);
    } catch (e) {
      if (e instanceof LlmError) throw e;
      throw anthropicError(e, c);
    }
  }
  if (PROVIDERS[cfg.provider].needsKey && !c.apiKey) throw new LlmError("no-key", "no API key on this machine");
  const local = cfg.provider === "local" || cfg.provider === "custom";
  let r: Response;
  try {
    r = await fetch(`${c.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(c) },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(local ? { temperature: 0.3 } : {}), // some hosted reasoning models refuse a non-default temperature
        stream: false,
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new LlmError(
      "unreachable",
      (e as Error).name === "TimeoutError" ? `${cfg.model} took too long` : `no answer from ${c.baseUrl}`,
    );
  }
  if (r.status === 401 || r.status === 403) throw new LlmError("no-key", "the API key was refused");
  if (!r.ok) throw new LlmError("unreachable", `${c.baseUrl} answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const body = (await r.json().catch(() => null)) as { choices?: { message?: { content?: unknown } }[] } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new LlmError("bad-answer", "the model gave no answer");
  return parseObject(content);
}

/* ---------- tool use: the model reads more only when it needs to ---------- */

/* a read-only function the model may call; `run` returns text (cut to a fixed size by the loop) */
export interface LlmTool {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run: (args: Record<string, unknown>) => string | Promise<string>;
}

const TOOL_RESULT_MAX = 6000;
export const cutResult = (out: string) =>
  out.length > TOOL_RESULT_MAX ? `${out.slice(0, TOOL_RESULT_MAX)}\n[cut: ${out.length} characters]` : out;

async function runTool(tools: LlmTool[], name: string, args: unknown, used: string[]): Promise<string> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return `unknown tool "${name}"`;
  used.push(name);
  try {
    return cutResult(await tool.run(args && typeof args === "object" ? (args as Record<string, unknown>) : {}));
  } catch (e) {
    return `error: ${(e as Error).message}`;
  }
}

/* Like chatJson, but the model may call `tools` (at most `maxCalls` in all) before answering with the JSON object.
   A server or model without tool support falls back to one plain request. Returns the tools it used, in order. */
export async function chatJsonTools(
  home: string,
  cfg: ApiConfig,
  system: string,
  user: string,
  tools: LlmTool[],
  maxCalls = 6,
  timeoutMs = 240_000,
): Promise<{ out: Record<string, unknown>; used: string[] }> {
  const used: string[] = [];
  const c = await connection({ provider: cfg.provider, baseUrl: cfg.baseUrl, keyEnv: cfg.keyEnv ?? undefined }, cfg);
  if (PROVIDERS[cfg.provider].protocol === "anthropic") {
    const client = anthropicClient(c, timeoutMs);
    const defs: Anthropic.Beta.BetaTool[] = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: user }];
    try {
      for (let round = 0; round <= maxCalls; round++) {
        const last = used.length >= maxCalls;
        const res = await client.beta.messages.create({
          model: cfg.model,
          max_tokens: 16000,
          system,
          messages,
          tools: defs,
          tool_choice: last ? { type: "none" } : { type: "auto" }, // out of calls: answer now
          output_config: { effort: "low" },
          ...(FALLBACK_MODELS.test(cfg.model)
            ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
            : {}),
        });
        if (res.stop_reason === "refusal") throw new LlmError("bad-answer", "the model declined to answer");
        if (res.stop_reason === "pause_turn") {
          messages.push({ role: "assistant", content: res.content });
          continue;
        }
        const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        if (res.stop_reason !== "tool_use" || !calls.length) {
          const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
          return { out: parseObject(text), used };
        }
        messages.push({ role: "assistant", content: res.content });
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const call of calls)
          results.push({
            type: "tool_result",
            tool_use_id: call.id,
            content: await runTool(tools, call.name, call.input, used),
          });
        messages.push({ role: "user", content: results }); // every result of the turn in one message
      }
      throw new LlmError("bad-answer", "the model kept asking for more without answering");
    } catch (e) {
      if (e instanceof LlmError) throw e;
      throw anthropicError(e, c);
    }
  }

  if (PROVIDERS[cfg.provider].needsKey && !c.apiKey) throw new LlmError("no-key", "no API key on this machine");
  const local = cfg.provider === "local" || cfg.provider === "custom";
  type Msg = Record<string, unknown>;
  const messages: Msg[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const defs = tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
  let answerNow = false; // set when the model must answer in JSON mode, without tools
  for (let round = 0; round <= maxCalls + 1; round++) {
    const withTools = !answerNow && used.length < maxCalls;
    let r: Response;
    try {
      r = await fetch(`${c.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(c) },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          ...(local ? { temperature: 0.3 } : {}),
          stream: false,
          /* JSON mode and tools do not mix on every server: ask for JSON only on the answer without tools */
          ...(withTools ? { tools: defs, tool_choice: "auto" } : { response_format: { type: "json_object" } }),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new LlmError(
        "unreachable",
        (e as Error).name === "TimeoutError" ? `${cfg.model} took too long` : `no answer from ${c.baseUrl}`,
      );
    }
    if (r.status === 401 || r.status === 403) throw new LlmError("no-key", "the API key was refused");
    if (!r.ok) {
      const text = await r.text();
      /* a model without tool support (Ollama: "does not support tools"): one plain request instead */
      if (round === 0 && r.status === 400 && /tool/i.test(text))
        return { out: await chatJson(home, cfg, system, user, timeoutMs), used };
      throw new LlmError("unreachable", `${c.baseUrl} answered ${r.status}: ${text.slice(0, 200)}`);
    }
    const body = (await r.json().catch(() => null)) as {
      choices?: {
        message?: { content?: unknown; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
      }[];
    } | null;
    const msg = body?.choices?.[0]?.message;
    const calls = msg?.tool_calls ?? [];
    if (!calls.length) {
      if (typeof msg?.content !== "string") throw new LlmError("bad-answer", "the model gave no answer");
      try {
        return { out: parseObject(msg.content), used };
      } catch (e) {
        /* answered in prose (no JSON mode while tools are offered): ask once more, in JSON mode, with what it read */
        if (!withTools) throw e;
        messages.push({ role: "assistant", content: msg.content });
        messages.push({ role: "user", content: "Now answer with the JSON object only, as the instructions say." });
        answerNow = true;
        continue;
      }
    }
    messages.push({ role: "assistant", content: msg?.content ?? null, tool_calls: calls });
    for (const call of calls) {
      let args: unknown = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* the tool gets no arguments */
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: await runTool(tools, call.function.name, args, used),
      });
    }
  }
  throw new LlmError("bad-answer", "the model kept asking for more without answering");
}
