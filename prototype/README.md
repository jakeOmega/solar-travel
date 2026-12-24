# Trajectory solver prototype

Reference implementation of the trip solver, in Python. It exists to settle the method and to
give a port something to be checked against. Only the tests need SciPy.

    pip install -r requirements.txt          # includes JPL DE440, about 120 MB
    python plan.py earth neptune 2026-12-24 --dv 50 --g 3
    python test_solver.py                    # about 30 s

| File | Job |
|---|---|
| `ephem.py` | Body positions from JPL DE440, body constants, dates |
| `table.py` | Writes a 6 MB position table for 1950-2150 and reads it back, for ports |
| `lambert.py` | Coasting arc between two points in a given time |
| `thrust.py` | Direct trips: fast model, then full thrust with relativity |
| `assist.py` | Waiting, flybys, and a burn on the way, for low budgets |
| `plan.py` | Runs the above and ranks by arrival date |

Units are SI, heliocentric, ICRF axes, seconds TDB from J2000. Delta-v is proper
(c times rapidity) and the acceleration limit is what the ship feels.

## Known limits

- Trips start and end at rest relative to the body, outside its gravity well. `assist.py`
  can use parking orbits (`orbits=`), but `plan.py` does not expose that yet.
- Flybys and burns on the way are instantaneous. Only direct trips get full thrust.
- Straight paths that graze the Sun are flown as they are and flagged, not bent around it.
- Slow direct trips to the outer planets below about 0.2 g can fail to refine. `plan.py`
  then reports the fast model's answer and labels it an estimate.
- Coasts are under one revolution, with at most one burn between bodies. Two flybys at most
  are tried, from a fixed list of routes.
