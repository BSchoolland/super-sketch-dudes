#!/usr/bin/env python3
"""Two-panel taunt image (left: idle size reference, right: taunt) -> <cellsDir>/<cell>.png at the fighter's existing scale.
Usage: taunt_cell.py <two-panel.png> <cellsDir> [cell]   (cell defaults to taunt; adds it to cellsDir/cells.json)"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage
sys.path.insert(0, os.path.dirname(__file__))
from normalize import key_paper, grid_lines, drop_specks, content_box, centroid_x

src, cells_dir = sys.argv[1:3]
cell = sys.argv[3] if len(sys.argv) > 3 else "taunt"
rgba = np.asarray(key_paper(Image.open(src).convert("RGB"))).copy()
al = rgba[..., 3]
mask = al > 40
thin = mask & ~ndimage.binary_opening(mask, structure=np.ones((5, 5)))
W = mask.shape[1]
# the panel divider is thin ink on mostly-empty columns; the model draws it faint, so a low bar finds it
cols = grid_lines(thin.T, frac=0.1)
mids = [(a + b) / 2 for a, b in cols if abs((a + b) / 2 - W / 2) < W / 6]
split = round(min(mids, key=lambda c: abs(c - W / 2))) if mids else W // 2
band = np.zeros_like(mask)
for a, b in cols: band[:, max(0, a - 4):b + 5] = True
mask &= ~(thin & band)
labels, _ = ndimage.label(mask, structure=np.ones((3, 3)))
for i, (ys, xs) in enumerate(ndimage.find_objects(labels), start=1):
    if xs.stop - xs.start < 16 and ys.stop - ys.start > mask.shape[0] / 3: mask[labels == i] = False  # the divider, however faint or slanted
drop_specks(mask)
soft = ndimage.binary_dilation(mask, iterations=3) & (al > 0)

def panel(x0, x1):
    a = rgba[:, x0:x1].copy()
    a[..., 3] = np.where(soft[:, x0:x1], a[..., 3], 0)
    hard = mask[:, x0:x1]
    a[..., 3] = np.where(ndimage.binary_fill_holes(hard) & ~hard, 255, a[..., 3])
    keep = a[..., 3] > 40
    drop_specks(keep, area=200)  # divider stubs left at the panel edge
    a[..., 3] = np.where(ndimage.binary_dilation(keep, iterations=3), a[..., 3], 0)
    im = Image.fromarray(a, "RGBA")
    return im.crop(content_box(im))

left, right = panel(0, split), panel(split, W)
meta_path = os.path.join(cells_dir, "cells.json")
meta = json.load(open(meta_path))
idle = meta["cells"]["idle"]["box"]
px, feet = meta["px"], meta["feetPx"]
scale = (idle[3] - idle[1]) / left.height
scale = min(scale, (px - 16) / right.width, (feet - 8) / right.height)  # whole pose above the feet line
sw, sh = round(right.width * scale), round(right.height * scale)
scaled = right.resize((sw, sh), Image.LANCZOS)
ox = min(max(round(px / 2 - centroid_x(right) * scale), 0), px - sw)
oy = max(0, feet - sh)
canvas = Image.new("RGBA", (px, px), (0, 0, 0, 0))
canvas.alpha_composite(scaled, (ox, oy))
canvas.save(os.path.join(cells_dir, f"{cell}.png"))
meta["cells"][cell] = {"box": list(content_box(canvas))}
json.dump(meta, open(meta_path, "w"), indent=1)
print(f"{cell} at scale {scale:.3f}, split {split}, box {meta['cells'][cell]['box']}")
