/** What a release adds that's worth a NEW sticker: a title button (CHARACTERS, BOUNTIES, MAPS) or CHARACTERS' COMMUNITY tab. */
export const FRESH = ["characters", "community", "bounties", "maps"] as const;
export type Fresh = (typeof FRESH)[number];

/** A version that shows returning players a card the first time they play it. */
export interface Release {
  version: string;
  title: string;
  /** Ben's note, one paragraph per entry; {made} becomes how many characters players have made. */
  note: string[];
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
    title: "SUPER SKETCH UPDATE",
    note: [
      "Hey Dudes!",
      "This is the biggest update to the game so far! New characters now come with their own sound effects and a taunt. Press T (or Back on a controller) in a battle to show off.",
      "You can draw your own maps now too, and when you battle with friends, everyone's maps are in the stage picker.",
      "Bounties give out new characters and maps every day for playing the game. Maps only come from bounties, so get battling!",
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
