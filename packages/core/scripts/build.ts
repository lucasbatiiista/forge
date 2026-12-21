/* Compiles the core into one binary with the UI embedded (D171, D188). `--install` copies it to ~/.local/bin/forge (D175). */

import { chmodSync, copyFileSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import tailwind from "bun-plugin-tailwind";

const root = join(import.meta.dir, "..");
const outfile = join(root, "dist", "forge");
const result = await Bun.build({
  entrypoints: [join(root, "src", "cli.ts")],
  compile: { outfile },
  plugins: [tailwind],
  minify: true,
  define: { "process.env.NODE_ENV": '"production"', "process.env.FORGE_COMPILED": '"1"' },
});
if (!result.success) {
  for (const log of result.logs) console.error(String(log));
  process.exit(1);
}
console.log(`built ${outfile}`);
if (process.argv.includes("--install")) {
  const bin = join(homedir(), ".local", "bin");
  mkdirSync(bin, { recursive: true });
  /* copy then rename: writing over a running `forge ui` fails with "Text file busy"; a rename swaps it safely */
  const tmp = join(bin, `.forge-${process.pid}.tmp`);
  copyFileSync(outfile, tmp);
  chmodSync(tmp, 0o755);
  renameSync(tmp, join(bin, "forge"));
  console.log(`installed ${join(bin, "forge")}`);
}
