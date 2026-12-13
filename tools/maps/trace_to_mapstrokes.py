# A drawing that only exists as a picture (one sent before the map pad saved strokes), as map-pad strokes: its ink
# traced into pen strokes (color and width from the pixels), fitted onto the 1600x1000 pad, with the maker's notes as
# markup text. For testing the map generator on drawings like Overpass.
# Usage: python3 -E trace_to_mapstrokes.py <drawing.png> <out.json> [--note "text" ...]
import sys, json
import numpy as np, cv2
from skimage.morphology import skeletonize

args = sys.argv[1:]
src, out = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] != "--note")][:2]
notes = [args[i + 1] for i, a in enumerate(args) if a == "--note"]
img = cv2.imread(src)
bg = np.median(img.reshape(-1, 3), axis=0)
ink = np.abs(img.astype(int) - bg).max(axis=2) > 40
# the canvas border some drawings come with is not part of the drawing
ink[:6, :] = ink[-6:, :] = ink[:, :6] = ink[:, -6:] = False
W, H = 1600, 1000
k = min((W - 40) / img.shape[1], (H - 40) / img.shape[0])
ox, oy = (W - img.shape[1] * k) / 2, (H - img.shape[0] * k) / 2

def rdp(pts, eps):
    if len(pts) < 3: return pts
    a, b = np.array(pts[0]), np.array(pts[-1]); ab = b - a; L = np.hypot(*ab)
    d = [abs(np.cross(ab, np.array(p) - a)) / L if L else np.hypot(*(np.array(p) - a)) for p in pts]
    i = int(np.argmax(d))
    if d[i] > eps: return rdp(pts[:i + 1], eps)[:-1] + rdp(pts[i:], eps)
    return [pts[0], pts[-1]]

def trace(skel):
    ys, xs = np.nonzero(skel); on = set(zip(xs.tolist(), ys.tolist()))
    nb = lambda p: [(p[0] + dx, p[1] + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1) if (dx or dy) and (p[0] + dx, p[1] + dy) in on]
    deg = {p: len(nb(p)) for p in on}; seen = set(); lines = []
    def walk(a, b):
        path = [a, b]; prev, cur = a, b
        while deg[cur] == 2:
            nxt = [q for q in nb(cur) if q != prev]
            if not nxt: break
            prev, cur = cur, nxt[0]
            if (prev, cur) in seen: break
            seen.add((prev, cur)); seen.add((cur, prev)); path.append(cur)
        return path
    for want in (lambda p: deg[p] != 2, lambda p: deg[p] == 2):
        for p in on:
            if not want(p): continue
            for q in nb(p):
                if (p, q) in seen: continue
                seen.add((p, q)); seen.add((q, p)); lines.append(walk(p, q))
    return lines

dist = cv2.distanceTransform(ink.astype(np.uint8), cv2.DIST_L2, 5)
sk = skeletonize(cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)).astype(bool))
marks = []
for line in trace(sk):
    if len(line) < 5: continue
    x, y = line[len(line) // 2]; b, g, r = img[y, x]
    w = max(2.0, float(np.median([dist[yy, xx] for xx, yy in line])) * 2 * k)
    pts = rdp([(float(a), float(b_)) for a, b_ in line], 1.2)
    flat = []
    for a, b_ in pts: flat += [round(a * k + ox, 1), round(b_ * k + oy, 1)]
    marks.append({"kind": "pen", "color": "#%02x%02x%02x" % (r, g, b), "width": round(w, 1), "points": flat})
texts = [{"x": 40, "y": 60 + i * 44, "text": t, "size": 30, "color": "#e4483f"} for i, t in enumerate(notes)]
json.dump({"version": 1, "size": [W, H], "layers": {"drawing": marks, "markup": []}, "texts": texts}, open(out, "w"))
print(f"{len(marks)} strokes, {len(texts)} notes -> {out}")
