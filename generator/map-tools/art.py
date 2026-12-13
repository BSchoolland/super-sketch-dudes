# The map maker's strokes as art the draw kit can use (client/src/mapgen/kit.ts): every pen stroke of the Drawing
# layer as a path (color, width, points in world units), the areas the strokes close off as polygons tagged with the
# colors around them, and renders of both layers to look at. Everything is in world units: world = (pad - origin) * scale.
#
# Usage: python3 -E generator/map-tools/art.py <strokes.json> <outdir> [--scale 1.1] [--origin X,Y]
#          [--cut name=x1,y1,x2,y2 ...] [--traced]
#   --origin: the pad pixel that becomes world 0,0 (default: the middle of the pad). Put it where the main floor's
#             top is, so y 0 is ground level, like the shipped stages.
#   --cut:    split the art into named pieces by boxes in pad pixels (a stroke goes to the box holding most of its
#             points, an area to the box holding its middle); whatever no box takes is in "rest". Cut anything that
#             moves on its own (a tree that falls, a propeller, a car) into its own piece.
#   --traced: trace the Drawing layer's pixels instead of using its strokes. Use it when the maker erased or filled
#             a lot: erasers and fills change the picture in ways the pen strokes alone don't show.
# Writes <outdir>/strokes.json ({ piece: { rect, strokes: [{ c, w, p }], fills: [{ tags, p }] } }), drawing.png (the
# Drawing layer alone), markup.png (the notes over a faded drawing, with the cut boxes outlined) and notes.txt
# (every text the maker wrote, with where it is).
import sys, json, math
import numpy as np, cv2
from skimage.morphology import skeletonize

args = sys.argv[1:]
def opt(k, default=None):
    return args[args.index(k) + 1] if k in args else default
src, out = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or not args[i - 1].startswith("--") or args[i - 1] == "--traced")][:2]
data = json.load(open(src))
W, H = data["size"]
scale = float(opt("--scale", "1.1"))
ox, oy = [float(v) for v in opt("--origin", f"{W / 2},{H / 2}").split(",")]
cuts = []
for a in args[args.index("--cut") + 1:] if "--cut" in args else []:
    if a.startswith("--"): break
    name, box = a.split("=")
    cuts.append((name, [float(v) for v in box.split(",")]))
PAPER = (244, 239, 228)
wx = lambda x: round((x - ox) * scale, 1)
wy = lambda y: round((y - oy) * scale, 1)
hexrgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))

def render(marks, size, base=None):
    """The marks painted the way the pad paints them (round pens, erasers in paper, fills from their seed)."""
    img = np.full((size[1], size[0], 3), PAPER, np.uint8) if base is None else base.copy()
    for m in marks:
        if m["kind"] == "clear":
            img[:] = PAPER
        elif m["kind"] in ("pen", "eraser"):
            col = hexrgb(m["color"]) if m["kind"] == "pen" else PAPER
            p = m["points"]; pts = np.array([[p[i], p[i + 1]] for i in range(0, len(p), 2)], np.float64)
            w = max(1, int(round(m["width"])))
            bgr = (col[2], col[1], col[0])
            if len(pts) == 1: cv2.circle(img, tuple(np.round(pts[0]).astype(int)), w // 2, bgr, -1, cv2.LINE_AA)
            for a, b in zip(pts, pts[1:]):
                cv2.line(img, tuple(np.round(a).astype(int)), tuple(np.round(b).astype(int)), bgr, w, cv2.LINE_AA)
            for q in pts: cv2.circle(img, tuple(np.round(q).astype(int)), w // 2, bgr, -1, cv2.LINE_AA)
        elif m["kind"] == "fill":
            col = hexrgb(m["color"]); mask = np.zeros((size[1] + 2, size[0] + 2), np.uint8)
            cv2.floodFill(img, mask, (m["x"], m["y"]), (col[2], col[1], col[0]), (24, 24, 24), (24, 24, 24))
    return img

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

drawing = render(data["layers"]["drawing"], (W, H))
ink = np.abs(drawing.astype(int) - np.array(PAPER[::-1])).max(axis=2) > 40

# the strokes: the maker's own pen strokes, or traced from the pixels
strokes = []
if "--traced" not in args:
    for m in data["layers"]["drawing"]:
        if m["kind"] != "pen": continue
        p = m["points"]; pts = [(p[i], p[i + 1]) for i in range(0, len(p), 2)]
        pts = rdp(pts, 0.8) if len(pts) > 2 else pts
        if len(pts) == 1: pts = [pts[0], (pts[0][0] + 0.1, pts[0][1])]
        strokes.append({"c": m["color"], "w": round(m["width"] * scale, 2), "p": [[wx(x), wy(y)] for x, y in pts], "_px": pts})
else:
    dist = cv2.distanceTransform(ink.astype(np.uint8), cv2.DIST_L2, 5)
    sk = skeletonize(cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)).astype(bool))
    for line in trace(sk):
        if len(line) < 4: continue
        x, y = line[len(line) // 2]; b, g, r = drawing[y, x]
        wpx = float(np.median([dist[yy, xx] for xx, yy in line])) * 2
        pts = rdp([(float(a), float(b_)) for a, b_ in line], 1.1)
        strokes.append({"c": "#%02x%02x%02x" % (r, g, b), "w": round(max(1.5, wpx) * scale, 2), "p": [[wx(a), wy(b_)] for a, b_ in pts], "_px": pts})

# the areas: paper the strokes close off from the edge of the pad, tagged by the colors along their edge
inside = ~ink
n, lab = cv2.connectedComponents(inside.astype(np.uint8))
border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])).tolist())
fills = []
for k in range(1, n):
    if k in border: continue
    comp = (lab == k).astype(np.uint8)
    if comp.sum() < 300: continue
    ring = cv2.dilate(comp, np.ones((9, 9), np.uint8)).astype(bool) & ink
    tags = {}
    for (b, g, r) in drawing[ring][:: max(1, int(ring.sum() // 400))]:
        key = "#%02x%02x%02x" % (r // 16 * 16, g // 16 * 16, b // 16 * 16)
        tags[key] = tags.get(key, 0) + 1
    # name each tag by the nearest color actually used by a stroke, so a fill's color matches its lines
    used = sorted({s["c"] for s in strokes})
    def nearest(h):
        c = hexrgb(h)
        return min(used, key=lambda u: sum((a - b) ** 2 for a, b in zip(hexrgb(u), c))) if used else h
    named = {}
    for h, v in tags.items(): named[nearest(h)] = named.get(nearest(h), 0) + v
    cs, _ = cv2.findContours(cv2.dilate(comp, np.ones((5, 5), np.uint8)), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea)
    poly = cv2.approxPolyDP(c, 1.5, True)[:, 0, :]
    ys_, xs_ = np.nonzero(comp)
    fills.append({"tags": named, "p": [[wx(x), wy(y)] for x, y in poly.tolist()], "_mid": (float(xs_.mean()), float(ys_.mean()))})

# pieces
def box_of(name):
    return next(b for n_, b in cuts if n_ == name)
def inbox(b, x, y): return b[0] <= x <= b[2] and b[1] <= y <= b[3]
pieces = {name: {"rect": [wx(b[0]), wy(b[1]), wx(b[2]), wy(b[3])], "strokes": [], "fills": []} for name, b in cuts}
pieces["rest"] = {"rect": [wx(0), wy(0), wx(W), wy(H)], "strokes": [], "fills": []}
for s in strokes:
    best = max(cuts, key=lambda c: sum(inbox(c[1], x, y) for x, y in s["_px"]), default=None)
    name = best[0] if best and sum(inbox(best[1], x, y) for x, y in s["_px"]) > len(s["_px"]) / 2 else "rest"
    pieces[name]["strokes"].append({k: v for k, v in s.items() if k != "_px"})
for f in fills:
    name = next((n_ for n_, b in cuts if inbox(b, *f["_mid"])), "rest")
    pieces[name]["fills"].append({k: v for k, v in f.items() if k != "_mid"})

import os
os.makedirs(out, exist_ok=True)
json.dump(pieces, open(f"{out}/strokes.json", "w"), separators=(",", ":"))
cv2.imwrite(f"{out}/drawing.png", drawing)
faded = (drawing.astype(float) * 0.35 + np.array(PAPER[::-1]) * 0.65).astype(np.uint8)
markup = render(data["layers"]["markup"], (W, H), faded)
for t in data["texts"]:
    col = hexrgb(t["color"])
    cv2.putText(markup, t["text"], (int(t["x"]), int(t["y"])), cv2.FONT_HERSHEY_SIMPLEX, t["size"] / 30, (col[2], col[1], col[0]), 2, cv2.LINE_AA)
for name, b in cuts:
    cv2.rectangle(markup, (int(b[0]), int(b[1])), (int(b[2]), int(b[3])), (200, 120, 40), 2)
    cv2.putText(markup, name, (int(b[0]) + 4, int(b[1]) + 22), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (200, 120, 40), 2, cv2.LINE_AA)
cv2.imwrite(f"{out}/markup.png", markup)
with open(f"{out}/notes.txt", "w") as f:
    for t in data["texts"]:
        f.write(f'"{t["text"]}" at pad ({t["x"]:.0f}, {t["y"]:.0f}) = world ({wx(t["x"])}, {wy(t["y"])})\n')
print(json.dumps({name: {"strokes": len(p["strokes"]), "fills": len(p["fills"])} for name, p in pieces.items()}))
print(f"world = (pad - ({ox:.0f}, {oy:.0f})) * {scale}; the pad is {W}x{H}, so the art spans x {wx(0)}..{wx(W)}, y {wy(0)}..{wy(H)}")
