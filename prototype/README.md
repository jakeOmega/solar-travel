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

## Constant thrust

By default the ship accelerates at up to a fixed rate. With an exhaust speed `ve`, `plan`, `solve` and
`seed` fly a fixed thrust instead, so acceleration rises as propellant burns: `A * exp(b / ve)` after
delta-v `b`. It is solved exactly, not averaged. `--isp 925` does this from the command line.

Weak engines burn for much of the trip. Then `solve(..., wait=...)` also finds the best departure date
with full thrust. If the fast model is too poor a start, it solves for a stronger engine first and
weakens it step by step. That takes from half a minute to several minutes.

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

## Moons

`moons.py` fits the orbits in `backend/src/moons.rs`. The Python solver doesn't have moons. The fit follows the theories that Stellarium carries
(ELP 82B, MarsSat, L1.2, TASS 1.7 and GUST86) and the IAU's formulas for Triton and Charon, to 1.3 degrees at worst from 1950 to
2135 and mostly to 0.3. The Moon is the least exact, at about 0.5 degrees on average.

## Known limits

- Trips start and end at rest relative to the body, outside its gravity well. `assist.py`
  can use parking orbits (`orbits=`), but `plan.py` does not expose that yet.
- Flybys and burns on the way are instantaneous. Only direct trips get full thrust.
- Straight paths that graze the Sun are flown as they are and flagged, not bent around it.
- Some direct trips on engines below about 0.0001 g fail to refine, or take over five minutes.
  `plan.py` then reports the fast model's answer and labels it an estimate, or finds nothing.
- Ion engines are taken to run at full thrust at any distance from the Sun.
- Coasts are under one revolution, with at most one burn between bodies. Two flybys at most
  are tried, from a fixed list of routes. The Rattle version tries any number.
