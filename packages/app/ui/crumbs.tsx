"use client";
/* The start of every path: Projects, or the section it is in. Only words: the sidebar already has the icons. */
import { t } from "@/model/i18n";

const nav = (path: string) => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));

export const navTo = nav;
export const Sep = () => (
  <span aria-hidden="true" className="text-muted-foreground/40 shrink-0">
    /
  </span>
);

/* `before` runs first (a modal closes itself before leaving); `section` defaults to Projects */
export function RootCrumbs({
  onProjects,
  before,
  section,
}: {
  onProjects?: () => void;
  before?: () => void;
  section?: { label: string; path: string };
}) {
  return (
    <>
      <button
        type="button"
        onClick={() => {
          before?.();
          (onProjects ?? (() => nav(section?.path ?? "/projects")))();
        }}
        className="hover:text-foreground shrink-0 transition-colors"
      >
        {section?.label ?? t("prj.title")}
      </button>
      <Sep />
    </>
  );
}
