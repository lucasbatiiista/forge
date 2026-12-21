"use client";
/* The start of every breadcrumb: a house that goes to the Home, then Projects. */
import { t } from "@forge/shared";
import { ChevronRight, Home } from "lucide-react";

const nav = (path: string) => window.dispatchEvent(new CustomEvent("forge:navigate", { detail: path }));

export const navTo = nav;
export const Sep = () => <ChevronRight className="size-3.5 shrink-0" />;

/* `before` runs first (a modal closes itself before leaving) */
export function RootCrumbs({ onProjects, before }: { onProjects?: () => void; before?: () => void }) {
  return (
    <>
      <button type="button" onClick={() => { before?.(); nav("/"); }} aria-label={t("nav.home")} title={t("nav.home")} className="hover:text-foreground -m-1 grid shrink-0 place-items-center rounded-md p-1 transition-colors">
        <Home className="size-4" />
      </button>
      <Sep />
      <button type="button" onClick={() => { before?.(); (onProjects ?? (() => nav("/projects")))(); }} className="hover:text-foreground shrink-0 transition-colors">{t("prj.title")}</button>
      <Sep />
    </>
  );
}
