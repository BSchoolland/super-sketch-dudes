# Cuts Ben's Overpass drawing into pieces. Usage: python3 -I cut_overpass.py <over.png> <outdir>
import sys, json, colorsys
from PIL import Image, ImageDraw, ImageFilter
src = Image.open(sys.argv[1]).convert("RGBA"); out = sys.argv[2]
BG = (243, 239, 230)
def alpha(p):
    d = max(abs(p[0] - BG[0]), abs(p[1] - BG[1]), abs(p[2] - BG[2]))
    return 0 if d < 18 else min(255, (d - 18) * 6)
grey = lambda p: abs(p[0] - p[1]) < 14 and abs(p[1] - p[2]) < 14 and 100 < p[0] < 200
dark = lambda p: p[0] + p[1] + p[2] < 260
def cut(box, keep=lambda x, y, p: True):
    x0, y0, x1, y1 = box
    im = Image.new("RGBA", (x1 - x0, y1 - y0)); s = src.load(); d = im.load()
    for y in range(y0, y1):
        for x in range(x0, x1):
            p = s[x, y]
            if not keep(x, y, p): continue
            a = alpha(p)
            if a: d[x - x0, y - y0] = (p[0], p[1], p[2], a)
    return im
def paper(img, close=9, open_right=False):
    m = img.getchannel("A").point(lambda v: 255 if v > 40 else 0).filter(ImageFilter.MaxFilter(close))
    w, h = m.size
    for seed in [(x, 0) for x in range(w)] + [(0, y) for y in range(h)] + ([] if open_right else [(w - 1, y) for y in range(h)]) + [(x, h - 1) for x in range(w)]:
        if m.getpixel(seed) == 0: ImageDraw.floodfill(m, seed, 128)
    inside = m.point(lambda v: 255 if v == 0 else 0).filter(ImageFilter.MaxFilter(close))
    base = Image.new("RGBA", img.size, (0, 0, 0, 0)); base.paste(Image.new("RGBA", img.size, BG + (255,)), (0, 0), inside); base.alpha_composite(img)
    return base
def recolor(img, hue_from, hue_to, width=0.09):
    """Moves strokes of one hue to another (keeps the blue windows and black wheels)."""
    im = img.copy(); d = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = d[x, y]
            if not a: continue
            h, l, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
            if s < 0.25 or l > 0.85 or min(abs(h - hue_from), 1 - abs(h - hue_from)) > width: continue
            r2, g2, b2 = colorsys.hls_to_rgb(hue_to[0], hue_to[1] if hue_to[1] is not None else l, s)
            d[x, y] = (round(r2 * 255), round(g2 * 255), round(b2 * 255), a)
    return im
pieces = {}
S = 1.1
def save(name, img, box, origin):
    img.save(f"{out}/{name}.webp", "WEBP", lossless=True)
    ox, oy = origin
    pieces[name] = [round((box[0] - ox) * S, 1), round((box[1] - oy) * S, 1), round((box[2] - ox) * S, 1), round((box[3] - oy) * S, 1)]
# the car: origin bottom-centre of its wheels; the road line under the wheels is left out
CAR = (52, 704, 324, 873)
car = paper(cut(CAR, keep=lambda x, y, p: y < 860 or 85 <= x <= 130 or 198 <= x <= 252))
GREEN = colorsys.rgb_to_hls(80 / 255, 155 / 255, 95 / 255)[0]
for name, hue in [("car0", None), ("car1", (0.0, 0.45)), ("car2", (0.6, 0.5)), ("car3", (0.13, 0.5)), ("car4", (0.78, 0.5))]:
    save(name, car if hue is None else recolor(car, GREEN, hue), CAR, (187, 873))
# the truck (cab on the left), minus the grey pillars behind it; trailer recoloured; and the cab alone
TRUCK = (1090, 1062, 1464, 1256)
truck = paper(cut(TRUCK, keep=lambda x, y, p: not grey(p)), open_right=True)
ORANGE = colorsys.rgb_to_hls(230 / 255, 150 / 255, 60 / 255)[0]
for name, hue in [("truck0", None), ("truck1", (0.48, 0.45)), ("truck2", (0.92, 0.6))]:
    save(name, truck if hue is None else recolor(truck, ORANGE, hue, 0.05), TRUCK, (1277, 1256))
CAB = (1090, 1062, 1218, 1256)
cab = paper(cut(CAB, keep=lambda x, y, p: not grey(p) and not (x > 1203 and y > 1200)))
RED = colorsys.rgb_to_hls(220 / 255, 70 / 255, 60 / 255)[0]
for name, hue in [("cab0", None), ("cab1", (0.6, 0.45))]:
    save(name, cab if hue is None else recolor(cab, RED, hue, 0.04), CAB, (1154, 1256))
s = src.load()
def band(x, y0, y1):
    y = y0
    while y < y1 and not dark(s[x, y]): y += 1
    y2 = y
    while y2 < y1 + 20 and dark(s[x, y2]): y2 += 1
    return (y - 7, y2 + 7)
upper = {x: band(x, 850, 960) for x in range(src.width)}
# pillars (grey strokes between the roads) and the ground scribble (dark strokes under the lower road, road line removed)
PILLARS = (195, 890, 1390, 1280)
roadband = {x: band(x, 1195, 1300) for x in range(src.width)}
save("pillars", cut(PILLARS, keep=lambda x, y, p: grey(p) and upper[x][1] < y < roadband[x][0] and not (1090 <= x and y > 1060)), PILLARS, (733, 1210))
GROUND = (6, 1236, 1462, 1468)
save("ground", cut(GROUND, keep=lambda x, y, p: dark(p) and not (roadband[x][0] <= y <= roadband[x][1]) and not (1090 <= x and y < 1292)), GROUND, (733, 1210))
json.dump({"scale": S, "pieces": pieces}, open(f"{out}/pieces.json", "w"), indent=1)
print(json.dumps(pieces))
