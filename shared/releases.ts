/** What a release adds that's worth a NEW sticker: a title button (CHARACTERS, BOUNTIES, MAPS) or CHARACTERS' COMMUNITY tab. */
export const FRESH = ["characters", "community", "bounties", "maps"] as const;
export type Fresh = (typeof FRESH)[number];

/** A paragraph of a release's card, or a headed one. */
export type Note = string | { head: string; text: string };

/** A version that shows returning players a card the first time they play it. */
export interface Release {
  version: string;
  title: string;
  /** Ben's note, one paragraph per entry; {made} becomes how many characters players have made. */
  note: Note[];
  fresh: Fresh[];
  /** A picture for the card's art band, under client/public; without one, the most played community fighters hop there. */
  image?: string;
}

/** Oldest first. */
export const RELEASES: Release[] = [
  {
    version: "0.2.0",
    title: "COMMUNITY CHARACTERS UPDATE",
    note: [
      "Hey Dudes!",
      "This is the first big update to the game! You've all been hard at work making characters, and there are now {made} player-made characters in the game. That's a lot!",
      "To let you try them all, there's now a community characters page where you can see what other people have made and do battle with those characters as well as your own.",
      "The more people who save a character and play matches with it, the higher it will appear on the list!",
    ],
    fresh: ["characters", "community"],
  },
  {
    version: "0.3.0",
    title: "HUGE UPDATE!",
    note: [
      { head: "Draw your own maps", text: "You can now draw your own maps and get them added to the game, just like characters. Map generations are rare, so use them wisely! I'm really excited about this one." },
      { head: "Bounties", text: "I've also reworked how character limits work: rather than having exactly 10 a day, you now earn drawings by completing quests, and you can save up to 15. You should still get roughly the same number of characters per day as before." },
      { head: "Meme sound effects", text: "All new characters now come with their very own sound effects. You can ask for specific things or the game will come up with sounds for you. I made it a little unhinged, so if you don't want to get spammed with meme sounds you can turn this off in settings." },
    ],
    fresh: ["bounties", "maps"],
    image: "news/0.3.0.jpg",
  },
];

/** How long NEW stickers stay up after a player first plays the release that added them. */
export const FRESH_MS = 2 * 24 * 60 * 60 * 1000;

/** -1, 0 or 1 as version a is older than, the same as or newer than b ("0.10.0" is newer than "0.9.3"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** The releases a player last on `from` hasn't seen yet, up to `to`, oldest first. */
export function releasesSince(from: string, to: string): Release[] {
  return RELEASES.filter((r) => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0);
}
