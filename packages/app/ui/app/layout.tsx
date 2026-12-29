import type { Metadata } from "next";
import type { ReactNode } from "react";
import "react-grid-layout/css/styles.css";
import "../styles/globals.css";

export const metadata: Metadata = {
  title: { default: "Forge", template: "%s · Forge" },
  description: "Your projects, software or not: where you stopped and what is next.",
};

/* theme before paint: saved choice, else the system's */
const themeScript = `(function(){var t=null;try{t=localStorage.getItem("forge-theme")}catch(e){}if(!t)t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";if(t==="dark")document.documentElement.classList.add("dark")})()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed script of ours (no user data) that sets the theme before paint */}
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
