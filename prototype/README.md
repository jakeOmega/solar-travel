# Trajectory solver prototype

Reference implementation of the trip solver, in Python. It exists to settle the method and to
give a port something to be checked against. Only the tests need SciPy.

    pip install -r requirements.txt          # includes JPL DE440, about 120 MB
    python plan.py earth neptune 2026-12-24 --dv 50 --g 3
    python test_solver.py                    # about 45 s

| File | Job |
|---|---|
| `ephem.py` | Body positions from JPL DE440, body constants, dates |
| `table.py` | Writes a 6 MB position table for 1950-2150 and reads it back, for ports |
| `small_bodies.py` | Builds `small-bodies.bin`, positions of the dwarf planets and asteroids to 2470 |
| `lambert.py` | Coasting arc between two points in a given time |
| `thrust.py` | Direct trips: fast model, then full thrust with relativity |
| `assist.py` | Waiting, flybys, and a burn on the way, for low budgets |
| `plan.py` | Runs the above and ranks by arrival date |

Units are SI, heliocentric, ICRF axes, seconds TDB from J2000. Delta-v is proper
(c times rapidity) and the acceleration limit is what the ship feels.

## Dwarf planets and asteroids

`small-bodies.bin` is in the `table.py` format, so a port can read it as it reads the planets.

- **Ceres, Vesta, Pallas, Hygiea, Psyche:** JPL's own positions (sb441-n16), to within 1 km.
- **Eris, Haumea, Makemake, Gonggong, Quaoar, Sedna, Orcus:** JPL orbits from 2022, flown under
  the pull of the Sun and planets. For all but Gonggong, separate 2024 Minor Planet Center orbits
  flown the same way agree within 0.16 million km from 1950 to 2050 and 0.5 million km (0.0035
  degrees) in 2130. Gonggong's MPC orbit is from 2017. It agrees within
  0.2 million km on that date and was not compared over time.
- The same method flown for Ceres stays within 2,600 km of JPL's positions from 1950 to 2149.

They are too light to help as flybys, so the search never uses them that way.

## Known limits

- Trips start and end at rest relative to the body, outside its gravity well. `assist.py`
  can use parking orbits (`orbits=`), but `plan.py` does not expose that yet.
- Flybys and burns on the way are instantaneous. Only direct trips get full thrust.
- Straight paths that graze the Sun are flown as they are and flagged, not bent around it.
- Slow direct trips to the outer planets below about 0.2 g can fail to refine. `plan.py`
  then reports the fast model's answer and labels it an estimate.
- Coasts are under one revolution, with at most one burn between bodies. Two flybys at most
  are tried, from a fixed list of routes.
