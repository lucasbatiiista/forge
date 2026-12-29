import { beforeEach, expect, test } from "bun:test";

const store = new Map<string, string>();
const fake = new Proxy(
  {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
  { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) },
);
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = fake;
});

test("each computer remembers its own", async () => {
  store.set("forge-last-note", "a");
  store.set("forge@work/forge-last-note", "b");
  const here = await import("../ui/lib/machine?here" as string);
  expect([here.isAway, here.ownStorage.getItem("forge-last-note")]).toEqual([false, "a"]);
  expect(here.ownStorage.keys()).toEqual(["forge-last-note"]);

  store.set("forge-machine", "work");
  const there = await import("../ui/lib/machine?there" as string);
  expect([there.machine, there.ownStorage.getItem("forge-last-note")]).toEqual(["work", "b"]);
  there.ownStorage.setItem("forge-last-note", "c");
  expect(store.get("forge-last-note")).toBe("a");
  expect(there.ownStorage.keys()).toEqual(["forge-last-note"]);
});
