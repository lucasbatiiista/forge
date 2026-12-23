"use client";
/* Settings → AI model: what Forge drafts with on this machine (local/machine.toml [llm]). The user's own agent, with
   their subscription; a local server (Detect
   finds Ollama, LM Studio, llama.cpp) or a hosted provider with an API key. The key is write-only: it goes to the OS
   keychain, or is read from an environment variable; the page only learns where it comes from. */
import { t } from "@forge/shared";
import { KeyRound, Loader2, Radar, RefreshCw, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Field, inputCls, SaveBar, Section } from "./profile";

type Api = "local" | "openai" | "anthropic" | "gemini" | "openrouter" | "custom";
type Preset = { name: string; baseUrl: string; keyEnv: string | null; needsKey: boolean };
type Provider = "agent" | Api;
type ApiConfig = { provider: Api; baseUrl: string; model: string; keyEnv: string | null };
type Config = ApiConfig | { provider: "agent"; agent: string } | null;
type KeySource = { kind: "env"; name: string } | { kind: "keychain" } | null;
type State = {
  config: Config;
  key: KeySource;
  keychain: boolean;
  providers: Record<Api, Preset>;
  agents: { id: string; name: string; installed: boolean }[]; // the ones that can answer without a terminal
};

const ORDER: Provider[] = ["agent", "local", "openai", "anthropic", "gemini", "openrouter", "custom"];

async function api(url: string, method = "GET", body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const env = await r.json();
  if (!env.ok)
    throw Object.assign(new Error(env.error?.message ?? ""), { code: env.error?.code as string | undefined });
  return env.data;
}

export function LlmSettings({ machine }: { machine: string | null }) {
  const [state, setState] = useState<State | undefined>(undefined);
  const load = () => api("/api/llm").then(setState, () => {});
  useEffect(() => {
    load();
  }, []);
  if (!state) return null;
  return <LlmCard key={JSON.stringify([state.config, state.key])} s={state} machine={machine} onSaved={load} />;
}

function LlmCard({ s, onSaved }: { s: State; machine: string | null; onSaved: () => void }) {
  const saved = s.config?.provider === "agent" ? null : s.config;
  const savedAgent = s.config?.provider === "agent" ? s.config.agent : "";
  const [provider, setProvider] = useState<Provider>(s.config?.provider ?? "local");
  const [agent, setAgent] = useState(savedAgent);
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? s.providers.local.baseUrl);
  const [model, setModel] = useState(saved?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [keyEnv, setKeyEnv] = useState(saved?.keyEnv ?? "");
  const [models, setModels] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<"detect" | "models" | null>(null);
  const [reach, setReach] = useState<"ok" | "fail" | "key" | null>(null);
  const byAgent = provider === "agent";
  const preset = byAgent ? null : s.providers[provider];
  const hosted = !byAgent && provider !== "local" && provider !== "custom";
  const showKey = !byAgent && provider !== "local";
  const sameProvider = saved?.provider === provider;
  const keyHere = sameProvider ? s.key : null; // where the stored key comes from, for the saved provider
  const dirty = byAgent
    ? agent !== savedAgent
    : !saved
      ? model.trim() !== ""
      : provider !== saved.provider ||
        baseUrl.trim() !== saved.baseUrl ||
        model !== saved.model ||
        keyEnv.trim() !== (saved.keyEnv ?? "") ||
        apiKey.trim() !== "";

  const loadModels = async (p = provider, url = baseUrl) => {
    if (!url.trim()) return;
    setBusy("models");
    try {
      const { models: list } = await api("/api/llm/models", "POST", {
        provider: p,
        baseUrl: url.trim(),
        apiKey: apiKey.trim() || undefined,
        keyEnv: keyEnv.trim() || undefined,
      });
      setModels(list);
      setReach("ok");
      setModel((m) => m || list[0] || ""); // keep a chosen model even when the list does not show it
    } catch (e) {
      setModels(null);
      setReach((e as { code?: string }).code === "no-key" ? "key" : "fail");
    } finally {
      setBusy(null);
    }
  };
  const first = useRef(true);
  useEffect(() => {
    if (first.current && saved) {
      first.current = false;
      loadModels(saved.provider, saved.baseUrl);
    }
  }, []);

  const pick = (p: Provider) => {
    if (p === provider) return;
    setProvider(p);
    if (p === "agent") return setAgent(savedAgent || s.agents.find((a) => a.installed)?.id || "");
    setModels(null);
    setReach(null);
    setApiKey("");
    const url = p === saved?.provider ? saved.baseUrl : s.providers[p].baseUrl;
    setBaseUrl(url);
    setModel(p === saved?.provider ? saved.model : "");
    setKeyEnv(p === saved?.provider ? (saved.keyEnv ?? "") : "");
    if (url && (p === "local" || p === saved?.provider)) loadModels(p, url);
  };

  const detect = async () => {
    setBusy("detect");
    try {
      const { servers } = await api("/api/llm/detect", "POST");
      if (!servers.length) {
        toast(t("llm.noneFound"));
        setReach("fail");
        return;
      }
      const sv = servers[0];
      setBaseUrl(sv.baseUrl);
      setModels(sv.models);
      setReach("ok");
      setModel(sv.models.includes(model) ? model : (sv.models[0] ?? ""));
      toast.success(t("llm.found", { name: sv.name, n: sv.models.length }));
    } finally {
      setBusy(null);
    }
  };

  const keyStatus = () => {
    if (apiKey.trim()) return t("llm.keyWillSave");
    if (keyHere?.kind === "keychain") return t("llm.keyInKeychain");
    if (keyHere?.kind === "env") return t("llm.keyFromEnv", { name: keyHere.name });
    return null;
  };

  return (
    <Section
      title={t("llm.title")}
      description={t("llm.desc")}
      footer={
        <SaveBar
          dirty={dirty}
          onDiscard={() => {
            setProvider(s.config?.provider ?? "local");
            setAgent(savedAgent);
            setBaseUrl(saved?.baseUrl ?? s.providers.local.baseUrl);
            setModel(saved?.model ?? "");
            setApiKey("");
            setKeyEnv(saved?.keyEnv ?? "");
          }}
          onSave={async () => {
            try {
              await api(
                "/api/llm",
                "PUT",
                byAgent
                  ? { provider, agent }
                  : {
                      provider,
                      baseUrl: baseUrl.trim(),
                      model,
                      keyEnv: keyEnv.trim() || undefined,
                      apiKey: apiKey.trim() || undefined,
                    },
              );
              onSaved();
            } catch (e) {
              const m = (e as Error).message;
              throw new Error(
                m === "pick a model"
                  ? t("llm.pickModel")
                  : m === "this machine has no keychain"
                    ? t("llm.noKeychain")
                    : m === "invalid variable name"
                      ? t("llm.badEnv")
                      : t("llm.badAddress"),
              );
            }
          }}
        />
      }
    >
      <Field label={t("llm.provider")}>
        <div className="flex flex-wrap gap-1.5">
          {ORDER.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => pick(p)}
              className={cn(
                "rounded-lg border px-3 py-1.5 text-sm transition-colors",
                p === provider
                  ? "border-primary bg-primary/10 text-foreground font-medium"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {t(`llm.p.${p}`)}
            </button>
          ))}
        </div>
      </Field>

      {byAgent && (
        <Field label={t("llm.agent")} hint={t("llm.agentHint")}>
          <div className="flex flex-wrap gap-1.5">
            {s.agents.map((a) => (
              <button
                key={a.id}
                type="button"
                disabled={!a.installed}
                aria-pressed={a.id === agent}
                title={a.installed ? undefined : t("ag.notInstalled")}
                onClick={() => setAgent(a.id)}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  a.id === agent
                    ? "border-primary bg-primary/10 text-foreground font-medium"
                    : "text-muted-foreground enabled:hover:bg-muted enabled:hover:text-foreground",
                )}
              >
                {a.name}
              </button>
            ))}
          </div>
        </Field>
      )}

      {(provider === "local" || provider === "custom" || provider === "openrouter") && (
        <Field
          label={t("llm.address")}
          hint={provider === "local" ? t("llm.addressHint", { where: t("ps.onThisMachine") }) : undefined}
        >
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setReach(null);
                }}
                onBlur={() => loadModels()}
                placeholder="http://127.0.0.1:11434/v1"
                spellCheck={false}
                className={cn(inputCls, "h-10 pr-8 font-mono text-[0.8rem]")}
              />
              {reach && (
                <span
                  className={cn(
                    "absolute top-1/2 right-3 size-2 -translate-y-1/2 rounded-full",
                    reach === "ok" ? "bg-success" : "bg-warning",
                  )}
                  title={reach === "ok" ? t("llm.reachable") : t("llm.unreachable")}
                />
              )}
            </div>
            {provider === "local" && (
              <Button
                type="button"
                variant="outline"
                onClick={(e) => {
                  e.preventDefault();
                  detect();
                }}
                disabled={busy !== null}
              >
                {busy === "detect" ? <Loader2 className="animate-spin" /> : <Radar />}
                {t("llm.detect")}
              </Button>
            )}
          </div>
        </Field>
      )}

      {showKey && (
        <Field
          label={t("llm.apiKey")}
          hint={
            keyStatus() ??
            (!s.keychain ? undefined : hosted ? t("llm.keyHint", { env: preset?.keyEnv ?? "" }) : t("llm.keyOptional"))
          }
        >
          <div className="space-y-2">
            {s.keychain ? (
              <div className="relative">
                <KeyRound className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    setReach(null);
                  }}
                  onBlur={() => apiKey.trim() && loadModels()}
                  placeholder={keyHere ? "••••••••••••" : t("llm.keyPlaceholder")}
                  spellCheck={false}
                  className={cn(inputCls, "h-10 pl-9 font-mono text-[0.8rem]")}
                />
              </div>
            ) : keyHere ? null : (
              <p className="border-warning/40 bg-warning/10 text-foreground/80 flex gap-2 rounded-lg border px-3 py-2 text-xs [&>svg]:mt-0.5 [&>svg]:size-3.5 [&>svg]:shrink-0">
                <ShieldAlert className="text-warning" />
                <span>{t("llm.noKeychainHint", { env: keyEnv.trim() || preset?.keyEnv || "FORGE_LLM_KEY" })}</span>
              </p>
            )}
            <label className="text-muted-foreground flex items-center gap-2 text-xs">
              <span className="shrink-0">{t("llm.keyEnv")}</span>
              <input
                value={keyEnv}
                onChange={(e) => setKeyEnv(e.target.value.toUpperCase())}
                onBlur={() => loadModels()}
                placeholder={preset?.keyEnv ?? "FORGE_LLM_KEY"}
                spellCheck={false}
                className={cn(inputCls, "h-8 max-w-56 font-mono text-[0.75rem]")}
              />
            </label>
          </div>
        </Field>
      )}

      {!byAgent && (
        <Field label={t("llm.model")}>
          <div className="flex gap-2">
            {models?.length ? (
              <Select
                className="flex-1"
                mono
                search
                allowCustom
                value={model}
                ariaLabel={t("llm.model")}
                options={(model && !models.includes(model) ? [model, ...models] : models).map((m) => ({ value: m }))}
                onChange={setModel}
                placeholder={t("llm.modelPlaceholder")}
                searchPlaceholder={t("llm.modelSearch")}
                empty={t("llm.modelNone")}
                customLabel={(q) => t("llm.modelUse", { name: q })}
              />
            ) : (
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={t("llm.modelPlaceholder")}
                spellCheck={false}
                className={cn(inputCls, "h-10 flex-1 font-mono text-[0.8rem]")}
              />
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("llm.refresh")}
              title={t("llm.refresh")}
              onClick={(e) => {
                e.preventDefault();
                loadModels();
              }}
              disabled={!baseUrl.trim() || busy !== null}
            >
              {busy === "models" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            </Button>
          </div>
        </Field>
      )}

      {!byAgent && reach === "fail" && (
        <p className="text-warning text-xs">
          {provider === "local" ? t("llm.unreachableHint") : t("llm.unreachableHosted")}
        </p>
      )}
      {!byAgent && reach === "key" && <p className="text-warning text-xs">{t("llm.keyMissing")}</p>}
      {(hosted || (byAgent && agent)) && (
        <p className="text-muted-foreground border-t pt-3 text-xs">
          {t("llm.privacy", {
            name: byAgent ? (s.agents.find((a) => a.id === agent)?.name ?? agent) : t(`llm.p.${provider}`),
          })}
        </p>
      )}
    </Section>
  );
}
