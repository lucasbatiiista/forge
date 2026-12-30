/* What the Notes page says of an empty project, in both languages. The window is tested in English only. */
import { expect, test } from "bun:test";
import "../ui/messages.ts";
import { catalogs } from "../ui/model/i18n.ts";

const { en, pt } = catalogs;

test("C8: an empty project in the filter has its text in both languages, with the project's name", () => {
  const texts = Object.keys(en).map((k) => [en[k], pt[k]].map((text) => String(text).replace(/\{\w+\}/g, "{}")));
  expect(texts).toContainEqual([
    "{} is empty. Create the first note here.",
    "{} está vazio. Crie a primeira anotação aqui.",
  ]);
});
