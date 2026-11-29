# Makes an image's flat paper background see-through and writes it as WebP (smaller to download than PNG).
# Usage: python3 -E forge/map-tools/key.py <in.png> <out.webp> [--erase x1,y1,x2,y2 ...] [--max 1600] [--opaque]
#   --erase: boxes (in the input's pixels) to clear, e.g. something it drew that you don't want.
#   --max:   longest side after resizing. --opaque: keep the background (a whole-screen sky).
import sys
from PIL import Image
args = sys.argv[1:]
src, out = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] not in ("--max",)) and "," not in a][:2]
img = Image.open(src).convert("RGBA")
boxes = []
if "--erase" in args:
    for a in args[args.index("--erase") + 1:]:
        if a.startswith("--"): break
        boxes.append([int(v) for v in a.split(",")])
px = img.load()
bg = px[4, 4][:3]
keep = "--opaque" in args
for y in range(img.height):
    for x in range(img.width):
        r, g, b, a = px[x, y]
        if any(b0 <= x < b2 and b1 <= y < b3 for b0, b1, b2, b3 in boxes): px[x, y] = (r, g, b, 0); continue
        if keep: continue
        d = max(abs(r - bg[0]), abs(g - bg[1]), abs(b - bg[2]))
        px[x, y] = (r, g, b, 0 if d < 14 else min(255, (d - 14) * 8))
m = int(args[args.index("--max") + 1]) if "--max" in args else 1600
if max(img.size) > m:
    k = m / max(img.size); img = img.resize((round(img.width * k), round(img.height * k)), Image.LANCZOS)
img.save(out, "WEBP", quality=85)
print(f"wrote {out} {img.width}x{img.height}")
