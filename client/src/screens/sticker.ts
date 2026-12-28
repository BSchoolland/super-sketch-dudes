import { inkPath } from "../render/paper";
import { title, INK } from "./ui";

const MINT = "#8fd19e";
const BUTTER = "#f3d77a";

/** A mint NEW! tag slapped on at an angle, centred on (x, y). */
export function drawNewSticker(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1): void {
  drawSticker(ctx, "NEW!", MINT, x, y, 0.18, scale);
}

/** A butter BETA tag, tilted the other way so it never reads as NEW!. */
export function drawBetaSticker(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1): void {
  drawSticker(ctx, "BETA", BUTTER, x, y, -0.14, scale);
}

function drawSticker(ctx: CanvasRenderingContext2D, text: string, color: string, x: number, y: number, angle: number, scale: number): void {
  const w = 96 * scale, h = 46 * scale;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  inkPath(ctx, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], true, 21);
  ctx.fillStyle = color; ctx.fill();
  ctx.lineWidth = 2.4; ctx.strokeStyle = INK; ctx.stroke();
  title(ctx, text, 0, 11 * scale, 30 * scale, INK);
  ctx.restore();
}
