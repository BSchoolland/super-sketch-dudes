import { api, apiBlob } from "../account";
import type { MapStrokes } from "../../../shared/map-strokes";
import type { RoomMap } from "../../../shared/lobby";
import type { MapSort } from "../../../shared/map-community";

/** A map the player drew, as the site describes it (server/map-jobs.ts). */
export interface MapEntry {
  id: string; name: string; description: string;
  status: "queued" | "judging" | "making" | "ready" | "failed" | "blocked";
  stage: string | null; error: string | null;
  createdAt: number; updatedAt: number;
  /** Under the API root; the player's own, so it's fetched with their session. */
  drawingUrl: string;
  bundleUrl: string | null;
  /** Failed through no fault of the maker: TRY AGAIN sends it back once, free. */
  retryable: boolean;
  /** Its picture once it's made: the generator's pick from the map in play. */
  thumbUrl: string | null;
  /** When it should be ready, while it's in line or being made. */
  readyAt: number | null;
  /** When the worker took it, while it's being made. */
  startedAt: number | null;
  /** Made and offered to everyone (not held, not private): in COMMUNITY, with a share link that opens. */
  shared: boolean;
  /** SHARE WITH EVERYONE, as the player left it. */
  public: boolean;
}

/** Someone's map in COMMUNITY, or one the player saved (server/map-community.ts). */
export interface CommunityMap {
  id: string; name: string; description: string; maker: string; bundleUrl: string; thumbUrl: string; createdAt: number;
  saves: number; saved: boolean; best: boolean;
}

/** COMMUNITY in the sort it was last asked for, and whether the player picks BEST; null until fetched. */
export const communityMaps: { maps: CommunityMap[] | null; sort: MapSort; picker: boolean; error: string } = { maps: null, sort: "best", picker: false, error: "" };
/** A late answer for a sort the player has since left is dropped. */
export async function refreshCommunityMaps(sort: MapSort = communityMaps.sort): Promise<void> {
  communityMaps.sort = sort;
  try {
    const r = await api<{ maps: CommunityMap[]; picker: boolean }>(`/maps/community?sort=${sort}`);
    if (communityMaps.sort !== sort) return;
    communityMaps.maps = r.maps; communityMaps.picker = r.picker; communityMaps.error = "";
  } catch (error) {
    console.error("community maps fetch failed", error);
    communityMaps.error = error instanceof Error ? error.message : String(error);
  }
}

/** The maps the player saved from COMMUNITY, newest save first; null until fetched. */
export const savedMaps: { maps: CommunityMap[] | null; error: string } = { maps: null, error: "" };
export async function refreshSavedMaps(): Promise<void> {
  try {
    savedMaps.maps = (await api<{ maps: CommunityMap[] }>("/maps/saved")).maps; savedMaps.error = "";
  } catch (error) {
    console.error("saved maps fetch failed", error);
    savedMaps.error = error instanceof Error ? error.message : String(error);
  }
}

/** The player's starred maps (their own and saved ones), by id, with when; null until fetched. */
export const mapFavorites: { at: Map<string, number> | null; error: string } = { at: null, error: "" };
export async function refreshMapFavorites(): Promise<void> {
  try {
    mapFavorites.at = new Map(Object.entries((await api<{ favorites: Record<string, number> }>("/maps/favorites")).favorites)); mapFavorites.error = "";
  } catch (error) {
    console.error("map favorites fetch failed", error);
    mapFavorites.error = error instanceof Error ? error.message : String(error);
  }
}

export const communityMapsApi = {
  one: (id: string) => api<{ map: CommunityMap }>(`/maps/community/${encodeURIComponent(id)}`),
  save: (id: string, on: boolean) => api<{ saved: boolean }>(`/maps/saved/${encodeURIComponent(id)}`, { method: on ? "POST" : "DELETE", body: on ? "{}" : undefined }),
  favorite: (id: string, favorite: boolean) => api<{ favorite: boolean }>(`/maps/${encodeURIComponent(id)}/favorite`, { method: "POST", body: JSON.stringify({ favorite }) }),
  best: (id: string, best: boolean) => api<{ best: boolean }>(`/maps/community/${encodeURIComponent(id)}/best`, { method: "POST", body: JSON.stringify({ best }) }),
};

/** What a map was made from: to start a copy with. */
export interface MapSource { name: string; description: string; strokes: MapStrokes }

/** The signed-in player's maps; shared by every screen. */
export const myMadeMaps: { maps: MapEntry[] | null; error: string } = { maps: null, error: "" };

export const mapJobsApi = {
  list: () => api<{ maps: MapEntry[] }>("/maps"),
  submit: (b: { name: string; description: string; drawing: string; markup: string; strokes: MapStrokes }) => api<{ id: string }>("/maps", { method: "POST", body: JSON.stringify(b) }),
  retry: (id: string) => api<MapEntry>(`/maps/${id}/retry`, { method: "POST", body: "{}" }),
  remove: (id: string) => api<void>(`/maps/${id}`, { method: "DELETE" }),
  source: (id: string) => api<MapSource>(`/maps/${id}/source`),
  setPublic: (id: string, on: boolean) => api<MapEntry>(`/maps/${id}/public`, { method: "POST", body: JSON.stringify({ public: on }) }),
};

export async function refreshMadeMaps(): Promise<void> {
  try {
    const r = await mapJobsApi.list();
    myMadeMaps.maps = r.maps; myMadeMaps.error = "";
  } catch (error) {
    console.error("maps fetch failed", error);
    myMadeMaps.error = error instanceof Error ? error.message : String(error);
  }
}

export function forgetMadeMaps(): void {
  myMadeMaps.maps = null; myMadeMaps.error = "";
  savedMaps.maps = null; savedMaps.error = "";
  mapFavorites.at = null; mapFavorites.error = "";
}

const pictures = new Map<string, HTMLImageElement | "loading" | "failed">();
/** A picture the API serves with the player's session, fetched once; null until it has loaded (or if it failed, said once). */
function picture(url: string): HTMLImageElement | null {
  const got = pictures.get(url);
  if (got) return typeof got === "string" ? null : got;
  pictures.set(url, "loading");
  void apiBlob(url).then(
    (blob) => { const img = new Image(); img.onload = () => pictures.set(url, img); img.src = URL.createObjectURL(blob); },
    (error: unknown) => { console.error(`${url} failed to load`, error); pictures.set(url, "failed"); },
  );
  return null;
}

/** A map's picture once it's made, its drawing till then: for its own page and its card in MAPS. */
export const thumbOf = (m: { drawingUrl?: string; thumbUrl: string | null }): HTMLImageElement | null => picture(m.thumbUrl ?? m.drawingUrl!);
/** A room's map's card picture in the stage select. */
export const roomThumb = (m: RoomMap): HTMLImageElement | null => picture(m.thumbUrl);
