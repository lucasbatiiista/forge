/* The rules of the Notes page's list. */
import { describe, expect, test } from "bun:test";
import { placesToCreate } from "../ui/model/note-list.ts";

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
