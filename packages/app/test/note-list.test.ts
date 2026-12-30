/* The rules of the Notes page's list. */
import { describe, expect, test } from "bun:test";
import {
  afterReading,
  edgeSpeed,
  emptyNotice,
  type Listed,
  listedProjects,
  placesToCreate,
} from "../ui/model/note-list.ts";

describe("what stays in the list after a reading", () => {
  const entries = (...paths: string[]) => paths.map((path) => ({ path }));
  const order = { "": ["plans"] };
  const before = afterReading(undefined, {
    entries: entries("a.md", "plans", "plans/b.md", "plans-2.md"),
    order,
    unread: [],
  });

  test("everything was read: only what is there now", () => {
    expect(before.failed).toBeNull();
    expect(afterReading(before, { entries: entries("a.md"), order: {}, unread: [] })).toEqual({
      entries: entries("a.md"),
      order: {},
      failed: null,
    });
  });
  test("the folder of notes did not open, or the call failed: what was there, in its order", () => {
    expect(afterReading(before, { entries: [], order: {}, unread: [""] })).toEqual({ ...before, failed: "all" });
    expect(afterReading(before, null)).toEqual({ ...before, failed: "all" });
  });
  test("some failed: what was read, and what was there only of what failed", () => {
    const folder = afterReading(before, { entries: entries("a.md", "plans"), order: {}, unread: ["plans"] });
    expect(folder).toEqual({ entries: entries("a.md", "plans", "plans/b.md"), order: {}, failed: "some" });
    const note = afterReading(before, { entries: entries("plans"), order, unread: ["a.md"] });
    expect(note).toEqual({ entries: entries("plans", "a.md"), order, failed: "some" });
  });
  test("a project never read before that fails has nothing to show, and says it", () => {
    expect(afterReading(undefined, null)).toEqual({ entries: [], order: {}, failed: "all" });
    expect(afterReading(undefined, { entries: [], order: {}, unread: ["a.md"] }).failed).toBe("all");
    expect(afterReading(undefined, { entries: entries("plans"), order: {}, unread: ["plans"] }).failed).toBe("all");
  });
  test("the failure goes when it is read again", () => {
    const failed = afterReading(before, null);
    expect(afterReading(failed, { entries: entries("a.md"), order: {}, unread: [] }).failed).toBeNull();
  });
});

describe("where a new note or folder can go", () => {
  /* the "No project" of two areas, then the projects */
  const scopes = ["_general", "_work", "acme-portal", "home-server"].map((id) => ({ id }));

  test("every project and the No project of each area, in the order of the list", () => {
    expect(placesToCreate(scopes, "all")).toEqual(scopes);
  });
  test("only the project in the filter", () => {
    expect(placesToCreate(scopes, "home-server")).toEqual([{ id: "home-server" }]);
    expect(placesToCreate(scopes, "_work")).toEqual([{ id: "_work" }]);
  });
  test("every one when the project in the filter is not in the area seen", () => {
    expect(placesToCreate(scopes, "gone")).toEqual(scopes);
  });
});

describe("C5: when the list scrolls during a drag", () => {
  const speed = (y: number) => edgeSpeed(y, 100, 500);

  test("up near its top and down near its bottom, faster the nearer", () => {
    expect(speed(130)).toBeLessThan(0);
    expect(speed(110)).toBeLessThan(speed(130));
    expect(speed(470)).toBeGreaterThan(0);
    expect(speed(490)).toBeGreaterThan(speed(470));
  });
  test("not in the middle, nor with the pointer out of it", () => {
    for (const y of [300, 99, 501]) expect(speed(y)).toBe(0);
  });
});

describe("which projects are in the list, and what is said to be empty", () => {
  type Entry = { path: string; kind: "note" | "folder" };
  const has = (...entries: Entry[]): Listed<Entry> => ({ entries, order: {}, failed: null });
  const note: Entry = { path: "a.md", kind: "note" };
  const folder: Entry = { path: "plans", kind: "folder" };
  const empty = has();
  const failed: Listed<Entry> = { ...empty, failed: "all" };
  const scopes = ["_general", "acme-portal", "home-server"].map((id) => ({ id }));
  const listed = (lists: Record<string, Listed<Entry>>, filter = "all") =>
    listedProjects(scopes, lists, filter).map((p) => p.id);

  test("C1: only the project with notes", () => {
    expect(listed({ _general: empty, "acme-portal": has(note), "home-server": empty })).toEqual(["acme-portal"]);
  });
  test("C2: No project only with a note or a folder", () => {
    const others = { "acme-portal": has(note), "home-server": empty };
    expect(listed({ ...others, _general: empty })).toEqual(["acme-portal"]);
    expect(listed({ ...others, _general: has(note) })).toEqual(["_general", "acme-portal"]);
    expect(listed({ ...others, _general: has(folder) })).toEqual(["_general", "acme-portal"]);
  });
  test("C3: a project with only folders", () => {
    expect(listed({ _general: empty, "acme-portal": empty, "home-server": has(folder) })).toEqual(["home-server"]);
  });
  test("one that failed is in the list, one not read yet is not", () => {
    expect(listed({ _general: empty, "acme-portal": failed })).toEqual(["acme-portal"]);
  });
  test("C5: the empty ones asked for come after the others, which keep their order", () => {
    const lists = { _general: empty, "acme-portal": has(note), "home-server": has(folder), "spanish-b2": empty };
    const all = [...scopes, { id: "spanish-b2" }, { id: "not-read" }];
    const during = (withEmpty: (id: string) => boolean, filter = "all") =>
      listedProjects(all, lists, filter, withEmpty).map((p) => p.id);
    expect(during(() => true)).toEqual(["acme-portal", "home-server", "_general", "spanish-b2"]);
    expect(during((id) => id === "spanish-b2")).toEqual(["acme-portal", "home-server", "spanish-b2"]);
    expect(during(() => true, "acme-portal")).toEqual(["acme-portal"]);
  });
  test("C8: the project in the filter, alone, though it is empty", () => {
    const lists = { _general: empty, "acme-portal": has(note), "home-server": empty };
    expect(listed(lists, "home-server")).toEqual(["home-server"]);
    expect(emptyNotice(scopes, lists, "home-server")).toBe("project");
    expect(emptyNotice(scopes, lists, "acme-portal")).toBeNull();
  });
  test("a project in the filter that is not in the area seen does not count", () => {
    const lists = { _general: empty, "acme-portal": has(note), "home-server": empty };
    expect(listed(lists, "gone")).toEqual(["acme-portal"]);
    expect(emptyNotice(scopes, { ...lists, "acme-portal": empty }, "gone")).toBe("all");
  });
  test("C11: one notice only when everything in the area was read and it has nothing", () => {
    const lists = { _general: empty, "acme-portal": empty, "home-server": empty };
    /* what another area has does not count */
    expect(emptyNotice(scopes, { ...lists, "spanish-b2": has(note) }, "all")).toBe("all");
    expect(emptyNotice(scopes, { ...lists, "home-server": has(note) }, "all")).toBeNull();
    expect(emptyNotice(scopes, { ...lists, "home-server": has(folder) }, "all")).toBeNull();
    expect(emptyNotice(scopes, { ...lists, "home-server": failed }, "all")).toBeNull();
    expect(emptyNotice(scopes, { _general: empty, "acme-portal": empty }, "all")).toBeNull();
    expect(emptyNotice([], lists, "all")).toBeNull();
  });
});
