/** A line being drawn, shown straight onto the screen (ctx in surface pixels) until the pen lifts and its surface takes it. */
export function paintLive(g: CanvasRenderingContext2D, p: readonly number[], width: number, color: string): void {
  g.save();
  g.strokeStyle = g.fillStyle = color;
  g.lineWidth = width; g.lineCap = "round"; g.lineJoin = "round";
  g.beginPath();
  if (p.length === 2) { g.arc(p[0], p[1], width / 2, 0, Math.PI * 2); g.fill(); }
  else {
    g.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length - 2; i += 2) g.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
    g.lineTo(p[p.length - 2], p[p.length - 1]);
    g.stroke();
  }
  g.restore();
}
