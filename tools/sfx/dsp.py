"""Building blocks for the game's sound effects: mono numpy signals at 48 kHz."""
import numpy as np
from numba import njit
from scipy import signal

SR = 48000
rng = np.random.default_rng()


def seed(n: int):
    global rng
    rng = np.random.default_rng(n)


def secs(s: float) -> int:
    return int(s * SR)


def clock(dur: float) -> np.ndarray:
    return np.arange(secs(dur)) / SR


def rand(a: float, b: float) -> float:
    return float(rng.uniform(a, b))


def noise(dur: float) -> np.ndarray:
    return rng.uniform(-1, 1, secs(dur))


def fall(dur: float, tau: float, attack=0.0005) -> np.ndarray:
    """Struck: a near-instant attack and an exponential decay."""
    t = clock(dur)
    return np.minimum(t / attack, 1) * np.exp(-t / tau)


def hump(dur: float, peak: float, sharp=2.0) -> np.ndarray:
    """Passing by: rises to 1 at `peak` (0..1 of the length), falls to 0 at the end."""
    x = np.linspace(0, 1, secs(dur))
    return np.where(x < peak, x / peak, (1 - x) / (1 - peak)) ** sharp


def glide(a: float, b: float, dur: float, tau: float) -> np.ndarray:
    return b + (a - b) * np.exp(-clock(dur) / tau)


@njit(cache=True)
def _svf(x, cut, q, mode):
    out = np.empty(len(x))
    a = b = 0.0
    k = 1 / q
    for i in range(len(x)):
        g = np.tan(np.pi * min(max(cut[i], 10.0), 0.45 * SR) / SR)
        h = 1 / (1 + g * (g + k))
        v1 = h * (a + g * (x[i] - b))
        v2 = b + g * v1
        a, b = 2 * v1 - a, 2 * v2 - b
        out[i] = v2 if mode == 0 else (k * v1 if mode == 1 else x[i] - k * v1 - v2)
    return out


def _filter(x, cut, q, mode):
    return _svf(x, np.broadcast_to(np.asarray(cut, float), x.shape).copy(), q, mode)


def low(x, cut, q=0.707):
    return _filter(x, cut, q, 0)


def band(x, cut, q=1.0):
    return _filter(x, cut, q, 1)


def high(x, cut, q=0.707):
    return _filter(x, cut, q, 2)


def sine(f, phase=0.0) -> np.ndarray:
    return np.sin(2 * np.pi * (phase + np.cumsum(f) / SR))


def saw(f, phase=0.0) -> np.ndarray:
    """Band-limited by building it eight times oversampled."""
    p = phase + np.cumsum(np.repeat(np.asarray(f, float), 8)) / (SR * 8)
    return signal.decimate(2 * (p % 1) - 1, 8, ftype="fir")


def fm(f, ratio: float, index, phase=0.0) -> np.ndarray:
    p = np.cumsum(f) / SR
    return np.sin(2 * np.pi * p + index * np.sin(2 * np.pi * (p * ratio + phase)))


def drive(x, amount: float) -> np.ndarray:
    """Saturation, oversampled, at the same peak it came in with."""
    top = np.abs(x).max()
    up = signal.resample_poly(x / top, 4, 1)
    return signal.resample_poly(np.tanh(amount * up) / np.tanh(amount), 1, 4)[:len(x)] * top


def mix(*layers) -> np.ndarray:
    """Layers are signals, or (seconds of delay, signal)."""
    placed = [(secs(l[0]), l[1]) if isinstance(l, tuple) else (0, l) for l in layers]
    out = np.zeros(max(at + len(x) for at, x in placed))
    for at, x in placed:
        out[at:at + len(x)] += x
    return out


# ---------------------------------------------------------------- materials

def struck(modes, dur: float, hardness=6000.0, contact=0.0015, spread=0.015) -> np.ndarray:
    """A solid thing hit once. `modes`: (hz, seconds to die by 60 dB, level). Harder mallets excite the high modes."""
    out = np.zeros(secs(dur))
    knock = low(noise(dur) * fall(dur, contact), hardness)
    for f, t60, g in modes:
        f *= 1 + rand(-spread, spread)
        r = 10 ** (-3 / (t60 * SR))
        w = 2 * np.pi * f / SR
        ring = signal.lfilter([np.sin(w)], [1, -2 * r * np.cos(w), r * r], knock)
        out += g * ring / (np.abs(ring).max() + 1e-12)
    return out


WOOD = ((235, 0.13, 1.0), (412, 0.10, 0.8), (690, 0.07, 0.6), (1130, 0.05, 0.45), (1870, 0.03, 0.3), (3100, 0.02, 0.2))
CARD = ((170, 0.12, 1.0), (290, 0.09, 0.9), (455, 0.07, 0.6), (720, 0.045, 0.4), (1180, 0.03, 0.25))
PENCIL = ((1240, 0.045, 0.8), (2150, 0.035, 1.0), (3480, 0.025, 0.8), (5200, 0.015, 0.5))
STEEL = ((640, 0.9, 0.5), (1410, 1.1, 1.0), (2530, 0.8, 0.8), (3890, 0.5, 0.5), (5630, 0.3, 0.35), (7480, 0.2, 0.2))


def tuned(modes, k: float, ring=1.0):
    return [(f * k, t * ring, g) for f, t, g in modes]


def slap(dur: float, bright=8000.0, dark=600.0, shut=0.012, tau=0.02, push=3.0) -> np.ndarray:
    """A flat sheet hitting something: a full-band burst that closes down as it dies."""
    x = low(noise(dur), glide(bright, dark, dur, shut)) * fall(dur, tau)
    return drive(x, push)


def thud(a: float, b: float, dur: float, drop=0.015, tau=0.06, push=2.5) -> np.ndarray:
    """The body of a hit: a pitch that falls fast, saturated so small speakers hear its harmonics."""
    return drive(sine(glide(a, b, dur, drop), 0.12) * fall(dur, tau, 0.001), push)


def crackle(dur: float, rate: float, lo=900.0, hi=6000.0, shape=None) -> np.ndarray:
    """Paper crumpling or things splintering: many tiny resonant snaps, mostly small, a few big."""
    n = secs(dur)
    out = np.zeros(n + secs(0.03))
    shape = np.ones(n) if shape is None else shape
    for at in rng.integers(0, n, rng.poisson(rate * dur)):
        k = secs(rand(0.002, 0.012))
        f = lo * (hi / lo) ** rng.random()
        t = np.arange(k) / SR
        out[at:at + k] += shape[at] * rng.pareto(2.2) * np.sin(2 * np.pi * f * t + rand(0, 6)) * np.exp(-t * 6 / t[-1]) * rng.choice([-1, 1])
    out = np.clip(out, -4, 4)
    return out[:n] / (np.abs(out).max() + 1e-9)


def rip(dur: float, start=700.0, end=5200.0, peak=0.6) -> np.ndarray:
    """Tearing paper: fibres letting go in a fast, uneven zipper that climbs."""
    n = secs(dur)
    x = np.linspace(0, 1, n)
    rate = (90 + 260 * x) * (1 + 0.5 * np.interp(np.arange(n), np.arange(0, n + 600, 600), rng.uniform(-1, 1, len(range(0, n + 600, 600)))))
    phase = np.cumsum(rate) / SR
    teeth = np.exp(-(phase % 1) * 5)
    fibre = noise(dur) * (0.25 + teeth) * rng.uniform(0.4, 1.0, int(phase[-1]) + 2)[phase.astype(int)]
    centre = start * (end / start) ** x
    return (band(fibre, centre, 0.8) + 0.5 * band(fibre, centre * 2.1, 1.2)) * hump(dur, peak, 0.8)


def scribble(strokes, bright=3000.0) -> np.ndarray:
    """A pencil on paper. `strokes`: (start, length, level); each stroke speeds up through its middle."""
    out = np.zeros(secs(max(a + d for a, d, _ in strokes)) + 1)
    for i, (at, d, g) in enumerate(strokes):
        speed = hump(d, 0.45, 0.7)
        grain = noise(d) * (0.4 + 0.6 * np.abs(low(noise(d), 1400)) * 5)
        x = band(grain, bright * (0.55 + 0.6 * speed) * (1.12 if i % 2 else 0.92), 1.1) + 0.35 * band(grain, 750, 1.5)
        out[secs(at):secs(at) + len(x)] += g * x * speed
    return out


def whoosh(dur: float, lo: float, hi: float, peak=0.6, q=1.3, sharp=2.2, flutter=0.0) -> np.ndarray:
    """Something big moving past: the band rises to the pass and falls away after it."""
    h = hump(dur, peak, sharp)
    x = noise(dur)
    f = lo * (hi / lo) ** h
    y = band(x, f, q) + 0.45 * band(x, f * 2.3, q * 1.4) + 0.5 * low(x, f * 0.7)
    if flutter:
        y *= 1 - 0.5 * flutter * (1 + np.sin(2 * np.pi * np.cumsum(28 + 30 * h) / SR))
    return y * h


def blast(dur: float, bright: float, dark: float, shut: float, tau: float, push=5.0) -> np.ndarray:
    """An explosion: noise driven hard into its own closing filter, rough at the bottom."""
    n = low(noise(dur), glide(bright, dark, dur, shut), 0.8)
    rumble = 1 + 0.6 * low(noise(dur), 45) * 12
    return drive(n * np.clip(rumble, 0.3, 2) * fall(dur, tau, 0.002), push)


def pop(a: float, b: float, dur=0.09, tau=0.018, rise=0.02) -> np.ndarray:
    """A marker cap coming off: a tiny cavity whose pitch jumps."""
    return sine(glide(a, b, dur, rise)) * fall(dur, tau, 0.0015) + 0.5 * high(noise(dur), 2500) * fall(dur, 0.0015)


def horn(notes, dur: float, tau: float, bright=3200.0, attack=0.02) -> np.ndarray:
    """A brass stab: detuned saws that scoop up to pitch and open with the attack."""
    t = clock(dur)
    out = np.zeros(len(t))
    for m in notes:
        for det in (-0.08, 0.02, 0.09):
            f = 440 * 2 ** ((m + det - 1.0 * np.exp(-t / 0.018) + 0.08 * np.sin(2 * np.pi * 5.3 * t) * np.clip(t - 0.25, 0, 1) - 69) / 12)
            out += saw(f, rng.random())
    e = np.minimum(t / attack, 1) * np.exp(-t / tau)
    x = low(out, 250 + bright * e ** 0.6, 0.9)
    return drive(x + 0.5 * band(x, 1250, 1.2), 1.5) * e / len(notes)


def room(x, seconds=0.35, wet=0.2, dark=4500.0) -> np.ndarray:
    """A small hard room around it: a few early bounces, then a short dark tail."""
    n = secs(seconds)
    t = np.arange(n) / SR
    ir = low(rng.normal(0, 1, n), dark * np.exp(-2 * t / seconds) + 300) * 10 ** (-3 * t / seconds)
    ir[:secs(0.007)] = 0
    ir /= np.sqrt((ir ** 2).sum())
    for at in (0.0073, 0.0117, 0.0191, 0.0263):
        ir[secs(at)] += rand(0.25, 0.45) * rng.choice([-1, 1])
    return mix(x, wet * signal.fftconvolve(x, ir))


# ---------------------------------------------------------------- finishing

K_WEIGHT = np.array([[1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585],
                     [1, -2, 1, 1, -1.99004745483398, 0.99007225036621]])


def loudness(x) -> float:
    """The loudest 50 ms, K-weighted, in dB: how hard a short sound hits."""
    p = signal.sosfilt(K_WEIGHT, np.concatenate([x, np.zeros(secs(0.05))])) ** 2
    return float(10 * np.log10(signal.fftconvolve(p, np.ones(secs(0.05)) / secs(0.05), "valid").max() + 1e-12))


def voiced(x, shares) -> np.ndarray:
    """Rebalance to these shares of energy below 200 Hz, to 800 Hz, to 4 kHz and above: what a phone, a laptop
    and headphones each get to hear. No band moves more than 15 dB."""
    edges = [signal.sosfilt(signal.butter(2, f, fs=SR, output="sos"), x) for f in (200, 800, 4000)]
    bands = [edges[0], edges[1] - edges[0], edges[2] - edges[1], x - edges[2]]
    want = np.array(shares) / sum(shares)
    spectrum_of = np.fft.rfftfreq(len(x), 1 / SR)
    region = np.digitize(spectrum_of, (200, 800, 4000))
    gains = np.ones(4)
    for _ in range(12):
        y = sum(g * b for g, b in zip(gains, bands))
        power = np.bincount(region, np.abs(np.fft.rfft(y)) ** 2, 4)
        gains = np.clip(gains * np.sqrt(want / (power / power.sum() + 1e-9)) ** 0.6, 0.18, 5.6)
    return sum(g * b for g, b in zip(gains, bands))


def finish(x, voice, punch: float, snap: float) -> np.ndarray:
    """No useless sub, voiced, peaks tucked in by `punch`, its first milliseconds lifted by `snap`, silence cut."""
    x = signal.sosfilt(signal.butter(2, 45, "highpass", fs=SR, output="sos"), x)
    x = voiced(drive(voiced(x, voice), punch), voice)
    x = x / np.abs(x).max()
    x *= 1 + snap * np.exp(-np.maximum(np.arange(len(x)) / SR - 0.002, 0) / 0.006)
    loud = np.nonzero(np.abs(x) > np.abs(x).max() * 10 ** (-46 / 20))[0]
    x = x[max(0, loud[0] - 8):loud[-1] + 1].copy()
    tail = min(len(x) // 3, secs(0.03))
    x[-tail:] *= np.linspace(1, 0, tail) ** 2
    return x / np.abs(x).max() * 0.89
