# solar-travel

Plans trips between bodies in the Solar System, from a date and a ship: either a delta-v budget and
an acceleration limit, or an engine (your own or one of 17 real and proposed drives) and its
propellant. It covers the planets, nine dwarf planets and likely candidates, and four asteroids.

## Run the trip planner

    ./run.sh

Then open http://localhost:8000. The address bar holds the current trip, so it can be bookmarked.

There is nothing to install. The server is written in
[Rattle](https://github.com/anthropics/rattle), and a ready-made program for 64-bit Intel or AMD
Linux is in `backend/bin/`. On other systems `run.sh` builds the same source with Rust if that is
installed.

- **WSL with a Windows browser:** run `./run.sh --host 0.0.0.0`. If localhost doesn't load, use the
  second address the server prints.
- **Windows without WSL:** use the Python version below.

### Python version

The solver was first written in Python, and that version stays as the reference. It gives the same
trips, more slowly. It needs Python 3.10 or later, and the install includes JPL's DE440 positions, about
120 MB.

    python3 -m venv .venv
    .venv/bin/python -m pip install -r app/requirements.txt
    .venv/bin/python app/server.py

- **Ubuntu or Debian:** if the first line fails, run `sudo apt install python3-venv` and repeat it.
- **WSL with a Windows browser:** add `--host 0.0.0.0` to the last line.
- **Windows without WSL:** use `py` for `python3`, and `.venv\Scripts\python` for `.venv/bin/python`.

## Arrive by a date

"Find" in the planner can look for the lowest delta-v, the lowest acceleration, or with an engine the
least propellant that arrives by the end of a date. The page does this by solving about 60 trips
(`app/static/arrive.js`), so a backend needs nothing extra. That takes seconds, or from half a minute to
many minutes with the Python version. Slow trips are not always solved to the best answer, so it checks a range of
values below each answer instead of only closing in on one.

## Draw the travel-time map

http://localhost:8000/times.html solves the trips between every two bodies you tick, both ways, then
draws them on a plane so that distances match travel times as well as a flat map can. It starts with the
Sun, the planets and Pluto. This takes seconds, or minutes with the Python version.

- A trip can take longer one way than the other. The map aims for the mean of the two, which is
  also what a least-squares fit to both directions gives.
- A ship can't stop at the Sun. Its distance is the time to or from a circular orbit 0.1 AU out, which
  takes a budget of roughly 40 to 50 km/s to reach. The Python version doesn't offer the Sun.
- The fit minimises the squared error in time, or in percent, which treats short trips as fairly
  as long ones. `app/static/fit.js` does this in the page, so a new backend needs nothing extra.

## What is here

| Folder | What it is |
|---|---|
| `backend/` | The solver and server, in Rattle |
| `app/` | The pages (`static/`), the interface between them and a backend, and the Python server |
| `prototype/` | The reference solver, in Python |

The pages reach the solver only through the interface in [app/API.md](app/API.md), so either
backend can serve them, or another one. To check one, start it and run
`BASE_URL=http://localhost:8000 .venv/bin/python app/test_app.py`.

## Tests

These need the Python version's setup. `backend/README.md` has the checks on the Rattle version.

    .venv/bin/python app/test_app.py
    node app/test_fit.mjs
    node app/test_arrive.mjs
    .venv/bin/python -m pip install scipy
    .venv/bin/python prototype/test_solver.py
