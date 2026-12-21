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
  ...(process.env.NODE_ENV !== "production" && {
    rewrites: async () => [{ source: "/api/:path*", destination: `${api}/api/:path*` }],
  }),
};
