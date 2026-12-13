#!/usr/bin/env python3
"""cells.json for a folder of cells that lost it (cells fetched from a live bundle): each PNG's content box, and the
scale the bundle's sprite gives. Usage: cells_json.py <cellsDir> <px> <feetPx> <heightPx>"""
import json, os, sys
from PIL import Image
from normalize import content_box

cells_dir, px, feet, height = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
cells = {}
for f in sorted(os.listdir(cells_dir)):
    if f.endswith(".png") and f != "sheet.png":
        cells[f[:-4]] = {"box": list(content_box(Image.open(os.path.join(cells_dir, f)).convert("RGBA")))}
json.dump({"px": px, "feetPx": feet, "heightPx": height, "cells": cells}, open(os.path.join(cells_dir, "cells.json"), "w"), indent=1)
print(f"cells.json: {' '.join(cells)}")
