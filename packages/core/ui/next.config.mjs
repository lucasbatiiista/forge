/* Forge UI on Next (exploration). Static export so the compiled forge binary can embed it later (D188: one offline binary,
   API and SSE stay in Bun). In dev, /api goes to the Bun API server named by FORGE_API. */
const api = process.env.FORGE_API ?? "http://127.0.0.1:5180";

/** @type {import('next').NextConfig} */
export default {
  output: "export",
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@forge/shared"],
  devIndicators: false,
  compress: false, // SSE (/api/events) must reach the page unbuffered
  /* dev proxy: a local LLM draft can take minutes (default 30 s), and a project's file can be big (default 10 MB) */
  experimental: { proxyTimeout: 300_000, proxyClientMaxBodySize: "501mb" },
  ...(process.env.NODE_ENV !== "production" && {
    rewrites: async () => [
      { source: "/api/:path*", destination: `${api}/api/:path*` },
      /* a project's page is a view of the same client (static export: the Bun server will do the same) */
      { source: "/projects/:id", destination: "/projects" },
      { source: "/projects/:id/settings", destination: "/projects" },
      { source: "/projects/:id/tasks", destination: "/projects" },
      { source: "/projects/:id/tasks/:task", destination: "/projects" },
      { source: "/projects/:id/intents", destination: "/projects" },
      { source: "/projects/:id/intents/:intent", destination: "/projects" },
      { source: "/projects/:id/notes", destination: "/projects" },
      { source: "/projects/:id/files", destination: "/projects" },
      { source: "/projects/:id/files/:path*", destination: "/projects" },
      { source: "/projects/:id/notes/:path*", destination: "/projects" },
    ],
  }),
};
