"use client";
/* Client-only: the screen reads localStorage (theme, language, sidebar) on its first render. */
import dynamic from "next/dynamic";

export const ClientApp = dynamic(() => import("../App").then((m) => m.Root), { ssr: false });
