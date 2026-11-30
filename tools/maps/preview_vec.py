# Draws vectorized pieces for a visual check. usage: preview_vec.py <vec.json> <out.png> <piece...>
import sys, json
from PIL import Image, ImageDraw
vec = json.load(open(sys.argv[1])); out = sys.argv[2]; names = sys.argv[3:]
COL = {"green": (80, 155, 95), "brown": (132, 90, 48), "tan": (160, 130, 100), "black": (38, 37, 33), "blue": (60, 120, 220), "red": (220, 70, 60)}
xs = [v for n in names for v in (vec[n]["rect"][0], vec[n]["rect"][2])]; ys = [v for n in names for v in (vec[n]["rect"][1], vec[n]["rect"][3])]
x0, y0 = min(xs) - 20, min(ys) - 20; W, H = int(max(xs) - x0 + 20), int(max(ys) - y0 + 20)
k = 2
im = Image.new("RGB", (W * k, H * k), (150, 170, 200)); d = ImageDraw.Draw(im)
for n in names:
    for f in vec[n]["fills"]:
        d.polygon([((x - x0) * k, (y - y0) * k) for x, y in f["p"]], fill=(243, 239, 230))
    for s in vec[n]["strokes"]:
        pts = [((x - x0) * k, (y - y0) * k) for x, y in s["p"]]; w = max(1, int(s["w"] * k))
        d.line(pts, fill=COL[s["c"]], width=w, joint="curve")
        for p in (pts[0], pts[-1]): d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=COL[s["c"]])
im.thumbnail((1400, 1400)); im.save(out)
