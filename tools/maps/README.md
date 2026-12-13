# Map art tools

How Ben's drawn maps (Sky Island, Overpass) became stage art. Inputs are in `source/` (his drawings and the two
generated backdrop images); run the scripts with `python3 -E` from this folder (PIL, numpy, opencv, scikit-image).

- `cut.py <a.png> <b.png> <outdir>`: Sky Island's drawing cut into pieces (island, tree, fans, root tips, plane),
  transparent, with enclosed areas filled with paper. `pieces.json` gives each piece's world rect (1.1 units a pixel).
- `cut_overpass.py <overpass.png> <outdir>`: Overpass's pieces (car/truck/cab and color variants, pillars, ground).
- `vectorize.py <pieces dir> <out.json>`: traces each piece's strokes into centerline paths (pen color, width,
  points) and the areas they enclose (tagged by the strokes around them). Sky Island's `vector.json` is this, run on
  `cut.py`'s output.
- `preview_vec.py <vec.json> <out.png> <piece...>`: draws traced pieces for a check.

The backdrops: `source/skyisland-sky-gen.png` and `skyisland-far-gen.png` came from the codex image tool
(generator/codex-sheet.ts) with Ben's drawing attached; the far layer had its paper keyed out and its middle island
removed before it became `far.webp`.
