import { api, apiBlob } from "../account";
import type { MapStrokes } from "../../../shared/map-strokes";
import type { RoomMap } from "../../../shared/lobby";

/** A map the player drew, as the site describes it (server/map-forge.ts). */
export interface MapEntry {
  id: string; name: string; description: string;
  status: "queued" | "judging" | "forging" | "ready" | "failed" | "blocked";
  stage: string | null; error: string | null;
  createdAt: number; updatedAt: number;
  /** Under the API root; the player's own, so it's fetched with their session. */
  drawingUrl: string;
  bundleUrl: string | null;
  /** Failed through no fault of the maker: TRY AGAIN sends it back once, free. */
  retryable: boolean;
}

/** What a map was made from: to start a copy with. */
export interface MapSource { name: string; description: string; strokes: MapStrokes }

/** The signed-in player's maps; shared by every screen. */
export const myForgedMaps: { maps: MapEntry[] | null; error: string } = { maps: null, error: "" };

export const mapForgeApi = {
  list: () => api<{ maps: MapEntry[] }>("/map-forge"),
  submit: (b: { name: string; description: string; drawing: string; markup: string; strokes: MapStrokes }) => api<{ id: string }>("/map-forge", { method: "POST", body: JSON.stringify(b) }),
  retry: (id: string) => api<MapEntry>(`/map-forge/${id}/retry`, { method: "POST", body: "{}" }),
  remove: (id: string) => api<void>(`/map-forge/${id}`, { method: "DELETE" }),
  source: (id: string) => api<MapSource>(`/map-forge/${id}/source`),
};

export async function refreshForgedMaps(): Promise<void> {
  try {
    const r = await mapForgeApi.list();
    myForgedMaps.maps = r.maps; myForgedMaps.error = "";
  } catch (error) {
    console.error("maps fetch failed", error);
    myForgedMaps.error = error instanceof Error ? error.message : String(error);
  }
}

export function forgetForgedMaps(): void {
  myForgedMaps.maps = null; myForgedMaps.error = "";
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

/** A map's drawing, for its own page and its card in MAPS. */
export const thumbOf = (m: MapEntry): HTMLImageElement | null => picture(m.drawingUrl);
/** A room's map's card picture in the stage select. */
export const roomThumb = (m: RoomMap): HTMLImageElement | null => picture(m.thumbUrl);
