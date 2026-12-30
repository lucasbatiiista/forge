/* What the Notes page says of notes that cannot be read, in both languages. The window is tested in English only. */
import { expect, test } from "bun:test";
import "../ui/messages.ts";
import { catalogs } from "../ui/model/i18n.ts";

const { en, pt } = catalogs;

test.each([
  ["The notes could not be read.", "As anotações não puderam ser lidas."],
  ["Some notes could not be read.", "Algumas anotações não puderam ser lidas."],
  [
    'Some projects have notes that could not be read. Use "Try again" in the list.',
    'Há projetos cujas anotações não puderam ser lidas. Use "Tentar de novo" na lista.',
  ],
])("C17: “%s” is there in both languages", (english, portuguese) => {
  const keys = Object.keys(en).filter((k) => en[k] === english);
  expect(keys.map((k) => pt[k])).toContain(portuguese);
});

test("C17: the button has the name that the text beside it says, in both languages", () => {
  expect(en["gn.unreadAside"]).toContain(`"${en["gn.again"]}"`);
  expect(pt["gn.unreadAside"]).toContain(`"${pt["gn.again"]}"`);
});
