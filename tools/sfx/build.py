"""Render every sound effect into one mp3 and the map the game cuts it up with.

    python3 tools/sfx/build.py

Writes client/src/audio/bank.mp3 and client/src/audio/bank-map.ts. Needs numpy, scipy, numba and ffmpeg.
Decoders disagree on how much padding an mp3 starts with, so the file opens with a click and every
position in the map counts from it.
"""
import subprocess
import zlib
from pathlib import Path

import numpy as np

import dsp
from cues import CUES

OUT = Path(__file__).resolve().parents[2] / "client/src/audio"
LEAD, GAP = dsp.secs(0.1), dsp.secs(0.06)  # silence either side of the click and between clips, for the codec's smear


def render() -> dict[str, list[np.ndarray]]:
    clips = {}
    for name, c in CUES.items():
        dsp.seed(zlib.crc32(name.encode()))
        clips[name] = [dsp.finish(c.make(), c.voice, c.punch, c.snap) for _ in range(c.takes)]
    return clips


def main():
    click = np.zeros(2 * LEAD)
    click[LEAD:LEAD + 4] = 0.98
    parts, at, lines = [click], LEAD, []
    for name, takes in render().items():
        c = CUES[name]
        spots = []
        for x in takes:
            gain = 10 ** ((c.level - dsp.loudness(x)) / 20)
            spots.append(f"[{at / dsp.SR:.5f}, {len(x) / dsp.SR:.5f}, {gain:.3f}]")
            pad = np.zeros(GAP)
            parts += [x, pad]
            at += len(x) + GAP
        lines.append(f"  {name}: {{ send: {c.send}, takes: [{', '.join(spots)}] }},")
    pcm = np.concatenate(parts).astype("<f4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(dsp.SR), "-ac", "1", "-i", "-",
                    "-c:a", "libmp3lame", "-b:a", "128k", str(OUT / "bank.mp3")], input=pcm.tobytes(), check=True)
    (OUT / "bank-map.ts").write_text(
        "/** Written by tools/sfx/build.py. Where each clip sits in bank.mp3: per take, [seconds after the opening click, length, gain]. */\n"
        "export const CLIPS = {\n" + "\n".join(lines) + "\n} satisfies Record<string, { send: number; takes: [number, number, number][] }>;\n")
    print(f"{sum(len(c) for c in parts) / dsp.SR:.1f}s, {len(CUES)} cues, {(OUT / 'bank.mp3').stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
