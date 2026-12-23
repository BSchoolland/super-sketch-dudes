import { inkLine, PENCIL } from "../render/paper";
import { INK, label, textWidth } from "./ui";

/** "by NAME", its baseline at `y`; underlined where pressing it opens that player's page (`link`), heavier with the focus. */
export function drawBy(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, size: number, maxW: number, link: { focused: boolean } | null, color = INK): void {
  const text = `by ${name}`;
  label(ctx, text, x, y, size, link?.focused ? INK : color, "left", 800, maxW);
  if (link) inkLine(ctx, x, y + size * 0.3, x + Math.min(maxW, textWidth(ctx, text, 800, size)), y + size * 0.26, link.focused ? INK : PENCIL, link.focused ? 4 : 2.4);
}
