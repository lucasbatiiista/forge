/* Dragging a note or a folder in the Notes page: the empty projects come to the list while it lasts, in the window. */
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { openForge } from "./forge.ts";
import { mouse } from "./mouse.ts";

const EMPTY = ["No project", "Finannze", "Home server", "3D travel map"];
const PROJECTS = ["Acme Portal", "Spanish B2", ...EMPTY];
const NOTES = ["alpha", "omega", "plans", "beta"];
const DATA = {
  "projects/acme-portal/notes/alpha.md": "# Alpha\n",
  "projects/acme-portal/notes/omega.md": "# Omega\n",
  "projects/acme-portal/notes/plans/draft.md": "# Draft\n",
  "projects/spanish-b2/notes/beta.md": "# Beta\n",
};
/* a list that does not fit on the screen */
const TALL = Object.fromEntries(
  Array.from({ length: 40 }, (_, i) => [`projects/acme-portal/notes/page-${i + 10}.md`, `# Page ${i + 10}\n`]),
);

let forge: Awaited<ReturnType<typeof openForge>>;
afterEach(async () => {
  await mouse.up().catch(() => {}); // a test that fails in the middle of a drag does not leave the button held
  await forge?.close();
});

const open = async (files: Record<string, string>) => {
  forge = await openForge(files);
  await forge.go("Notes");
  await firstRow().waitForDisplayed();
};
const ROWS = "//main//aside//*[@draggable='true']";
const row = (name: string) => forge.page.$(`${ROWS}[contains(., '${name}')]`);
const firstRow = () => forge.page.$(`(${ROWS})[1]`);
const inList = (project: string) => forge.page.$(`//main//aside//button[.//span[normalize-space()='${project}']]`);
const outside = () => forge.page.$("(//main//h1)[1]"); // the page's title: an open note has one too

/** The projects and notes of the list with where each is on the screen, from top to bottom. */
const places = () =>
  forge.page.execute(
    (names: string[]) =>
      [...document.querySelectorAll("main aside *")]
        .filter((e) => !e.childElementCount && names.includes(e.textContent?.trim() ?? ""))
        .map((e) => ({ name: e.textContent?.trim() ?? "", top: Math.round(e.getBoundingClientRect().top) }))
        .sort((a, b) => a.top - b.top),
    [...PROJECTS, ...NOTES],
  );
const names = async () => (await places()).map((p) => p.name);
/** The projects of the list, each with what shows below it. */
const shown = async () => {
  const all: Record<string, string[]> = {};
  let last = "";
  for (const name of await names()) {
    if (PROJECTS.includes(name)) {
      last = name;
      all[name] = [];
    } else all[last]?.push(name);
  }
  return all;
};
const projects = async () => Object.keys(await shown());
const until = async (what: string, so: () => Promise<boolean>) => {
  try {
    await forge.page.waitUntil(so);
  } catch {
    throw new Error(`not so: ${what}. The list shows: ${JSON.stringify(await places())}`);
  }
};
/** `places` once the page has been still for a while: just after it opens it stops, and then moves a little once more. */
const settled = async () => {
  let last = "";
  let since = 0;
  await until("the list is still", async () => {
    const now = JSON.stringify(await places());
    if (now !== last || now === "[]") {
      last = now;
      since = performance.now();
    }
    return performance.now() - since > 500;
  });
  return places();
};
const emptyCome = () =>
  until("every empty project is in the list during the drag", async () => {
    const there = await projects();
    return EMPTY.every((p) => there.includes(p));
  });
const emptyGo = (...but: string[]) =>
  until("the projects still empty are out of the list", async () => {
    const there = await projects();
    return EMPTY.every((p) => there.includes(p) === but.includes(p));
  });
const written = (path: string) => until(`${path} exists`, async () => forge.has(path));
/** From now on, notes whether the project leaves the list, even for an instant. */
const watch = (project: string) =>
  forge.page.execute((name: string) => {
    const there = () =>
      [...document.querySelectorAll("main aside button span")].some((e) => e.textContent?.trim() === name);
    new MutationObserver(() => {
      if (!there()) document.documentElement.dataset.left = "yes";
    }).observe(document.body, { childList: true, subtree: true });
  }, project);
const left = () => forge.page.execute(() => document.documentElement.dataset.left === "yes");

/** The part of the list that scrolls: its limits on the screen, and how far it is from its start and its end. */
const scroller = () =>
  forge.page.execute(() => {
    const e = [...document.querySelectorAll("main aside, main aside *")].find(
      (x) => x.scrollHeight > x.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(x).overflowY),
    );
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      top: Math.max(r.top, 0),
      bottom: Math.min(r.bottom, window.innerHeight),
      above: e.scrollTop,
      below: e.scrollHeight - e.clientHeight - e.scrollTop,
    };
  });
const tall = async () => {
  const s = await scroller();
  if (!s) throw new Error("the list fits on the screen: there is nothing to scroll");
  return s;
};
/** Takes the pointer near an edge of the list and holds it there, still. */
const toEdge = async (drag: Awaited<ReturnType<typeof forge.grab>>, edge: "top" | "bottom") => {
  const s = await tall();
  await drag.to(s.x, edge === "top" ? s.top + 10 : s.bottom - 10);
};

describe("C5: when the drag starts", () => {
  for (const [kind, name] of [
    ["note", "alpha"],
    ["folder", "plans"],
  ] as const)
    test(`C5: with a ${kind}, the empty projects come at the end of the list and the others do not move`, async () => {
      await open(DATA);
      await row("beta").waitForDisplayed();
      const before = await settled();
      expect((await projects()).sort()).toEqual(["Acme Portal", "Spanish B2"]);

      await forge.grab(row(name));
      await emptyCome();
      const during = await settled();
      expect(during.slice(0, before.length)).toEqual(before);
      const added = during.slice(before.length).map((p) => p.name);
      expect(added.sort()).toEqual([...EMPTY].sort());
      /* only their names */
      expect(await forge.page.$("//main//aside//*[normalize-space()='No notes yet']").isExisting()).toBe(false);
    });

  test("C5: the list scrolls by itself with the pointer near its bottom and its top", async () => {
    await open(TALL);
    await settled();
    expect((await tall()).above).toBe(0);

    const drag = await forge.grab(firstRow());
    await emptyCome();
    await toEdge(drag, "bottom");
    await until("the list scrolled to its end", async () => (await tall()).below <= 1);
    const { bottom } = await tall();
    for (const p of await places()) if (EMPTY.includes(p.name)) expect(p.top).toBeLessThan(bottom);

    await toEdge(drag, "top");
    await until("the list scrolled back to its start", async () => (await tall()).above <= 1);
  });

  test("C5: with a project in the filter, no empty project comes", async () => {
    await open(DATA);
    await settled();
    const free = await forge.grab(row("alpha"));
    await emptyCome();
    await free.over(outside());
    await free.drop();
    await emptyGo();

    await forge.page.$("button[aria-label='Project']").click();
    await forge.page.$("//li[@role='option'][.//span[normalize-space()='Acme Portal']]").click();
    await until("only the project in the filter is in the list", async () => (await projects()).length === 1);
    await settled();
    await forge.page.execute(() => {
      document.addEventListener(
        "dragstart",
        () => {
          document.documentElement.dataset.dragging = "yes";
        },
        true,
      );
    });
    const drag = await forge.grab(row("alpha"));
    await drag.over(row("omega"));
    await until("the drag started", () =>
      forge.page.execute(() => document.documentElement.dataset.dragging === "yes"),
    );
    await Bun.sleep(500); // the time they would have to come
    expect(await projects()).toEqual(["Acme Portal"]);
  });
});

describe("C6: dropping in an empty project", () => {
  test("C6: the note goes to it, and it stays in the list all the while", async () => {
    await open(DATA);
    await settled();
    const drag = await forge.grab(row("alpha"));
    await emptyCome();
    await watch("Home server");
    await drag.over(inList("Home server"));
    await drag.drop();

    await written("projects/home-server/notes/alpha.md");
    expect(forge.has("projects/acme-portal/notes/alpha.md")).toBe(false);
    await until("the note is below Home server", async () => !!(await shown())["Home server"]?.includes("alpha"));
    await emptyGo("Home server");
    expect((await shown())["Acme Portal"]).not.toContain("alpha");
    expect(await left()).toBe(false);
  });

  test("C6: a folder goes to it with its notes, and it stays in the list", async () => {
    await open(DATA);
    await settled();
    const drag = await forge.grab(row("plans"));
    await emptyCome();
    await drag.over(inList("Finannze"));
    await drag.drop();

    await written("projects/finannze/notes/plans/draft.md");
    expect(forge.has("projects/acme-portal/notes/plans")).toBe(false);
    await until("the folder is below Finannze", async () => !!(await shown()).Finannze?.includes("plans"));
    await emptyGo("Finannze");
  });

  test("C6: a note goes to one that only shows after the list scrolls", async () => {
    await open(TALL);
    await settled();
    const drag = await forge.grab(firstRow());
    await emptyCome();
    await toEdge(drag, "bottom");
    await until("the list scrolled to its end", async () => (await tall()).below <= 1);
    await drag.over(inList("Home server"));
    await drag.drop();

    const notes = (project: string) => {
      const folder = `projects/${project}/notes`;
      return forge.has(folder) ? readdirSync(join(forge.home, folder)).filter((f) => f.endsWith(".md")).length : 0;
    };
    await until("the note is in Home server", async () => notes("home-server") === 1);
    expect(notes("acme-portal")).toBe(39);
    await emptyGo("Home server");
  });
});

describe("C7: when the drag ends", () => {
  test("C7: dropped in another project with notes, the empty ones go", async () => {
    await open(DATA);
    await settled();
    const drag = await forge.grab(row("alpha"));
    await emptyCome();
    await drag.over(row("beta"));
    await drag.drop();
    await written("projects/spanish-b2/notes/alpha.md");
    await emptyGo();
    expect((await projects()).sort()).toEqual(["Acme Portal", "Spanish B2"]);
  });

  test("C7: released where nothing takes it, the empty ones go and the list is as it was", async () => {
    await open(DATA);
    const before = await settled();
    const drag = await forge.grab(row("alpha"));
    await emptyCome();
    await drag.over(outside());
    await drag.drop();
    await emptyGo();
    expect(await settled()).toEqual(before);
    expect(forge.has("projects/acme-portal/notes/alpha.md")).toBe(true);
  });
});
