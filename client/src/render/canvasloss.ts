/**
 * When Chrome loses the GPU context, every accelerated canvas loses its pixels: the main canvas comes back blank and
 * is redrawn the next frame, but an offscreen canvas drawn once (paper, sprite cells, HUD cards, hatch tiles) and every
 * pattern made from one stays blank for good. On the main canvas's `contextrestored` they are all dropped or rebuilt.
 *
 * A module-level cache registers its reset with `onCanvasReset`. A cache owned by an object that comes and goes (a
 * renderer's HUD, a draw pad) compares `canvasEpoch()` with the epoch it was built at instead, so nothing holds it.
 */
const resets: (() => void)[] = [];
let epoch = 0;

export function onCanvasReset(reset: () => void): void {
  resets.push(reset);
}

/** Goes up every time the canvases were reset: a bitmap built at an older epoch is blank. */
export const canvasEpoch = (): number => epoch;

/** Every reset runs even if one throws; the failures are thrown together afterwards. */
export function resetCanvases(): void {
  epoch++;
  const failed: unknown[] = [];
  for (const reset of resets) {
    try { reset(); } catch (error) { failed.push(error); }
  }
  if (failed.length === 1) throw failed[0];
  if (failed.length) throw new AggregateError(failed, `${failed.length} canvas caches failed to rebuild after a lost context`);
}

/** Resets the canvases whenever `canvas` gets its context back. */
export function watchCanvasLoss(canvas: EventTarget): () => void {
  canvas.addEventListener("contextrestored", resetCanvases);
  return () => canvas.removeEventListener("contextrestored", resetCanvases);
}
