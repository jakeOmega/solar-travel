"""Build a small Chebyshev position table from DE440, for ports with no SPK reader.

File: little-endian. Header: 8-byte magic 'SOLTAB01', int32 body count; per body: 12-byte
name, int32 degree+1 (n), int32 granule count, float64 start (s from J2000 TDB), float64
granule length (s), int64 byte offset of its data. Data: float64[granule][xyz][n], metres,
heliocentric ICRF. Velocity is the derivative of the position series.
"""
import struct, sys
import numpy as np
from ephem import DAY, date, state

SPEC = {"mercury": (8, 11), "venus": (32, 12), "earth": (16, 13), "mars": (32, 10),
        "jupiter": (64, 9), "saturn": (64, 9), "uranus": (64, 9), "neptune": (64, 9),
        "pluto": (64, 9)}


def build(path, t0, t1, spec=SPEC, state=state):
    names, blocks, metas = list(spec), [], []
    for b in names:
        days, n = spec[b]
        L = days * DAY
        m = int(np.ceil((t1 - t0) / L))
        k = np.arange(n)
        x = np.cos(np.pi * (k + 0.5) / n)
        t = t0 + (np.arange(m)[:, None] + 0.5 * (x + 1)) * L
        r = state(b, t.reshape(-1))[0].reshape(3, m, n)
        T = np.cos(np.outer(k, np.pi * (k + 0.5) / n)) * 2 / n
        T[0] /= 2
        blocks.append(np.einsum("kn,xmn->mxk", T, r).astype("<f8").tobytes())
        metas.append((b, n, m, t0, L))
    off = 12 + 44 * len(names)
    with open(path, "wb") as f:
        f.write(b"SOLTAB01" + struct.pack("<i", len(names)))
        for (b, n, m, s, L), d in zip(metas, blocks):
            f.write(struct.pack("<12siiddq", b.encode(), n, m, s, L, off))
            off += len(d)
        for d in blocks:
            f.write(d)


class Table:
    def __init__(self, path):
        d = open(path, "rb").read()
        assert d[:8] == b"SOLTAB01"
        self.b = {}
        for i in range(struct.unpack_from("<i", d, 8)[0]):
            b, n, m, s, L, off = struct.unpack_from("<12siiddq", d, 12 + 44 * i)
            self.b[b.rstrip(b"\0").decode()] = (
                n, m, s, L, np.frombuffer(d, "<f8", 3 * n * m, off).reshape(m, 3, n))

    def state(self, body, t):
        """Position and velocity, shape (3, ...); nan outside the table's dates."""
        n, m, s, L, c = self.b[body]
        t = np.asarray(t, float)
        q = (t - s) / L
        inside = (q >= 0) & (q < m)
        i = np.where(inside, q, 0).astype(int)
        x = np.where(inside, 2 * (q - i) - 1, np.nan)
        T, D = [np.ones_like(x), x], [np.zeros_like(x), np.ones_like(x)]
        for k in range(2, n):
            T.append(2 * x * T[-1] - T[-2])
            D.append(2 * T[k - 1] + 2 * x * D[-1] - D[-2])
        c = c[i]                                    # (..., 3, n)
        f = lambda B: np.moveaxis((c * np.stack(B, -1)[..., None, :]).sum(-1), -1, 0)
        return f(T), f(D) * 2 / L


if __name__ == "__main__":
    a, z = date(1950, 1, 1), date(2150, 1, 1)
    build(sys.argv[1], a, z)
    tab, rng = Table(sys.argv[1]), np.random.default_rng(0)
    for b in SPEC:
        e = [(np.linalg.norm(tab.state(b, t)[0] - state(b, t)[0]) / 1e3,
              np.linalg.norm(tab.state(b, t)[1] - state(b, t)[1])) for t in rng.uniform(a, z, 1500)]
        print("%-8s max error %8.4f km  %.2e m/s" % ((b,) + tuple(np.max(e, 0))))
