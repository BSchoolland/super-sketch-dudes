/** MAPS' COMMUNITY orders: BEST (Ben's picks, then the most saved), MOST SAVED, NEWEST. */
export type MapSort = "best" | "saved" | "newest";
export const MAP_SORTS: readonly MapSort[] = ["best", "saved", "newest"];

/** Someone's map in COMMUNITY, or one the player saved (server/map-community.ts). */
export interface CommunityMap {
  id: string; name: string; description: string; maker: string; bundleUrl: string; thumbUrl: string; createdAt: number;
  saves: number; saved: boolean; best: boolean;
}
