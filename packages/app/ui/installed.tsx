/* Settings → General → What is installed: the terminal's command, and which agents reach Forge. The app does not take
   itself away: the terminal does, or the system's own list of programs. */

import { Check, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/engine";
import { link } from "@/lib/machine";
import { cn } from "@/lib/utils";
import type { Registration, Setup } from "@/model/answers";
import { t } from "@/model/i18n";
import { Section, Switch } from "./profile";

/* an agent that is found and does not have Forge's tools yet */
export function GiveForge({ agent }: { agent: { id: string; name: string } }) {
  const [busy, setBusy] = useState(false);
  const give = async () => {
    setBusy(true);
    try {
      const [r] = (await call("agent.register", { agents: [agent.id] })) ?? [];
      if (r && !r.ok) toast.error(r.message ?? "", { description: r.manual, duration: 20_000 });
      else toast.success(t("st.given", { agent: agent.name }));
      window.dispatchEvent(new Event("forge:agents"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={give}>
      {busy && <Loader2 className="animate-spin" />}
      {t("st.give", { agent: agent.name })}
    </Button>
  );
}

const ROW = "flex min-h-14 items-center gap-4 px-3 py-2.5";

export function InstalledSettings() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => void call("setup.get").then(setSetup, () => {});
  useEffect(load, []);
  if (!setup) return null;
  const run = async (what: string, act: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await act();
    } catch (e) {
      toast.error((e as Error).message);
    }
    load();
    setBusy(null);
  };
  const give = (a: Registration, on: boolean) =>
    run(a.agent, async () => {
      const asked = { agents: [a.agent] };
      const [r] = await (on ? call("agent.register", asked) : call("agent.unregister", asked));
      if (r && !r.ok) toast.error(r.message ?? "", { description: r.manual, duration: 20_000 });
    });
  const agents = setup.agents.filter((a) => a.found);
  return (
    <Section title={t("st.title")} description={t("st.desc")}>
      <ul className="divide-y rounded-lg border">
        <li className={cn(ROW, link.far && "hidden")}>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{t("st.app")}</p>
            <p className="text-muted-foreground text-xs">{t("st.appHint")}</p>
          </div>
          <span className="text-success flex shrink-0 items-center gap-1.5 text-xs">
            <Check className="size-3.5" />
            {t("tools.installed")}
          </span>
        </li>
        <li className={ROW}>
          <div className="min-w-0 flex-1">
            <p className={cn("text-sm font-medium", !setup.terminal && "text-muted-foreground")}>{t("st.terminal")}</p>
            <p className="text-muted-foreground text-xs">{t("st.terminalHint")}</p>
          </div>
          {busy === "terminal" && <Loader2 className="text-muted-foreground size-4 animate-spin" />}
          {setup.installed && (
            <Switch
              checked={setup.terminal}
              label={t("st.terminal")}
              onChange={(terminal) => !busy && void run("terminal", () => call("setup.save", { terminal }))}
            />
          )}
        </li>
      </ul>
      {!setup.installed && <p className="text-muted-foreground text-xs">{t("st.source")}</p>}
      <div className="space-y-2">
        <div>
          <p className="text-sm font-medium">{t("st.agents")}</p>
          <p className="text-muted-foreground text-xs">
            {t("st.agentsHint")} {agents.some((a) => a.servers.length > 1) && t("st.two")}
          </p>
        </div>
        {agents.length ? (
          <ul className="divide-y rounded-lg border">
            {agents.map((a) => (
              <li key={a.agent} className={ROW}>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{a.name}</p>
                  {a.servers.length > 1 && (
                    <p className="text-muted-foreground font-mono text-xs">{a.servers.join(" · ")}</p>
                  )}
                  {a.registered === null && <p className="text-warning text-xs">{t("st.unknown")}</p>}
                </div>
                {busy === a.agent && <Loader2 className="text-muted-foreground size-4 animate-spin" />}
                <Switch checked={!!a.registered} label={a.name} onChange={(on) => !busy && void give(a, on)} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">{t("st.noAgents")}</p>
        )}
      </div>
    </Section>
  );
}
