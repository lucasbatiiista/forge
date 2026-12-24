"use client";
/* What an AI agent created carries a mark, and lists can be filtered by it. No mark: the user made it, or it is from
   before Forge kept this. */
import { t } from "@forge/shared";
import { Bot, UserRoundPen } from "lucide-react";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { MAKERS, type Maker } from "../src/projects/makers";

export { MAKERS, type Maker, madeByIs } from "../src/projects/makers";

export function viaName(via: string): string {
  if (via === "ui" || via === "cli") return t(`in.via.${via}`);
  const known: Record<string, string> = {
    "claude-code": "Claude Code",
    opencode: "OpenCode",
    codex: "Codex",
    gemini: "Gemini CLI",
    "gemini-cli-mcp-client": "Gemini CLI",
    "codex-mcp-client": "Codex",
    antigravity: "Antigravity",
    "antigravity-client": "Antigravity",
  };
  return known[via] ?? via;
}

/* `named`: the agent's name beside the icon, where there is room for it. `did`: of something done, not created. */
export function MadeBy({
  by,
  named,
  did,
  className,
}: {
  by?: string | null;
  named?: boolean;
  did?: boolean;
  className?: string;
}) {
  if (!by) return null;
  const label = t(did ? "mb.did" : "mb.by", { agent: viaName(by) });
  return (
    <span title={label} className={cn("text-primary inline-flex shrink-0 items-center gap-1", className)}>
      <Bot role="img" aria-label={label} className="size-3.5 shrink-0" />
      {named && viaName(by)}
    </span>
  );
}

export const makerName = (m: Maker) => t(`mb.${m}`);

/* in a toolbar, beside the other choices of what is in view */
export function MakerSelect({ value, onChange }: { value: Maker | null; onChange: (m: Maker | null) => void }) {
  return (
    <Select
      value={value ?? "all"}
      onChange={(v) => onChange(MAKERS.find((m) => m === v) ?? null)}
      ariaLabel={t("mb.title")}
      options={["all" as const, ...MAKERS].map((v) => ({ value: v, label: t(`mb.${v}`) }))}
      triggerClassName={cn(
        "hover:text-foreground hover:bg-muted flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm transition-colors",
        value ? "text-primary" : "text-muted-foreground",
      )}
      trigger={
        <>
          <UserRoundPen className="size-3.5" />
          {t("mb.title")}: {t(`mb.${value ?? "all"}`)}
        </>
      }
    />
  );
}
