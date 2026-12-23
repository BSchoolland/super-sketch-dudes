/**
 * The front page's about sections, which the server puts under the canvas (server/home.ts). They are shown, and the
 * page scrolls, only while open: the title screen's tab opens them, PLAY or scrolling back to the top closes them.
 * Nothing of them loads until then; the clip (the front page's; a character's page has its picture instead) plays only
 * while they're open.
 */
let sections: HTMLElement | null = null;
let clip: HTMLVideoElement | null = null;

/** This page has the sections (the front page; not the shell's). */
export const hasAbout = (): boolean => sections !== null;

export const aboutOpen = (): boolean => document.documentElement.classList.contains("about");

const watchers = new Set<() => void>();
/** `fn` runs whenever the sections open or close. */
export function onAbout(fn: () => void): void {
  watchers.add(fn);
}

function set(open: boolean): void {
  document.documentElement.classList.toggle("about", open);
  for (const fn of watchers) fn();
}

export function openAbout(): void {
  if (!sections) throw new Error("this page has no about sections");
  set(true);
  sections.scrollIntoView({ block: "start" });
  // closing them before it starts interrupts it
  clip?.play().catch((error: unknown) => { if (!(error instanceof DOMException && error.name === "AbortError")) throw error; });
}

function shut(): void {
  set(false);
  clip?.pause();
}

/** At once, wherever the page was: something other than the title screen is up. */
export function closeAbout(): void {
  if (!aboutOpen()) return;
  shut();
  window.scrollTo({ top: 0, behavior: "instant" });
}

/** Finds the sections on the page and follows its scroll (page.ts). */
export function startAbout(): void {
  sections = document.getElementById("about");
  if (!sections) return;
  clip = sections.querySelector("video");
  window.addEventListener("scroll", () => { if (window.scrollY === 0 && aboutOpen()) shut(); }, { passive: true });
  sections.querySelectorAll<HTMLAnchorElement>("a.up").forEach((up) => {
    up.addEventListener("click", (e) => {
      e.preventDefault();
      up.blur();
      window.scrollTo({ top: 0 });
    });
  });
}
