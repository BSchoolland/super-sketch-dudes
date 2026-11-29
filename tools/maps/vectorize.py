# Traces the strokes of each cut-out piece into centerline paths (color, width, points) and the areas they
# enclose into polygons tagged with the color of the strokes around them. Usage:
#   python3 -I vectorize.py <pieces dir> <out.json>
import sys, json, math
import numpy as np, cv2
from skimage.morphology import skeletonize
from PIL import Image

src, out = sys.argv[1], sys.argv[2]
meta = json.load(open(f"{src}/pieces.json"))
S = meta["scale"]
BG = np.array([243, 239, 230])
PALETTE = {  # Ben's markers
    "green": (80, 155, 95), "brown": (132, 90, 48), "tan": (160, 130, 100), "black": (38, 37, 33),
    "blue": (60, 120, 220), "red": (220, 70, 60),
}
names = list(PALETTE); pal = np.array([PALETTE[n] for n in names], dtype=float)

def rdp(pts, eps):
    if len(pts) < 3: return pts
    a, b = np.array(pts[0]), np.array(pts[-1]); ab = b - a; L = np.hypot(*ab)
    d = [abs(np.cross(ab, np.array(p) - a)) / L if L else np.hypot(*(np.array(p) - a)) for p in pts]
    i = int(np.argmax(d))
    if d[i] > eps: return rdp(pts[:i + 1], eps)[:-1] + rdp(pts[i:], eps)
    return [pts[0], pts[-1]]

def trace(skel):
    """Skeleton pixels to polylines: walk from endpoints and junctions, then any loops left."""
    ys, xs = np.nonzero(skel); on = set(zip(xs.tolist(), ys.tolist()))
    nb = lambda p: [(p[0] + dx, p[1] + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1) if (dx or dy) and (p[0] + dx, p[1] + dy) in on]
    deg = {p: len(nb(p)) for p in on}
    seen_e = set(); lines = []
    def walk(a, b):
        path = [a, b]; prev, cur = a, b
        while deg[cur] == 2:
            nxt = [q for q in nb(cur) if q != prev]
            if not nxt: break
            prev, cur = cur, nxt[0]
            if (prev, cur) in seen_e: break
            seen_e.add((prev, cur)); seen_e.add((cur, prev))
            path.append(cur)
            if cur == a: break
        return path
    for p in on:
        if deg[p] == 2: continue
        for q in nb(p):
            if (p, q) in seen_e: continue
            seen_e.add((p, q)); seen_e.add((q, p))
            lines.append(walk(p, q))
    for p in on:  # loops
        if deg[p] != 2: continue
        for q in nb(p):
            if (p, q) in seen_e: continue
            seen_e.add((p, q)); seen_e.add((q, p))
            lines.append(walk(p, q))
    return lines

result = {}
for name, rect in meta["pieces"].items():
    im = np.array(Image.open(f"{src}/{name}.webp").convert("RGBA")).astype(float)
    rgb, a = im[..., :3], im[..., 3]
    stroke = (a > 110) & (np.abs(rgb - BG).max(axis=2) > 40)
    h, w = stroke.shape
    sx = (rect[2] - rect[0]) / w; sy = (rect[3] - rect[1]) / h
    wx = lambda x: round(rect[0] + x * sx, 1); wy = lambda y: round(rect[1] + y * sy, 1)
    # classify stroke pixels by nearest marker color
    d = ((rgb[..., None, :] - pal[None, None]) ** 2).sum(-1); cls = d.argmin(-1)
    dist = cv2.distanceTransform(stroke.astype(np.uint8), cv2.DIST_L2, 5)
    dist = cv2.distanceTransform(stroke.astype(np.uint8), cv2.DIST_L2, 5)
    # one skeleton over every color; each path takes its colors from its centerline (anti-aliased edges read paler),
    # and splits where the color changes for good (a green outline running into a brown one)
    sk = skeletonize(cv2.morphologyEx(stroke.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)).astype(bool))
    strokes = []
    for line in trace(sk):
        if len(line) < 5: continue
        seq = [int(cls[y, x]) for x, y in line]
        # mode filter
        sm = []
        for i in range(len(seq)):
            win = seq[max(0, i - 6): i + 7]
            sm.append(max(set(win), key=win.count))
        runs = []
        for i, c in enumerate(sm):
            if runs and runs[-1][0] == c: runs[-1][2] = i
            else: runs.append([c, i, i])
        # short runs join the run before them
        merged = []
        for r in runs:
            if merged and (r[2] - r[1] < 8): merged[-1][2] = r[2]
            else: merged.append(r)
        for c, i0, i1 in merged:
            part = line[max(0, i0 - 1): i1 + 1]
            if len(part) < 4: continue
            wpx = float(np.median([dist[y, x] for x, y in part])) * 2
            pts = rdp([(float(x), float(y)) for x, y in part], 1.1)
            strokes.append({"c": names[c], "w": round(max(1.5, wpx) * sx, 2), "p": [[wx(x), wy(y)] for x, y in pts]})
    # where strokes meet, the trace reads a fat blob: no stroke is drawn much fatter than its color's usual width
    for cname in set(st["c"] for st in strokes):
        mid = float(np.median([st["w"] for st in strokes if st["c"] == cname]))
        for st in strokes:
            if st["c"] == cname: st["w"] = round(min(st["w"], mid * 1.6), 2)
    # enclosed areas: paper inside the piece, split by the strokes; each tagged by the strokes along its border
    inside = (a > 110) & ~stroke
    n, lab = cv2.connectedComponents(inside.astype(np.uint8))
    fills = []
    for k in range(1, n):
        comp = (lab == k).astype(np.uint8)
        area = int(comp.sum())
        if area < 400: continue
        ring = cv2.dilate(comp, np.ones((7, 7), np.uint8)).astype(bool) & stroke
        tags = np.bincount(cls[ring], minlength=len(names)) if ring.any() else np.zeros(len(names))
        cs, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        c = max(cs, key=cv2.contourArea)
        poly = cv2.approxPolyDP(c, 1.5, True)[:, 0, :]
        ys_ = np.nonzero(comp)[0]
        fills.append({"tags": {names[i]: int(t) for i, t in enumerate(tags) if t}, "cy": wy(float(ys_.mean())), "p": [[wx(x + 0.5), wy(y + 0.5)] for x, y in poly.tolist()]})
    result[name] = {"rect": rect, "strokes": strokes, "fills": fills}
    print(name, len(strokes), "strokes", len(fills), "fills", file=sys.stderr)
json.dump(result, open(out, "w"), separators=(",", ":"))
