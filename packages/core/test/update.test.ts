/* Updates (D193, D206): release selection, the checksum and the swap against a local stand-in for GitHub, and the
   install route's refusals. The restart itself needs a compiled binary, so it is not covered here. */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUi } from "../src/ui-server/server.ts";
import {
  applyUpdate,
  assetName,
  compareVersions,
  installRelease,
  type Release,
  UpdateError,
} from "../src/update/update.ts";

const NEW = "new binary";
let dir: string;
let github: ReturnType<typeof Bun.serve>;
let sums = "";

const release = (): Release => {
  const asset = (name: string) => ({ name, api: `${github.url}${name}`, download: `${github.url}${name}` });
  return { tag: "core-v9.0.0", version: "9.0.0", page: "", assets: [asset(assetName()!), asset("SHA256SUMS")] };
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "forge-update-"));
  github = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => new Response(req.url.endsWith("SHA256SUMS") ? sums : NEW),
  });
});
afterAll(() => {
  github.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

test("versions compare by number", () => {
  expect(compareVersions("0.10.0", "0.9.1")).toBeGreaterThan(0);
  expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
});

describe("installRelease", () => {
  test("replaces the binary when the checksum matches", async () => {
    const target = join(dir, "good");
    writeFileSync(target, "old");
    sums = `${createHash("sha256").update(NEW).digest("hex")}  ${assetName()}\n`;
    await installRelease(release(), target);
    expect(readFileSync(target, "utf8")).toBe(NEW);
  });

  test("a wrong checksum leaves the binary alone and no file behind", async () => {
    const target = join(dir, "bad");
    writeFileSync(target, "old");
    sums = `${"0".repeat(64)}  ${assetName()}\n`;
    const before = readdirSync(dir).length;
    expect(await installRelease(release(), target).catch((e) => e.code)).toBe("bad-checksum");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(dir).length).toBe(before);
  });
});

test("from source nothing is installed", async () => {
  const e = await applyUpdate().catch((x) => x);
  expect(e).toBeInstanceOf(UpdateError);
  expect(e.code).toBe("from-source");
});

test("the install route refuses other sites, and a forge from source", async () => {
  const server = startUi(join(dir, "home"), 0);
  try {
    const url = `http://127.0.0.1:${server.port}/api/update/install`;
    const other = await fetch(url, { method: "POST", headers: { Origin: "https://example.com" } });
    expect(other.status).toBe(403);
    const own = await fetch(url, { method: "POST", headers: { Origin: `http://127.0.0.1:${server.port}` } });
    expect(own.status).toBe(409);
    expect(((await own.json()) as { error: { code: string } }).error.code).toBe("from-source");
  } finally {
    await server.stop(true);
  }
});
