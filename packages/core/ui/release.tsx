"use client";
/* How ready each part of Forge is, and the tag that says so. This list is the only place to change it: the sidebar, the
   project's tabs and anything else that shows a part take the tag from here. A part that is not listed is ready.
   A new kind of tag: add it to KINDS and its text to messages.ts (`release.<kind>`). */
import { t } from "@forge/shared";
import { cn } from "@/lib/utils";

const KINDS = {
  beta: { open: true, look: "border-primary/30 bg-primary/10 text-primary" },
  soon: { open: false, look: "border-border text-muted-foreground" }, // shown, but there is nothing to open yet
} as const;
type Kind = keyof typeof KINDS;

const RELEASE = {
  intents: "beta",
  memory: "soon",
  library: "soon",
  sessions: "soon",
} satisfies Record<string, Kind>;

export const releaseOf = (id: string): Kind | undefined => (RELEASE as Record<string, Kind>)[id];
export const canOpen = (id: string) => {
  const kind = releaseOf(id);
  return !kind || KINDS[kind].open;
};
export const releaseText = (id: string) => {
  const kind = releaseOf(id);
  return kind && t(`release.${kind}`);
};

export function ReleaseTag({ id, className }: { id: string; className?: string }) {
  const kind = releaseOf(id);
  if (!kind) return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded-full border px-1.5 text-[0.625rem] leading-4 font-medium whitespace-nowrap",
        KINDS[kind].look,
        className,
      )}
    >
      {t(`release.${kind}`)}
    </span>
  );
}
