"use client";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Loader2, Monitor, RefreshCw, TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/engine";
import { goTo, HERE, isAway, link, machine, machineName } from "@/lib/machine";
import { CATALOGUE } from "@/model/actions";
import type { Machines } from "@/model/answers";
import { t } from "@/model/i18n";
import { Glyph, systemName, systemsOf, workIn } from "./machines";
import { TitleBar } from "./title-bar";

type Reached = { version: string; catalogue: string; far: boolean; own: string };
type Trouble = { code: string; message: string; version?: string; own?: string };
type State = { at: "connecting" } | { at: "in" } | { at: "choose"; distros: string[] } | { at: "out"; why: Trouble };

/* The page is made for one version of Forge: nothing of it shows before the computer it is of answered, with that
   version. When the connection falls later, the page stays, says so and connects again by itself. */
export function MachineGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ at: "connecting" });
  const connect = useCallback(async (again: boolean) => {
    setState({ at: "connecting" });
    try {
      const r = await invoke<Reached | { choose: string[] }>("connect", { machine, again });
      if ("choose" in r) return setState({ at: "choose", distros: r.choose });
      link.far = r.far;
      const same = r.version === r.own && r.catalogue === CATALOGUE;
      if (r.far && !same)
        return setState({ at: "out", why: { code: "other-version", message: "", version: r.version, own: r.own } });
      setState({ at: "in" });
    } catch (e) {
      const f = e as Partial<Trouble> | string;
      const why = typeof f === "string" ? { code: "internal", message: f } : f;
      setState({ at: "out", why: { code: why.code ?? "internal", message: why.message ?? "" } });
    }
  }, []);
  useEffect(() => void connect(false), [connect]);
  if (state.at === "in") return children;
  return (
    <div className="bg-background flex h-screen flex-col">
      <TitleBar />
      <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
        {state.at === "connecting" ? (
          <Connecting />
        ) : state.at === "choose" ? (
          <FirstTime distros={state.distros} onDone={() => connect(true)} />
        ) : (
          <Out why={state.why} again={() => connect(true)} />
        )}
      </main>
    </div>
  );
}

const nameOf = () => (isAway ? machineName : t("mc.here"));

/* usually a moment: it shows only when it takes longer */
function Connecting() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setLate(true), 500);
    return () => clearTimeout(id);
  }, []);
  if (!late) return null;
  return (
    <div className="space-y-4 text-center" role="status">
      <Loader2 className="text-primary mx-auto size-6 animate-spin" />
      <p className="text-sm">{t("mc.connecting", { name: nameOf() })}</p>
      {isAway && (
        <Button size="sm" variant="ghost" onClick={() => goTo(HERE)}>
          {t("mc.back")}
        </Button>
      )}
    </div>
  );
}

const KNOWN = new Set([
  "host-key",
  "host-changed",
  "needs-login",
  "unreachable",
  "not-installed",
  "other-version",
  "elevated",
  "no-distro",
  "not-found",
]);

/* Why a computer cannot be used, and what to do about it. Used here and when one is added. */
export function Why({ why, login }: { why: Trouble; login?: string | null }) {
  const command =
    why.code === "host-key" || why.code === "needs-login"
      ? login
      : why.code === "other-version"
        ? "forge update"
        : why.code === "not-installed"
          ? "curl -fsSL https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.sh | sh"
          : null;
  return (
    <div className="space-y-2 text-sm">
      <p>
        {why.code === "other-version" && why.version === why.own
          ? t("mc.why.other-build", { version: why.own ?? "" })
          : KNOWN.has(why.code)
            ? t(`mc.why.${why.code}`, { version: why.version ?? "", own: why.own ?? "" })
            : t("mc.why.other")}
      </p>
      {command && <Command text={command} />}
      {why.message && <p className="text-muted-foreground text-xs break-words select-text">{why.message}</p>}
    </div>
  );
}

function Command({ text }: { text: string }) {
  return (
    <div className="bg-muted/40 flex items-center gap-2 rounded-lg border py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 font-mono text-xs break-all select-text">{text}</code>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("mc.copy")}
        title={t("mc.copy")}
        onClick={() => navigator.clipboard.writeText(text).then(() => toast.success(t("mc.copied")))}
      >
        <Copy />
      </Button>
    </div>
  );
}

function Out({ why, again }: { why: Trouble; again: () => void }) {
  const [all, setAll] = useState<Machines | null>(null);
  useEffect(() => void call("machines.list").then(setAll, () => {}), []);
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (wsl: string) => {
    setBusy(wsl);
    await workIn(wsl).then(again, (e: Error) => toast.error(e.message));
    setBusy(null);
  };
  const systems = !isAway && all ? systemsOf(all.here).filter((s) => s !== (all.here.wsl ?? "")) : [];
  const others = all?.machines.filter((m) => m.id !== machine) ?? [];
  return (
    <div className="bg-card w-full max-w-md space-y-5 rounded-2xl border p-6">
      <div className="flex items-start gap-3">
        <TriangleAlert className="text-warning mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 space-y-2">
          <h1 className="font-semibold">{t("mc.out", { name: nameOf() })}</h1>
          <Why why={why} login={all?.machines.find((m) => m.id === machine)?.login} />
        </div>
      </div>
      <Button onClick={again} className="w-full">
        <RefreshCw />
        {t("mc.again")}
      </Button>
      {(isAway || others.length > 0 || systems.length > 0) && (
        <div className="space-y-1 border-t pt-4">
          <p className="text-muted-foreground px-2 text-xs">{t("mc.instead")}</p>
          {isAway && <Go name={t("mc.here")} onClick={() => goTo(HERE)} />}
          {systems.map((s) => (
            <Go key={s} name={systemName(s)} busy={busy === s} onClick={() => void go(s)} />
          ))}
          {others.map((m) => (
            <Go key={m.id} name={m.name} onClick={() => goTo(m.id, m.name)} />
          ))}
        </div>
      )}
    </div>
  );
}

function Go({ name, busy, onClick }: { name: string; busy?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="hover:bg-muted flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm"
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Monitor className="text-muted-foreground size-4" />}
      <span className="min-w-0 flex-1 truncate">{name}</span>
    </button>
  );
}

/* On Windows with WSL, before anything is created on either side. */
function FirstTime({ distros, onDone }: { distros: string[]; onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [why, setWhy] = useState<Trouble | null>(null);
  const pick = async (wsl: string) => {
    setBusy(wsl || "windows");
    setWhy(null);
    try {
      await call("machines.here", wsl ? { wsl } : {});
      onDone();
    } catch (e) {
      const f = e as Trouble;
      setWhy({ code: f.code, message: f.message });
      setBusy(null);
    }
  };
  const row = (id: string, name: string, hint: string) => (
    <button
      key={id}
      type="button"
      disabled={!!busy}
      onClick={() => pick(id)}
      className="hover:border-primary/60 hover:bg-muted/50 flex w-full cursor-pointer items-center gap-3 rounded-xl border p-4 text-left transition-colors disabled:opacity-60"
    >
      <Glyph system={id ? "linux" : "windows"} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{name}</span>
        <span className="text-muted-foreground block text-xs">{hint}</span>
      </span>
      {busy === (id || "windows") && <Loader2 className="size-4 animate-spin" />}
    </button>
  );
  return (
    <div className="w-full max-w-md space-y-5">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{t("mc.first")}</h1>
        <p className="text-muted-foreground text-sm">{t("mc.firstHint")}</p>
      </div>
      <div className="space-y-2">
        {row("", "Windows", t("mc.firstWindows"))}
        {distros.map((d) => row(d, `${d} (WSL)`, t("mc.firstWsl")))}
      </div>
      {why && <Why why={why} />}
      <p className="text-muted-foreground text-xs">{t("mc.apart")}</p>
    </div>
  );
}
