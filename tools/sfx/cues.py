"""Every sound effect in the game, as a recipe. Everything comes off a desk: sketchbooks slammed shut,
pencils snapped, rulers twanged, erasers, stamps, marker caps and a lot of paper.

A recipe is registered with how loud it plays (`level`, dB: see dsp.loudness), how many takes to render so
repeats don't machine-gun, how much of the game's room it gets, and `voice`: its energy below 200 Hz, to 800 Hz,
to 4 kHz and above, in percent. Phones play nothing of the first, so no cue leans on it. `python3 tools/sfx/build.py` packs them.
"""
from dataclasses import dataclass
from typing import Callable

import numpy as np

from dsp import (CARD, PENCIL, STEEL, WOOD, band, blast, clock, crackle, drive, fall, fm, glide, high, horn, hump, low, mix,
                 noise, pop, rand, rip, room, scribble, secs, sine, slap, struck, thud, tuned, whoosh)


@dataclass
class Cue:
    make: Callable[[], np.ndarray]
    level: float
    takes: int
    send: float
    voice: tuple[int, int, int, int]
    punch: float
    snap: float


CUES: dict[str, Cue] = {}


def cue(level: float, voice: tuple[int, int, int, int], takes=1, send=0.1, punch=1.4, snap=0.0):
    def register(make):
        CUES[make.__name__] = Cue(make, level, takes, send, voice, punch, snap)
        return make
    return register


# ---------------------------------------------------------------- hits: one core per size

@cue(-13, (5, 45, 38, 12), takes=4, send=0.06, snap=1.2)
def hit_light():
    """Jab: a rolled-up magazine. Dry, high, over at once."""
    k = rand(0.94, 1.07)
    return mix(1.0 * slap(0.08, 9500, 900, 0.007, 0.011, 3),
               0.95 * thud(560 * k, 235 * k, 0.09, 0.009, 0.026, 2.2),
               0.45 * struck(tuned(CARD, 1.7 * k), 0.1, 5000))


@cue(-11, (20, 38, 32, 10), takes=4, send=0.1, punch=1.8, snap=1.2)
def hit_medium():
    """Tilts and aerials: a hardback across the shoulders."""
    k = rand(0.95, 1.06)
    return room(mix(1.0 * slap(0.13, 8500, 600, 0.011, 0.019, 4),
                    (0.007, 0.5 * slap(0.1, 5000, 700, 0.01, 0.014, 3)),
                    1.15 * thud(440 * k, 145 * k, 0.17, 0.014, 0.048, 3),
                    0.7 * struck(tuned(CARD, 1.15 * k), 0.16, 4500)), 0.12, 0.18)


@cue(-8.5, (28, 34, 29, 9), takes=3, send=0.2, punch=2.2, snap=1.0)
def hit_strong():
    """Smashes: a dictionary dropped flat, and a pencil under it that doesn't survive."""
    k = rand(0.95, 1.05)
    return room(mix(1.0 * slap(0.2, 9000, 420, 0.016, 0.03, 5),
                    (0.009, 0.65 * slap(0.14, 6000, 500, 0.014, 0.022, 4)),
                    1.25 * thud(370 * k, 98 * k, 0.3, 0.02, 0.085, 4),
                    0.7 * struck(tuned(CARD, 0.85 * k), 0.22, 4000),
                    (0.012, 0.55 * struck(tuned(PENCIL, rand(0.8, 0.95)), 0.1, 14000)),
                    (0.02, 0.4 * crackle(0.16, 260, 1100, 5200, fall(0.16, 0.05)))), 0.22, 0.25)


@cue(-7, (33, 31, 28, 8), takes=3, send=0.3, punch=2.6, snap=0.9)
def hit_huge():
    """The one you feel: the whole desk goes, in three breaks, with splinters."""
    k = rand(0.96, 1.04)
    snaps = [(at, g * struck(tuned(PENCIL, rand(0.55, 0.95)), 0.1, 14000)) for at, g in ((0.004, 0.6), (0.022, 0.75), (0.047, 0.45))]
    return room(mix(1.0 * slap(0.3, 10000, 320, 0.022, 0.045, 6),
                    (0.013, 0.8 * slap(0.2, 6500, 400, 0.018, 0.032, 5)),
                    1.4 * thud(330 * k, 72 * k, 0.5, 0.03, 0.14, 5),
                    0.8 * struck(tuned(WOOD, 0.6 * k), 0.3, 3500),
                    0.5 * blast(0.35, 2600, 180, 0.05, 0.09, 5),
                    *snaps,
                    (0.03, 0.55 * crackle(0.34, 320, 800, 5500, fall(0.34, 0.1)))), 0.35, 0.3)


# ---------------------------------------------------------------- hits: what it was done with (played over the core)

@cue(-12, (6, 22, 52, 20), takes=2, send=0.3, snap=0.6)
def tip():
    """Sweet spot: a steel ruler, edge on. A crack, then a ring that climbs out of the mess."""
    f = 1568.0
    ring = [(f, 0.75, 1.0), (f * 2, 0.5, 0.4), (f * 2.76, 0.35, 0.45), (f * 5.4, 0.15, 0.25), (f / 2, 0.35, 0.5)]
    return room(mix(1.0 * slap(0.05, 14000, 2500, 0.004, 0.006, 3),
                    0.8 * struck(ring, 0.8, 16000, spread=0.002),
                    0.8 * thud(1250, 520, 0.07, 0.007, 0.018, 2),
                    (0.028, 0.35 * struck([(f * 1.5, 0.6, 1.0), (f * 3, 0.3, 0.3)], 0.7, 16000, spread=0.002))), 0.3, 0.2, 8000)


@cue(-14, (42, 36, 19, 3), takes=2, send=0.3, punch=2.0)
def heavy():
    """Weight behind a big hit: the desk drops an inch."""
    k = rand(0.95, 1.05)
    return mix(1.0 * thud(210 * k, 58 * k, 0.5, 0.045, 0.14, 5),
               0.55 * blast(0.4, 1500, 150, 0.06, 0.1, 5),
               (0.05, 0.4 * struck(tuned(WOOD, 0.7), 0.25, 2500)),
               (0.09, 0.25 * crackle(0.25, 140, 500, 2600, fall(0.25, 0.08))))


@cue(-14, (10, 33, 42, 15), takes=2, send=0.18, snap=0.4)
def energy():
    """A highlighter with a short circuit: it arcs, stutters and dies."""
    d = 0.3
    t = clock(d)
    jump = np.repeat(1 + 0.35 * noise(d)[::700], 700)[:len(t)]
    f = glide(1500, 190, d, 0.07) * jump
    arc = fm(f, 1.41, 5 * np.exp(-t / 0.09) + 0.6)
    gate = 0.35 + 0.65 * (np.sin(2 * np.pi * np.cumsum(glide(95, 32, d, 0.1)) / 48000) > -0.2)
    return mix(1.0 * drive(high(arc, 220) * low(gate, 900) * fall(d, 0.09, 0.001), 2.5),
               0.6 * band(noise(d), glide(6500, 1500, d, 0.06), 1.5) * gate * fall(d, 0.06),
               0.5 * crackle(d, 180, 2500, 9000, fall(d, 0.09)),
               0.6 * thud(700, 180, 0.12, 0.02, 0.04, 2.5))


@cue(-14, (6, 18, 42, 34), takes=2, send=0.18, snap=0.4)
def slash():
    """The paper guillotine: shhhk, and the blade sings after."""
    d = 0.17
    steel = tuned(STEEL, rand(1.5, 1.6), 0.5)
    return mix(1.0 * band(noise(d), glide(9000, 2300, d, 0.04), 1.1) * hump(d, 0.16, 1.6),
               0.8 * rip(0.12, 5200, 1500, 0.25),
               (0.022, 0.32 * struck(steel, 0.5, 16000)),
               (0.02, 0.6 * thud(820, 260, 0.08, 0.01, 0.022, 2)))


@cue(-12.5, (34, 36, 25, 5), send=0.25, punch=2.0, snap=0.3)
def quake():
    """Somebody shakes the table and everything on it."""
    d = 0.75
    t = clock(d)
    shake = 0.35 + 0.65 * np.abs(np.sin(2 * np.pi * np.cumsum(glide(13, 7, d, 0.4)) / 48000)) ** 1.5
    e = np.minimum(t / 0.01, 1) * np.exp(-t / 0.32)
    rattle = [(at, rand(0.12, 0.35) * np.exp(-at / 0.3) * struck(tuned(PENCIL if i % 3 else WOOD, rand(0.5, 1.1)), 0.08, 9000))
              for i, at in enumerate(np.sort(np.array([rand(0.02, 0.6) for _ in range(26)])))]
    return mix(1.0 * drive(low(noise(d), 330, 1.1) * shake * e * 4, 4) * 0.8,
               0.6 * drive(sine(glide(95, 58, d, 0.2)) * shake * e, 5),
               0.5 * band(noise(d), 620, 0.9) * shake * e,
               0.8 * thud(240, 70, 0.3, 0.03, 0.1, 4), *rattle)


@cue(-12, (12, 50, 31, 7), takes=2, send=0.2, punch=1.8, snap=0.8)
def guard():
    """Countered: a wooden drawing board, swung back."""
    k = rand(0.96, 1.04)
    return room(mix(1.0 * struck(tuned(WOOD, 1.0 * k, 1.5), 0.3, 4500),
                    0.7 * slap(0.08, 5000, 700, 0.008, 0.012, 3),
                    0.7 * thud(420 * k, 190 * k, 0.16, 0.012, 0.05, 3),
                    (0.05, 0.25 * struck(tuned(WOOD, 1.35 * k), 0.15, 4000))), 0.15, 0.2)


@cue(-9, (28, 30, 31, 11), takes=2, send=0.3, punch=2.4, snap=0.8)
def burst():
    """A paper bag, blown up and popped, scaled to a building."""
    return room(mix(1.0 * slap(0.1, 13000, 1500, 0.01, 0.014, 4),
                    1.0 * blast(0.6, 5200, 190, 0.07, 0.15, 6),
                    0.9 * thud(290, 66, 0.45, 0.035, 0.13, 5),
                    (0.05, 0.4 * crackle(0.45, 240, 900, 6000, fall(0.45, 0.14)))), 0.35, 0.25)


@cue(-13.5, (18, 38, 35, 9), takes=2, send=0.15, punch=1.8)
def fire():
    """A whole notebook catches: whoomph, flutter, spit."""
    d = 0.5
    t = clock(d)
    lick = np.clip(1 + low(noise(d), 24) * 22, 0.15, 2.2)
    body = low(noise(d), 260 + 2300 * hump(d, 0.18, 1.2), 0.9) * lick * hump(d, 0.16, 1.1)
    return mix(1.0 * drive(body, 3),
               0.6 * drive(sine(glide(120, 175, d, 0.05)) * np.minimum(t / 0.02, 1) * np.exp(-t / 0.09), 4),
               0.5 * crackle(d, 110, 1500, 8000, hump(d, 0.4, 0.8)))


@cue(-15.5, (6, 32, 47, 15), takes=2, send=0.25)
def launch():
    """Gone: the page tears along the flight path, and a slide whistle for the dignity of it."""
    d = 0.75
    t = clock(d)
    f = 620 * 2 ** (1.5 * np.minimum(t / 0.42, 1) ** 0.7) * (1 + 0.012 * np.sin(2 * np.pi * 11 * t))
    whistle = (sine(f) + 0.18 * sine(3 * f)) * hump(d, 0.3, 1.2)
    return mix(1.0 * whoosh(d, 380, 2300, 0.28, 1.1, 1.5, 0.6),
               (0.02, 0.55 * rip(0.42, 700, 4200, 0.35)),
               (0.05, 0.16 * whistle))


# ---------------------------------------------------------------- shields

def rubber(f: float, dur: float, wobble: float) -> np.ndarray:
    """An eraser the size of a car: the pitch bounces as it squashes and recovers."""
    t = clock(dur)
    bounce = f * (1 + wobble * np.exp(-t / 0.07) * np.sin(2 * np.pi * 15 * t + 1.2))
    x = fm(bounce, 1.0, 1.6 * np.exp(-t / 0.05) + 0.3) + 0.4 * fm(bounce * 2, 0.5, 1.0)
    return drive(band(x, 700, 0.5) * 2 * np.exp(-t / (dur * 0.28)) * np.minimum(t / 0.002, 1), 2)


@cue(-13, (8, 60, 28, 4), takes=3, send=0.08, snap=0.6)
def shield_light():
    return mix(1.0 * rubber(rand(330, 350), 0.2, 0.3), 0.55 * slap(0.05, 4500, 900, 0.006, 0.008, 2))


@cue(-10, (20, 50, 26, 4), takes=2, send=0.15, punch=1.8, snap=0.6)
def shield_heavy():
    return mix(1.0 * rubber(rand(205, 220), 0.38, 0.38), 0.7 * slap(0.09, 5000, 500, 0.01, 0.016, 3),
               0.6 * thud(260, 95, 0.2, 0.02, 0.06, 3))


@cue(-11, (6, 24, 53, 17), send=0.35, snap=0.8)
def parry():
    """Ruler against ruler."""
    ring = [(740, 0.7, 0.6), (1108, 0.9, 0.9), (1865, 0.8, 1.0), (3020, 0.6, 0.7), (4710, 0.35, 0.5), (6900, 0.2, 0.3)]
    d = 0.5
    t = clock(d)
    twang = fm(185 * (1 + 0.03 * np.exp(-t / 0.05)) * np.ones(len(t)), 2.0, 2.5 * np.exp(-t / 0.12)) * np.exp(-t / 0.13)
    return room(mix(0.9 * slap(0.04, 15000, 3500, 0.004, 0.005, 3),
                    0.9 * struck(ring, 1.0, 16000, spread=0.004),
                    (0.004, 0.4 * struck(tuned(ring, 1.031), 0.8, 16000, spread=0.004)),
                    0.35 * twang, 0.7 * thud(520, 170, 0.15, 0.012, 0.045, 2.5)), 0.4, 0.2, 8000)


@cue(-5.5, (22, 30, 36, 12), send=0.3, punch=2.2, snap=0.8)
def shield_break():
    """The eraser bursts, its crumbs go everywhere, and somebody's head keeps spinning."""
    d = 1.0
    t = clock(d)
    f = 520 * 2 ** (-1.1 * t) * (1 + 0.13 * np.sin(2 * np.pi * np.cumsum(9 - 4 * t) / 48000))
    dizzy = (fm(f, 1.0, 0.9) + 0.3 * sine(2 * f)) * np.minimum(t / 0.1, 1) * np.exp(-t / 0.45)
    return room(mix(1.0 * slap(0.18, 12000, 700, 0.016, 0.028, 5),
                    0.8 * blast(0.45, 5500, 260, 0.06, 0.1, 5),
                    1.0 * thud(360, 80, 0.4, 0.03, 0.1, 4),
                    0.6 * rip(0.3, 1200, 5500, 0.2),
                    (0.03, 0.6 * crackle(0.55, 260, 1300, 7000, fall(0.55, 0.18))),
                    (0.16, 0.24 * dizzy)), 0.35, 0.22)


# ---------------------------------------------------------------- moving about: quiet, short, papery

@cue(-22.5, (20, 50, 25, 5), takes=4, send=0.04, snap=0.4)
def land_soft():
    """A sketchbook put down."""
    k = rand(0.92, 1.1)
    return mix(1.0 * thud(300 * k, 160 * k, 0.07, 0.01, 0.02, 1.8), 0.6 * slap(0.05, 3200, 700, 0.008, 0.01, 1.5),
               0.3 * struck(tuned(CARD, 1.3 * k), 0.08, 2500))


@cue(-12, (28, 40, 26, 6), takes=2, send=0.15, punch=1.8, snap=0.8)
def land_hard():
    """A sketchbook dropped, and the loose pages settling."""
    return room(mix(1.0 * slap(0.16, 5500, 350, 0.014, 0.026, 4), 1.1 * thud(280, 88, 0.24, 0.018, 0.07, 4),
                    0.6 * struck(CARD, 0.2, 3000), (0.06, 0.25 * crackle(0.2, 150, 900, 4500, hump(0.2, 0.3, 1)))), 0.15, 0.2)


@cue(-26, (3, 40, 45, 12), takes=3, send=0.05)
def jump():
    """A page flicked, with a little spring in it."""
    k = rand(0.94, 1.07)
    return mix(1.0 * whoosh(0.12, 700, 2600, 0.35, 1.2, 1.6),
               0.4 * sine(glide(230 * k, 520 * k, 0.1, 0.05)) * hump(0.1, 0.15, 1.3))


@cue(-22.5, (3, 37, 47, 13), takes=3, send=0.08)
def jump_double():
    """Two flaps of the page."""
    k = rand(0.95, 1.06)
    return mix(1.0 * whoosh(0.13, 600, 2800, 0.4, 1.1, 1.8), (0.075, 0.9 * whoosh(0.16, 800, 3600, 0.35, 1.1, 1.8)),
               0.4 * sine(glide(320 * k, 820 * k, 0.16, 0.08)) * hump(0.16, 0.2, 1.3))


@cue(-24, (8, 25, 45, 22), takes=4, send=0.03, snap=0.2)
def dash():
    """Two fast pencil strokes."""
    a, b = rand(0.05, 0.065), rand(0.06, 0.08)
    return mix(1.0 * scribble([(0, a, 1.0), (a * 0.9, b, 0.75)], rand(2300, 2900)), 0.5 * thud(210, 130, 0.05, 0.01, 0.014, 1.5))


@cue(-23.5, (2, 18, 60, 20), takes=3, send=0.04)
def swing_light():
    return whoosh(rand(0.1, 0.12), 900, rand(3000, 3700), 0.5, 1.5, 2.4)


@cue(-20, (4, 28, 53, 15), takes=3, send=0.08)
def swing_mid():
    d = rand(0.17, 0.2)
    return mix(1.0 * whoosh(d, 480, rand(2100, 2600), 0.55, 1.3, 2.4), 0.25 * rip(d, 1200, 3200, 0.55))


@cue(-14.5, (12, 42, 36, 10), takes=2, send=0.15, punch=1.6)
def swing_smash():
    """A poster tube through the air. You hear it coming."""
    d = 0.32
    return mix(1.0 * whoosh(d, 210, rand(1350, 1550), 0.6, 1.0, 2.2, 0.35),
               0.5 * drive(sine(140 + 90 * hump(d, 0.6, 1)) * hump(d, 0.6, 2), 3), 0.25 * whoosh(d, 1500, 5200, 0.62, 1.2, 3))


@cue(-23, (10, 45, 35, 10), send=0.05)
def charge():
    """Smash charge, a second and a half to be played from where the charge has got to: rubber being stretched
    while somebody scribbles harder and harder. The last third stays at full strain."""
    d = 1.5
    t = clock(d)
    x = np.minimum(t / 1.0, 1)
    f = 95 * 2 ** (1.35 * x) * (1 + 0.02 * np.sin(2 * np.pi * np.cumsum(9 + 13 * x) / 48000))
    creak = fm(f, 0.5, 2.0 + 2.5 * x) + 0.5 * fm(f * 2.01, 1.0, 1.5)
    strokes, at = [], 0.0
    while at < d - 0.06:
        n = 0.075 - 0.04 * min(at, 1)
        strokes.append((at, n, 0.35 + 0.65 * min(at, 1)))
        at += n * 0.85
    pencil = scribble(strokes, 2900)
    pencil = np.pad(pencil, (0, max(0, len(t) - len(pencil))))[:len(t)]
    return (0.8 * drive(low(creak, 500 + 2200 * x, 1.2), 2.5) + 0.7 * pencil) * (0.35 + 0.65 * x)


@cue(-20, (6, 40, 40, 14), takes=2, send=0.12, snap=0.8)
def tech():
    """Slap the floor and up: a stapler."""
    return mix(1.0 * struck(tuned(PENCIL, 0.8), 0.1, 12000), 0.8 * thud(520, 240, 0.09, 0.008, 0.025, 2.2),
               0.7 * slap(0.06, 7000, 900, 0.007, 0.01, 2.5), (0.052, 0.5 * struck(tuned(PENCIL, 1.15), 0.07, 14000)))


@cue(-23.5, (10, 48, 32, 10), takes=2, send=0.06, snap=0.4)
def ledge():
    """Fingers over the edge of the page."""
    return mix(0.9 * thud(380, 210, 0.08, 0.01, 0.022, 1.8), 0.6 * slap(0.04, 4000, 900, 0.006, 0.008, 1.5),
               (0.018, 0.5 * crackle(0.1, 320, 1500, 6000, fall(0.1, 0.035))))


@cue(-19, (15, 43, 32, 10), takes=2, send=0.06, snap=0.4)
def grab():
    """A fistful of paper."""
    return mix(1.0 * thud(340, 150, 0.12, 0.014, 0.035, 2.5), 0.6 * slap(0.06, 3000, 600, 0.01, 0.014, 2),
               (0.008, 0.9 * crackle(0.17, 520, 1000, 5000, hump(0.17, 0.2, 1.2))))


@cue(-16.5, (14, 38, 38, 10), takes=2, send=0.12, punch=1.6)
def throw():
    """The crumpled ball, launched."""
    return mix(1.0 * whoosh(0.26, 420, 2300, 0.32, 1.1, 1.7), 0.7 * thud(300, 120, 0.15, 0.018, 0.045, 3),
               0.4 * crackle(0.14, 300, 1200, 5000, fall(0.14, 0.05)))


# ---------------------------------------------------------------- projectiles: three voices, each kind picks one

@cue(-17.5, (3, 35, 47, 15), takes=2, send=0.08, snap=0.6)
def shot_flick():
    """A paper pellet off a ruler."""
    k = rand(0.97, 1.03)
    return mix(0.9 * thud(980 * k, 260 * k, 0.12, 0.022, 0.035, 2), 0.7 * slap(0.05, 9000, 1500, 0.006, 0.008, 2.5),
               0.5 * whoosh(0.16, 900, 3400, 0.2, 1.4, 1.5))


@cue(-17.5, (5, 55, 32, 8), takes=2, send=0.08, snap=0.4)
def shot_blow():
    """Pen barrel, spitball. Thoop."""
    k = rand(0.97, 1.03)
    d = 0.16
    return mix(1.0 * sine(glide(270 * k, 640 * k, d, 0.03)) * fall(d, 0.035, 0.003),
               0.6 * band(noise(d), glide(700, 1900, d, 0.04), 3) * fall(d, 0.04, 0.004) * 2, 0.4 * slap(0.03, 5000, 1200, 0.004, 0.005, 2))


@cue(-17.5, (3, 28, 54, 15), takes=2, send=0.08, snap=0.3)
def shot_zip():
    """A felt tip dragged so fast it squeals."""
    k = rand(0.97, 1.03)
    d = 0.17
    squeal = fm(glide(2300 * k, 680 * k, d, 0.05), 1.5, 1.4) * hump(d, 0.1, 1.2)
    return mix(0.6 * drive(squeal, 1.8), 0.8 * band(noise(d), glide(5200, 1300, d, 0.05), 1.2) * hump(d, 0.12, 1.3),
               0.4 * thud(500, 220, 0.07, 0.01, 0.02, 2))


# ---------------------------------------------------------------- the big moments

@cue(-5.5, (32, 28, 29, 11), takes=2, send=0.4, punch=3.0, snap=0.8)
def ko():
    """The page explodes. A snap, half a breath, the blast, and the bits coming down."""
    d = 1.9
    falling = [(at, rand(0.05, 0.16) * np.exp(-at / 0.9) * whoosh(rand(0.09, 0.2), 900, rand(2200, 4200), 0.4, 1.3, 1.5))
               for at in [rand(0.35, 1.5) for _ in range(14)]]
    gong = struck([(98, 1.6, 1.0), (147, 1.4, 0.8), (233, 1.1, 0.7), (392, 0.8, 0.5), (587, 0.5, 0.35)], d, 2500, 0.004)
    return room(mix(0.9 * slap(0.06, 15000, 2500, 0.006, 0.008, 4),
                    0.8 * struck(tuned(PENCIL, 0.6), 0.1, 14000),
                    (0.035, 1.0 * slap(0.35, 12000, 350, 0.03, 0.055, 6)),
                    (0.035, 1.3 * blast(1.5, 6500, 170, 0.16, 0.36, 7)),
                    (0.035, 1.4 * thud(420, 56, 1.0, 0.055, 0.3, 6)),
                    (0.045, 0.7 * rip(0.55, 900, 5200, 0.15)),
                    (0.035, 0.45 * gong),
                    (0.1, 0.5 * crackle(1.2, 200, 800, 6000, fall(1.2, 0.4))), *falling), 0.8, 0.3, 5000)


@cue(-16.5, (8, 40, 40, 12), send=0.25)
def respawn():
    """Drawn back in: a scribble that gathers itself, then the cap goes on."""
    strokes = [(0.05 * i, 0.055, 0.25 + 0.09 * i) for i in range(8)]
    rise = clock(0.42)
    return mix(1.0 * scribble(strokes, 3000), 0.6 * whoosh(0.44, 350, 2400, 0.92, 1.4, 1.8),
               0.12 * sine(330 * 2 ** (rise / 0.42)) * hump(0.42, 0.9, 1.5),
               (0.41, 0.9 * pop(420, 900, 0.1, 0.022)), (0.41, 0.7 * thud(330, 170, 0.12, 0.012, 0.035, 2.2)))


@cue(-9.5, (28, 44, 23, 5), send=0.3, punch=1.8, snap=0.8)
def countdown():
    """A rubber stamp the size of a door."""
    return room(mix(1.0 * thud(300, 110, 0.35, 0.018, 0.11, 3.5), 0.8 * slap(0.1, 5500, 500, 0.01, 0.018, 4),
                    0.8 * struck(tuned(WOOD, 0.8, 1.6), 0.3, 3500), (0.0, 0.25 * struck([(220, 0.5, 1.0), (330, 0.4, 0.6)], 0.5, 3000))), 0.3, 0.25)


@cue(-8.5, (20, 40, 32, 8), send=0.35, punch=2.0, snap=0.7)
def go():
    """The stamp again, twice as big, and a horn section that has been waiting all day."""
    d = 1.0
    shine = high(noise(d), 6000) * np.exp(-clock(d) / 0.22)
    return room(mix(1.0 * thud(320, 82, 0.5, 0.025, 0.16, 4.5), 0.9 * slap(0.18, 10000, 500, 0.016, 0.03, 5),
                    0.7 * struck(tuned(WOOD, 0.65, 1.5), 0.3, 3500),
                    1.1 * horn((57, 64, 69, 73, 76), d, 0.34, 4200), 0.16 * shine), 0.5, 0.25)


@cue(-7.5, (28, 38, 27, 7), send=0.4, punch=2.0, snap=0.5)
def game_end():
    """GAME. Two slams and the horns land on it."""
    d = 2.3
    def slam(k):
        return mix(1.2 * thud(330 * k, 68 * k, 0.7, 0.03, 0.2, 5), 1.0 * slap(0.25, 10000, 380, 0.02, 0.04, 6),
                   0.6 * blast(0.6, 3500, 170, 0.08, 0.15, 5), 0.5 * struck(tuned(WOOD, 0.6), 0.3, 3500))
    shine = high(noise(1.4), 5500) * np.exp(-clock(1.4) / 0.35)
    return room(mix(0.75 * slam(1.12), 0.5 * horn((50, 57, 62), 0.3, 0.12, 2800),
                    (0.32, slam(0.95)), (0.32, 1.2 * horn((50, 57, 62, 66, 69, 74), d, 0.75, 3800)), (0.32, 0.14 * shine),
                    (0.4, 0.3 * crackle(0.9, 130, 1000, 5500, fall(0.9, 0.3)))), 0.8, 0.28)


@cue(-11, (22, 46, 27, 5), send=0.35, punch=1.8)
def sudden_death():
    """A sour chord leaning in, a heartbeat, and the classroom clock."""
    d = 1.5
    t = clock(d)
    swell = np.minimum(t / 0.05, 1) * np.exp(-t / 0.6)
    beat = mix(1.0 * thud(230, 78, 0.25, 0.02, 0.07, 4), 0.4 * slap(0.06, 1800, 300, 0.01, 0.015, 3))
    ticks = [(at, 0.35 * struck(tuned(PENCIL, k), 0.06, 12000)) for at, k in ((0.0, 0.9), (0.375, 0.75), (0.75, 0.9), (1.125, 0.75))]
    return room(mix(0.9 * horn((45, 51, 57, 58), d, 0.65, 1900, 0.06), 0.25 * band(noise(d), 900, 2) * swell,
                    (0.05, 1.1 * beat), (0.27, 0.8 * beat), (0.8, 0.8 * beat), (1.02, 0.6 * beat), *ticks), 0.5, 0.25)


# ---------------------------------------------------------------- menus

@cue(-19.5, (2, 48, 42, 8), takes=3, send=0.04, snap=0.4)
def menu_move():
    """A pencil tapped on the desk."""
    k = rand(0.95, 1.05)
    return mix(1.0 * struck(tuned(((610, 0.05, 1.0), (1240, 0.035, 0.8), (2260, 0.02, 0.5)), k), 0.08, 7000),
               0.25 * high(noise(0.02), 3000) * fall(0.02, 0.0015))


@cue(-18.5, (10, 50, 33, 7), send=0.15, snap=0.3)
def menu_confirm():
    """Cap off, stamp down."""
    return mix(0.7 * pop(620, 1180, 0.08, 0.016), (0.062, 1.0 * thud(400, 196, 0.14, 0.012, 0.04, 2.5)),
               (0.062, 0.5 * slap(0.06, 6000, 800, 0.007, 0.01, 2.5)),
               (0.062, 0.45 * struck([(784, 0.22, 1.0), (1568, 0.12, 0.35)], 0.25, 5000, spread=0.0)))


@cue(-22.5, (6, 46, 38, 10), send=0.1)
def menu_back():
    """The page turned back, cap on."""
    return mix(0.7 * whoosh(0.11, 3200, 900, 0.3, 1.1, 1.4), 0.3 * rip(0.09, 2800, 1300, 0.3),
               (0.055, 0.8 * pop(700, 330, 0.09, 0.02)), (0.055, 0.6 * thud(300, 170, 0.08, 0.01, 0.022, 2)))
