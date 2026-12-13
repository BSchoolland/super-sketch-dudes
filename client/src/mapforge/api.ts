import { api, apiBlob } from "../account";
import type { MapStrokes } from "../../../shared/map-strokes";

/** A map the player drew, as the site describes it (server/map-forge.ts). */
export interface MapEntry {
  id: string; name: string; description: string;
  status: "queued" | "judging" | "forging" | "ready" | "failed" | "blocked";
  stage: string | null; error: string | null;
  createdAt: number; updatedAt: number;
  /** Under the API root; the player's own, so it's fetched with their session. */
  drawingUrl: string;
  bundleUrl: string | null;
  /** Starred by its maker: in their stage select, and in online rooms they host. */
  favorite: boolean;
  /** Failed through no fault of the maker: TRY AGAIN sends it back once, free. */
  retryable: boolean;
}

/** What a map was made from: to start a copy with. */
export interface MapSource { name: string; description: string; strokes: MapStrokes }

/** The signed-in player's maps, and whether they may make them; shared by every screen. */
export const myForgedMaps: { maps: MapEntry[] | null; canMake: boolean; error: string } = { maps: null, canMake: false, error: "" };

export const mapForgeApi = {
  list: () => api<{ canMake: boolean; maps: MapEntry[] }>("/map-forge"),
  submit: (b: { name: string; description: string; drawing: string; markup: string; strokes: MapStrokes }) => api<{ id: string }>("/map-forge", { method: "POST", body: JSON.stringify(b) }),
  retry: (id: string) => api<MapEntry>(`/map-forge/${id}/retry`, { method: "POST", body: "{}" }),
  remove: (id: string) => api<void>(`/map-forge/${id}`, { method: "DELETE" }),
  source: (id: string) => api<MapSource>(`/map-forge/${id}/source`),
  favorite: (id: string, on: boolean) => api<MapEntry>(`/map-forge/${id}/favorite`, { method: "POST", body: JSON.stringify({ on }) }),
};

export async function refreshForgedMaps(): Promise<void> {
  try {
    const r = await mapForgeApi.list();
    myForgedMaps.maps = r.maps; myForgedMaps.canMake = r.canMake; myForgedMaps.error = "";
  } catch (error) {
    console.error("maps fetch failed", error);
    myForgedMaps.error = error instanceof Error ? error.message : String(error);
  }
}

export function forgetForgedMaps(): void {
  myForgedMaps.maps = null; myForgedMaps.canMake = false; myForgedMaps.error = "";
}

/** The card picture for a stage that's one of this maker's maps: its drawing. */
export function madeThumb(stageId: string): HTMLImageElement | null {
  const m = myForgedMaps.maps?.find((x) => x.id === stageId);
  return m ? thumbOf(m) : null;
}

const thumbs = new Map<string, HTMLImageElement | "loading">();
/** A map's drawing for its card, fetched once with the player's session. */
export function thumbOf(m: MapEntry): HTMLImageElement | null {
  const got = thumbs.get(m.id);
  if (got && got !== "loading") return got;
  if (!got) {
    thumbs.set(m.id, "loading");
    void apiBlob(m.drawingUrl).then(
      (blob) => { const img = new Image(); img.onload = () => thumbs.set(m.id, img); img.src = URL.createObjectURL(blob); },
      (error: unknown) => { console.error(`map ${m.id}: drawing failed to load`, error); thumbs.delete(m.id); },
    );
  }
  return null;
}
