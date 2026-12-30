/* The rules of the Notes page's list. */
import { describe, expect, test } from "bun:test";
import { afterReading, placesToCreate } from "../ui/model/note-list.ts";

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
