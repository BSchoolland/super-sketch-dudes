import type { Stage, State } from "../../../shared/types";
import { buildMapStage, checkBundle, lintDrawSource, type MapBundle } from "../../../shared/gen/map-load";
import { importGenerated } from "../../../shared/gen/load";
import { registerStage, stages } from "../../../shared/stages/index";
import type { Camera } from "../render/camera";
import { makeKit, type Kit, type MapDrawer } from "./kit";

/**
 * Made maps in the browser (docs/MAP-GENERATOR.md): fetch a bundle, build its stage (shared/gen/map-load.ts) and
 * register it, load its art, and make its drawer from draw.js with the kit. The renderer asks `drawerOf(stage)`.
 */
const drawers = new Map<string, MapDrawer>();
const loaded = new Map<string, Promise<Stage>>();

/** Maps that ship with the game as map bundles, by stage id. */
export const SHIPPED_MAPS: Record<string, string> = Object.fromEntries(
  ["skyisland", "overpass", "skyline", "island", "default", "desert", "practice"].map((id) => [id, `maps/${id}/bundle.json`]),
);
/**
 * The site's maps the pickable ones were made as (each bundle's `id`): in COMMUNITY to save and copy like anyone's, but
 * a room offering one offers the copy that ships.
 */
export const SHIPPED_AS: Record<string, string> = { overpass: "fmap-3e2bf2fca4", skyline: "fmap-e634a5aac8", default: "fmap-6c0adbd09c", desert: "fmap-f4f251d3a5" };
/** The shipped maps in the stage select, in order (Sky Island, the map generator's exemplar, and Island, taken out of it, are playable by id only: old replays name them; Practice is only where PRACTICE is). */
export const PICKABLE_MAPS = Object.keys(SHIPPED_AS);

const thumbs = new Map<string, HTMLImageElement>();
/** A shipped map's card picture (the maker's drawing), once loaded. */
export const shippedThumb = (id: string): HTMLImageElement | undefined => thumbs.get(id);

/** Loads every map in the stage select, in the background; one that fails is said loudly and left out of it. */
export function loadPickableMaps(): void {
  for (const id of PICKABLE_MAPS) {
    const base = new URL(`maps/${id}/`, new URL(import.meta.env.BASE_URL, location.href));
    void loadMapBundle(SHIPPED_MAPS[id], id).then(
      () => image(new URL("art/thumb.webp", base).href).then((img) => { thumbs.set(id, img); }),
    ).catch((error: unknown) => console.error(`map ${id} failed to load: it's left out of the stage select`, error));
  }
}

export interface MapLoad { state: "loading" | "ready" | "failed"; error: string }
const made = new Map<string, MapLoad>();
/**
 * A player's map (one a room offers) loading under its id, started the first time it's asked for. One that fails is
 * said once in the console and stays failed for the session.
 */
export function mapLoad(id: string, bundleUrl: string): MapLoad {
  const key = `${id} ${bundleUrl}`;
  let load = made.get(key);
  if (load) return load;
  const l: MapLoad = { state: "loading", error: "" };
  made.set(key, (load = l));
  loadMapBundle(bundleUrl, id).then(
    () => { l.state = "ready"; },
    (error: unknown) => { l.state = "failed"; l.error = error instanceof Error ? error.message : String(error); console.error(`map ${id} (${bundleUrl}) failed to load`, error); },
  );
  return load;
}

/** Whether shipped map `id` is ready to be picked. */
export const pickable = (id: string): boolean => drawers.has(id) && thumbs.has(id);

export const drawerOf = (stage: Stage): MapDrawer | undefined => drawers.get(stage.id);

function image(url: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error(`map art ${url} failed to load`));
    img.src = url;
  });
}

async function text(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} is HTTP ${res.status}`);
  return res.text();
}

/**
 * A draw module whose function throws is switched off for the rest of the session, said once in the console, and the
 * stage falls back to plain pencil platforms (`drawerOf` returns nothing), so the match stays playable and readable.
 */
function guarded(id: string, d: MapDrawer): MapDrawer {
  const off = (what: string, err: unknown) => {
    console.error(`map ${id}: draw.js ${what} threw, drawing plain platforms instead:`, err);
    drawers.delete(id);
  };
  return {
    backdrop: d.backdrop && ((ctx: CanvasRenderingContext2D, cam: Camera, state: State, stage: Stage) => { ctx.save(); try { d.backdrop!(ctx, cam, state, stage); } catch (err) { off("backdrop", err); } finally { ctx.restore(); } }),
    stage: (ctx, state, stage) => { ctx.save(); try { d.stage(ctx, state, stage); } catch (err) { off("stage", err); } finally { ctx.restore(); } },
    front: d.front && ((ctx: CanvasRenderingContext2D, state: State, stage: Stage) => { ctx.save(); try { d.front!(ctx, state, stage); } catch (err) { off("front", err); } finally { ctx.restore(); } }),
  };
}

/** Loads (once) the made map at `bundleUrl` (relative to the game's base) under stage id `id`, and returns its stage. */
export function loadMapBundle(bundleUrl: string, id?: string): Promise<Stage> {
  const key = `${id ?? ""} ${bundleUrl}`;
  let p = loaded.get(key);
  if (!p) {
    p = (async () => {
      const base = new URL(bundleUrl, new URL(import.meta.env.BASE_URL, location.href));
      const bundle = JSON.parse(await text(base.href)) as MapBundle;
      const problems = checkBundle(bundle);
      if (problems.length) throw new Error(`${bundleUrl}: ${problems.join("; ")}`);
      const stageId = id ?? bundle.id;
      const at = (rel: string) => new URL(rel, base).href;
      const [stageSrc, drawSrc] = await Promise.all([text(at(bundle.stage)), text(at(bundle.draw))]);
      const { stage, shared } = await buildMapStage(stageId, bundle.name, stageSrc);
      const art: Record<string, unknown> = {};
      await Promise.all(bundle.art.map(async (rel) => {
        art[rel] = /\.json$/i.test(rel) ? JSON.parse(await text(at(rel))) : await image(at(rel));
      }));
      const make = await importGenerated<(kit: Kit) => MapDrawer>(drawSrc, lintDrawSource, "draw.js");
      const drawer = make(makeKit(Object.freeze(art), Object.freeze(shared)));
      if (!drawer || typeof drawer.stage !== "function") throw new Error("draw.js make(kit) must return { stage, backdrop?, front? }");
      if (stages[stageId] && stages[stageId] !== stage) delete stages[stageId];
      registerStage(stage);
      drawers.set(stageId, guarded(stageId, drawer));
      return stage;
    })();
    loaded.set(key, p);
    p.catch(() => loaded.delete(key));
  }
  return p;
}

/** Makes sure stage `id` can be played: a built-in stage already is; a shipped made map gets loaded. */
export async function ensureStage(id: string): Promise<void> {
  if (stages[id] && (!SHIPPED_MAPS[id] || drawers.has(id))) return;
  const url = SHIPPED_MAPS[id];
  if (!url) throw new Error(`unknown stage ${id}`);
  await loadMapBundle(url, id);
}
