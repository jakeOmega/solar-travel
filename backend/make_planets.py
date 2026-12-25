"""Builds data/planets.bin, the planets' positions from 1950 to 2470, from JPL's DE440.

    .venv/bin/python backend/make_planets.py     # needs app/requirements.txt

The dwarf planets and asteroids come from prototype/small-bodies.bin, which covers the same dates.
"""
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "prototype"))
from ephem import date, state  # noqa: E402
from table import SPEC, Table, build  # noqa: E402

OUT = HERE / "data" / "planets.bin"
START, END = date(1950, 1, 1), date(2470, 1, 1)

if __name__ == "__main__":
    build(OUT, START, END)
    # whole metres lose nothing that matters and halve the file once git compresses it
    data = OUT.read_bytes()
    start = 12 + 44 * len(SPEC)
    OUT.write_bytes(data[:start] + np.round(np.frombuffer(data[start:], "<f8")).tobytes())
    table, t = Table(OUT), np.random.default_rng(0).uniform(START, END, 4000)
    print("%.1f MB" % (OUT.stat().st_size / 1e6))
    for b in SPEC:
        miss = np.linalg.norm(table.state(b, t)[0] - state(b, t)[0], axis=0).max() / 1e3
        print("%-8s table is within %.3f km of DE440" % (b, miss))
