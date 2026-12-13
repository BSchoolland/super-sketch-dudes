# Makes an image's paper background see-through and writes it as WebP (smaller to download than PNG). Only the paper
# around the drawing goes: paper the outlines enclose (a basket's panel, a window, a cloud) stays, as it would on the
# page. A line's soft edge against the background fades out with it, so there's no paper halo.
# Usage: python3 -E generator/map-tools/key.py <in.png> <out.webp> [--erase x1,y1,x2,y2 ...] [--max 1600] [--all] [--opaque]
#   --erase:  boxes (in the input's pixels) to clear, e.g. something it drew that you don't want.
#   --max:    longest side after resizing.
#   --all:    clear every paper-colored pixel, enclosed or not (see-through gaps in a far layer).
#   --opaque: keep the background (a whole-screen sky).
import sys
import cv2
import numpy as np
from PIL import Image

args = sys.argv[1:]
src, out = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] not in ("--max",)) and "," not in a][:2]
rgba = np.array(Image.open(src).convert("RGBA"))
boxes = []
if "--erase" in args:
    for a in args[args.index("--erase") + 1:]:
        if a.startswith("--"): break
        boxes.append([int(v) for v in a.split(",")])

# how far each pixel is from the paper, sampled in a corner
bg = rgba[4, 4, :3].astype(int)
d = np.abs(rgba[:, :, :3].astype(int) - bg).max(axis=2)
NEAR, FRINGE = 14, 2
if "--opaque" not in args:
    paper = (d < NEAR).astype(np.uint8)
    if "--all" in args:
        outside = paper.astype(bool)
    else:
        # the paper that reaches the image's edge is the background
        _, labels = cv2.connectedComponents(paper, connectivity=4)
        edge = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
        outside = np.isin(labels, edge[edge > 0])
    # a line's antialiased edge beside the background: alpha by how far it is from paper
    near_out = cv2.dilate(outside.astype(np.uint8), np.ones((2 * FRINGE + 1, 2 * FRINGE + 1), np.uint8)).astype(bool)
    alpha = np.full(d.shape, 255, np.int32)
    fringe = near_out & ~outside
    alpha[fringe] = np.minimum(255, (d[fringe] - NEAR) * 8).clip(0)
    alpha[outside] = 0
    rgba[:, :, 3] = alpha
for x1, y1, x2, y2 in boxes: rgba[y1:y2, x1:x2, 3] = 0

img = Image.fromarray(rgba)
m = int(args[args.index("--max") + 1]) if "--max" in args else 1600
if max(img.size) > m:
    k = m / max(img.size); img = img.resize((round(img.width * k), round(img.height * k)), Image.LANCZOS)
img.save(out, "WEBP", quality=85)
print(f"wrote {out} {img.width}x{img.height}")
