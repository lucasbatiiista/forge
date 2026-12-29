/* The interface: a static export that goes inside the app's window (packages/app/src-tauri). It reaches the engine only
   through lib/engine.ts; `next dev` serves it to Forge Dev while it is developed. */

/** @type {import('next').NextConfig} */
export default {
  output: "export",
  devIndicators: false,
  ...(process.env.NODE_ENV !== "production" && {
    /* one page for every address, as the window does it: the client reads where it is (routeFrom in App.tsx) */
    rewrites: async () => ({ fallback: [{ source: "/:path*", destination: "/" }] }),
  }),
};
