# Cuts Ben's sky-island drawing into transparent pieces. Usage: python3 -I cut.py <a.png> <b.png> <outdir>
import sys, json
from PIL import Image
a = Image.open(sys.argv[1]).convert("RGBA"); b = Image.open(sys.argv[2]).convert("RGBA"); out = sys.argv[3]
BG = (243, 239, 230)
def alpha(px):
    r, g, bl, _ = px
    d = max(abs(r - BG[0]), abs(g - BG[1]), abs(bl - BG[2]))
    return 0 if d < 18 else min(255, (d - 18) * 6)
def cut(img, box, keep=lambda x, y, p: True, drop=lambda x, y, p: False):
    x0, y0, x1, y1 = box
    im = Image.new("RGBA", (x1 - x0, y1 - y0))
    src = img.load(); dst = im.load()
    for y in range(y0, y1):
        for x in range(x0, x1):
            p = src[x, y]
            if not keep(x, y, p) or drop(x, y, p): continue
            al = alpha(p)
            if al: dst[x - x0, y - y0] = (p[0], p[1], p[2], al)
    return im
brown = lambda p: p[0] - p[2] > 45 and p[0] > 90
dark = lambda p: p[0] + p[1] + p[2] < 260
FANS = [(232, 1325, 565, 1425), (1052, 1322, 1372, 1425)]
TIPS = [(655, 1185, 702, 1252), (885, 1185, 930, 1250)]
inside = lambda x, y, bs: any(b0 <= x < b2 and b1 <= y < b3 for b0, b1, b2, b3 in bs)
S, CX, CY = 1.1, 737, 975
rect = lambda bx: [round((bx[0] - CX) * S, 1), round((bx[1] - CY) * S, 1), round((bx[2] - CX) * S, 1), round((bx[3] - CY) * S, 1)]
pieces = {}
from PIL import ImageDraw, ImageFilter
def paper(img, close=9, wall_bottom=False, walls=()):
    """Fills what the strokes enclose with paper, so a piece hides what's behind it. `walls`: extra closing segments."""
    m = img.getchannel("A").point(lambda v: 255 if v > 40 else 0).filter(ImageFilter.MaxFilter(close))
    for wl in walls: ImageDraw.Draw(m).line(wl, fill=255, width=5)
    if wall_bottom: ImageDraw.Draw(m).line([(0, m.height - 1), (m.width, m.height - 1)], fill=255, width=3)
    w, h = m.size
    border = [(x, 0) for x in range(w)] + [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)] + ([] if wall_bottom else [(x, h - 1) for x in range(w)])
    for seed in border:
        if m.getpixel(seed) == 0: ImageDraw.floodfill(m, seed, 128)
    inside = m.point(lambda v: 255 if v == 0 else 0).filter(ImageFilter.MaxFilter(close))
    base = Image.new("RGBA", img.size, (0, 0, 0, 0))
    base.paste(Image.new("RGBA", img.size, BG + (255,)), (0, 0), inside)
    base.alpha_composite(img)
    return base
def save(name, img, box):
    img.save(f"{out}/{name}.webp", "WEBP", lossless=True); pieces[name] = rect(box)
ISLAND = (195, 880, 1290, 1470)
save("island", paper(cut(a, ISLAND, drop=lambda x, y, p: (inside(x, y, FANS) and not brown(p)) or inside(x, y, TIPS)), wall_bottom=True, walls=[((650 - 195, 884 - 880), (742 - 195, 884 - 880))]), ISLAND)
# the tree stops where the stump starts (the island keeps the stump): it hinges there when it falls
TREE = (430, 405, 995, 884)
save("tree", paper(cut(a, TREE, drop=lambda x, y, p: y > 930 and p[1] > p[0] + 30), close=13, wall_bottom=True, walls=[((675 - 430, 708 - 405), (724 - 430, 708 - 405))]), TREE)
for i, f in enumerate(FANS): save(f"fan{i}", cut(a, f, keep=lambda x, y, p: dark(p)), f)
for i, t in enumerate(TIPS): save(f"tip{i}", cut(a, t), t)
PLANE = (35, 160, 392, 340)
save("plane", paper(cut(b, PLANE)), PLANE)
json.dump({"scale": S, "pieces": pieces}, open(f"{out}/pieces.json", "w"), indent=1)
print(json.dumps(pieces, indent=1))
