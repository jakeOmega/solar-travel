# solar-travel

Plans trips between bodies in the Solar System, from a date and a ship: either a delta-v budget and
an acceleration limit, or an engine (your own or one of 17 real and proposed drives) and its propellant. It covers the planets, nine dwarf planets and likely candidates, and four asteroids.

## Run the trip planner

Needs Python 3.10 or later. The install includes JPL's DE440 positions, about 120 MB.

    python3 -m venv .venv
    .venv/bin/python -m pip install -r app/requirements.txt
    .venv/bin/python app/server.py

Then open http://localhost:8000. The address bar holds the current trip, so it can be bookmarked.

- **Ubuntu or Debian:** if the first line fails, run `sudo apt install python3-venv` and repeat it.
- **WSL with a Windows browser:** add `--host 0.0.0.0` to the last line. If localhost doesn't
  load, use the second address the server prints.
- **Windows without WSL:** use `py` for `python3`, and `.venv\Scripts\python` for `.venv/bin/python`.

## Draw the travel-time map

http://localhost:8000/times.html solves all 72 trips between the planets and Pluto, then draws them on
a plane so that distances match travel times as well as a flat map can. Budgets of 1,000 km/s and
up take about a minute on four cores. Lower ones take several.

- A trip can take longer one way than the other. The map aims for the mean of the two, which is
  also what a least-squares fit to both directions gives.
- The fit minimises the squared error in time, or in percent, which treats short trips as fairly
  as long ones. `app/static/fit.js` does this in the page, so a new backend needs nothing extra.

## What is here

| Folder | What it is |
|---|---|
| `app/` | The page (`static/`) and a small server |
| `prototype/` | The trajectory solver, in Python |

The page reaches the solver only through the interface in [app/API.md](app/API.md), so a backend
in another language can replace the Python one. To check one, start it and run
`BASE_URL=http://localhost:8000 .venv/bin/python app/test_app.py`.

## Tests

    .venv/bin/python app/test_app.py
    node app/test_fit.mjs
    .venv/bin/python -m pip install scipy
    .venv/bin/python prototype/test_solver.py
