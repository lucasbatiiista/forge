/* Which of the user's computers this page is of. It is read once, when the page loads: choosing another one loads the page
   again, so nothing of the one before stays on the screen. Every window shows the same one. */

export const HERE = "here";
const KEY = "forge-machine";
const NAME = "forge-machine-name";

const stored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
export const machine: string = stored(KEY) || HERE;
/** The screen is of this computer and the Forge of another. */
export const isAway = machine !== HERE;
export const machineName = isAway ? (stored(NAME) ?? machine) : "";

/** Its name changed while the page is of it: the next page starts with the new one. */
export const renamed = (name: string) => localStorage.setItem(NAME, name);
/** The end of a window's title. */
export const titled = (text: string) => `${text}${isAway ? ` · ${machineName}` : ""} · Forge`;
/** Whether the engine is one that this window's programs do not bring: of another computer, or of WSL. */
export const link = { far: isAway };

/** What is being written is saved as the page leaves, and still goes to the computer it is of. */
export function goTo(id: string, name = "") {
  if (id === HERE) {
    localStorage.removeItem(NAME);
    localStorage.removeItem(KEY);
  } else {
    localStorage.setItem(NAME, name);
    localStorage.setItem(KEY, id);
  }
  location.assign("/");
}
/* chosen in another window */
if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.key === KEY && (e.newValue || HERE) !== machine) location.assign("/");
  });

/* What the page remembers (the last note, the closed groups) names things of one computer, so each has its own. The look
   of the window (theme, language, sidebar) is not here: it is the same for all. */
const own = isAway ? `forge@${machine}/` : "";
const over = (store: () => Storage) => ({
  getItem: (key: string) => store().getItem(own + key),
  setItem: (key: string, value: string) => store().setItem(own + key, value),
  removeItem: (key: string) => store().removeItem(own + key),
  /** The ones of this computer. */
  keys: () =>
    Object.keys(store())
      .filter((k) => (own ? k.startsWith(own) : !k.startsWith("forge@")))
      .map((k) => k.slice(own.length)),
});
export const ownStorage = over(() => localStorage);
export const ownSession = over(() => sessionStorage);
/** One that left the list: another may get its id. */
export function forgetMachine(id: string) {
  for (const store of [localStorage, sessionStorage])
    for (const key of Object.keys(store)) if (key.startsWith(`forge@${id}/`)) store.removeItem(key);
}
