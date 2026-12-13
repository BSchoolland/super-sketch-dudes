# The map forge

A map maker draws a map on two layers, writes notes on the second, and submits it. The same two judges that look at
characters look at it; then a forge agent (Opus, medium effort, a session with full tools like the character forge)
turns it into a playable stage: the floors traced from the strokes, a stage script for what the map does, and its
own drawing code for how it looks. It replaces the staff map editor. Sending a map spends one of the player's map
generations (server/bounties.ts; bounties pay them); staff and a DEV_LOGIN server's players don't need one.

For now this is a developer tool (Ben adds maps to the game with it), so every limit is generous on purpose and
says so where it is set.

Sky Island (`shared/stages/skyisland.ts`, `client/src/render/skyisland.ts`) is the bar: the forge's exemplar is
Sky Island rebuilt in the forged format.

## Pieces and owners

| Piece | Where | Owner |
|---|---|---|
| Map drawing screen: two layers, zoom/pan, brush sizes, text on the markup layer, the maps list | `client/src/screens/mapforge*.ts`, `client/src/mapforge/pad*.ts`, `shared/map-strokes.ts` | helper A |
| Server: map jobs, judges' verdicts, storage, serving bundles, the worker's job endpoints | `server/map-forge.ts`, `forge/map-worker.ts` (poll loop only) | helper B |
| Forged map format, sandbox, loader, generic hooks in the renderer and match setup, the forge agent's prompt and tools, Sky Island as the exemplar | `shared/gen/map*.ts`, `client/src/mapforge/load.ts`, `forge/map-forge.ts`, `forge/MAP-PROMPT.md`, `forge/map-tools/`, `forge/map-exemplar/` | core (BenBot) |

## Strokes (`shared/map-strokes.ts`)

```ts
interface MapStrokes {
  version: 1;
  /** The drawing surface in pad pixels; zoom doesn't change it. */
  size: [w: number, h: number];               // 1600 x 1000
  layers: { drawing: Mark[]; markup: Mark[] }; // Mark: shared/strokes.ts (pen/eraser/fill/picture/clear)
  /** Text on the markup layer, in pad pixels; x,y is the text's left baseline. */
  texts: { x: number; y: number; text: string; size: number; color: string }[];
}
```

## Client and server

All under `/api`, signed in; a map that isn't the caller's is a 404.

- `GET /map-forge` → `{ canMake: true, maps: MapEntry[] }`, the caller's maps, newest first.
- `POST /map-forge` `{ name, drawing, markup, strokes }` → `{ id }`, spending a map generation (429 `{ error }` with none).
  `drawing`: data-URL PNG of the drawing layer alone on paper, at pad size. `markup`: data-URL PNG of the markup
  layer (strokes and text) over the drawing at 35% opacity, at pad size: what the judges and the agent look at.
  Name: the usual name filter; `MAP_NAME_MAX` 28.
- `POST /map-forge/:id/retry` (a failed one, once: `retryable` on its entry), `DELETE /map-forge/:id`.

```ts
interface MapEntry {
  id: string;                    // "fmap-" + 10 hex
  name: string;
  status: "queued" | "judging" | "forging" | "ready" | "failed" | "blocked";
  stage: string | null;          // progress shown while forging ("tracing the drawing", …)
  error: string | null;
  createdAt: number; updatedAt: number;
  drawingUrl: string;            // owner-only (served through /api, not public)
  bundleUrl: string | null;      // when ready: public <base>map-gen/<id>/<version>/bundle.json
  retryable: boolean;            // failed through no fault of the maker's, not yet sent back
}
```

## Server and worker

Header `x-forge-token`, same token as the character forge. The worker's map loop runs beside the character loop
and never blocks it.

- `GET /forge/map-jobs/next` → 204, or `{ id, mapId, name, playerName, attempts, moderated }`.
- `GET /forge/map-jobs/:id/drawing.png`, `/markup.png`, `/strokes.json`.
- `POST /forge/map-jobs/:id/progress { stage }`.
- `POST /forge/map-jobs/:id/moderation { harsh, lenient }` → `{ blocked, held, before, after }`: the judges ran on
  `markup.png` (drawing + notes), the name, and every markup text listed in their prompt.
- `POST /forge/map-jobs/:id/complete MapPayload`, `POST /forge/map-jobs/:id/fail { error }`.

```ts
interface MapPayload {
  name: string;
  /** Relative path -> base64. Must include bundle.json, stage.js, draw.js. */
  files: Record<string, string>;
  report: unknown;
}
```

Limits (generous, developer tool): 60 MB a payload, 400 files, one job at a time per map maker is not enforced.
The server stores files at `server-data/map-gen/<mapId>/<version>/` and serves them at
`<base>map-gen/<mapId>/<version>/` once the map is ready. Map job timeout: 60 minutes.

## The forged bundle

`bundle.json`: `{ format: 1, id, name, stage: "stage.js", draw: "draw.js", art: string[] }`.

- `stage.js`: a plain ES module, no imports, `export default function make(api) { return { stage, script } }`:
  the `Stage` (platforms with sloped tops, ledges, blast zone, camera, spawns, respawn) and its `StageScript`
  (`shared/stage-script.ts`). Same determinism lint as fighter hooks; `api` is the sim surface (`shared/gen/map-api.ts`).
- `draw.js`: a plain ES module, no imports, `export default function make(kit) { return { backdrop?, stage, front? } }`.
  Render only, so free to use Math, but no DOM, network, timers or globals beyond what `kit` hands it: the canvas
  context per call, the stage's art (loaded from `art`), and the drawing kit (marker strokes, washes, hatching,
  bending, spinning, dust, flames…) pulled out of Sky Island's renderer.
- `art/…`: whatever the agent made: traced strokes, images. An opaque image is a backdrop and is held to a cap on
  how colorful and dark it is against the paper (`SKY_MAX` in `forge/map-tools/sky.ts`, enforced by the check), so the
  fighters always read in front of it; `sky.ts` washes one down to the cap.
