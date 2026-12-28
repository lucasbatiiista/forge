"use client";
/* The programs of this machine that parts of Forge need. What needs a missing one is disabled and says why, with the page
   that tells how to install it; Settings shows them all. */
import { t } from "@forge/shared";
import { Check, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Tool, ToolId } from "../src/tool-types.ts";
import { Section } from "./profile";

let shared: Tool[] | null = null;
const listeners = new Set<(tools: Tool[]) => void>();
let asking: Promise<void> | null = null;
/* `again` also finds what was installed after Forge started */
function read(again = false): Promise<void> {
  asking ??= fetch("/api/tools", again ? { method: "POST" } : undefined)
    .then((r) => r.json())
    .then((env) => {
      if (!env.ok) return;
      shared = env.data.tools as Tool[];
      for (const f of listeners) f(shared);
    })
    .catch(() => {})
    .finally(() => {
      asking = null;
    });
  return asking;
}
const onFocus = () => void read();

/* null while they are not known: nothing is said to be missing before that */
export function useTools(): Tool[] | null {
  const [tools, setTools] = useState(shared);
  useEffect(() => {
    if (!listeners.size) window.addEventListener("focus", onFocus);
    listeners.add(setTools);
    void read();
    return () => {
      listeners.delete(setTools);
      if (!listeners.size) window.removeEventListener("focus", onFocus);
    };
  }, []);
  return tools;
}
/* the first of these when none of them is installed */
export function useMissing(...ids: ToolId[]): Tool | null {
  const tools = useTools()?.filter((x) => ids.includes(x.id));
  return tools?.length && !tools.some((x) => x.installed) ? tools[0]! : null;
}

function InstallLink({ tool }: { tool: Tool }) {
  return (
    <a
      href={tool.install}
      target="_blank"
      rel="noreferrer"
      aria-label={t("tools.howNamed", { name: tool.name })}
      className="text-primary shrink-0 text-sm underline-offset-2 hover:underline"
    >
      {t("tools.how")}
    </a>
  );
}

function LookAgain() {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        /* one that was already under way does not look for new ones */
        await asking;
        await read(true);
        /* what lists the agents looks again when the user comes back to the page, or when a setting changes */
        for (const e of ["focus", "forge:config"]) window.dispatchEvent(new Event(e));
        setBusy(false);
      }}
    >
      {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {t("tools.again")}
    </Button>
  );
}

/* beside what is off because of it */
export function MissingTool({ tool, text }: { tool: Tool; text: string }) {
  return (
    <div className="border-warning/50 bg-warning/5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3 py-2">
      <TriangleAlert className="text-warning size-4 shrink-0" />
      <p className="min-w-48 flex-1 text-sm">{text}</p>
      <InstallLink tool={tool} />
      <LookAgain />
    </div>
  );
}

/* Settings → General */
export function ToolsSettings() {
  const tools = useTools();
  if (!tools) return null;
  return (
    <Section title={t("tools.title")} description={t("tools.desc")}>
      <ul className="divide-y rounded-lg border">
        {tools.map((x) => (
          <li key={x.id} className="flex items-center gap-4 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm font-medium", !x.installed && "text-muted-foreground")}>{x.name}</p>
              <p className="text-muted-foreground text-xs">{t(`tools.for.${x.id}`)}</p>
            </div>
            {x.installed ? (
              <span className="text-success flex shrink-0 items-center gap-1.5 text-xs">
                <Check className="size-3.5" />
                {t("tools.installed")}
              </span>
            ) : (
              <>
                <span className="text-muted-foreground shrink-0 text-xs">{t("ag.notInstalled")}</span>
                <InstallLink tool={x} />
              </>
            )}
          </li>
        ))}
      </ul>
      <LookAgain />
    </Section>
  );
}
