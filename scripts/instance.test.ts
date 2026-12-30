import { expect, test } from "bun:test";
import { freePort, instance, isName } from "./instance.ts";

test("without a name it is the usual Forge Dev", () => {
  expect(instance("")).toEqual({
    port: 5175,
    build: "forge-build",
    folder: "Forge Dev",
    program: "forge-app-dev.exe",
    config: {},
  });
});

test("a named one shares nothing with the usual one or with another", () => {
  const all = ["", "page-list", "sync"].map(instance);
  for (const key of ["port", "build", "folder", "program"] as const)
    expect(new Set(all.map((i) => i[key])).size).toBe(3);
  expect(new Set(all.map((i) => i.config.identifier)).size).toBe(3);
  expect(instance("sync")).toEqual(instance("sync"));
});

test("a name fits in a file name and in an identifier", () => {
  for (const good of ["page-list", "a", "0001-x"]) expect(isName(good)).toBe(true);
  for (const bad of ["", "Page", "a--b", "-a", "a-", "a/b", "../a", "a b", "a".repeat(41)])
    expect(isName(bad)).toBe(false);
});

test("a port in use is passed over", () => {
  const taken = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    expect(freePort(taken.port)).toBeGreaterThan(taken.port);
  } finally {
    taken.stop(true);
  }
});
