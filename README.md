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

## Compare with real missions

http://localhost:8000/missions.html sets eight real missions, from Pioneer 10 to Perseverance, beside the
solver's best trip from the same launch date.

- Most of them flew past their destination, but the solver's trips end by stopping. So the solver gets the
  real craft's leaving speed, its burns on the way and the speed it had left on arrival.
- The real paths are rebuilt from the dates at each body, not from tracking data. The page shows how flyby distances and
  speeds from that compare with published ones. `prototype/missions.py` does this and writes `app/static/mission-paths.js`.
- Most budgets allow no margin, so they test the solver hard. It misses Mariner 10's trip, and Cassini's
  four flybys are more than it tries.
- The list fills in within seconds, or many minutes with the Python version.
- Dawn is left out: its rocket and its ion engine did very different jobs, and the planner's ships have one engine.

## See what a ship can reach

http://localhost:8000/reach.html takes a ship, a starting body and a date, and finds the earliest arrival at
every other body. Slide or play through time to see which are within reach by then, on a map of where the
bodies really are.

- Each body has its own best trip from the start, waiting first if that arrives sooner. Click a body for its trip.
- The date stays put when you change the ship, so ships can be compared at the same moment.
- Distances from the Sun are squeezed so that Mercury and Eris fit on one map. **True scale** turns that off.
- The slider runs faster toward the end, because first arrivals can be days apart and last ones years apart.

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

### Animate it over dates

**Animate** under the map solves the same trips for a run of dates, from three months to 30 years, then
plays the maps in order. With ten bodies each date takes one to three seconds on a four-core computer at
100 km/s and up, and longer on smaller budgets. A year at one map every 10 days is 37 dates.

- The selected body stays in the middle. Each map is turned and mirrored around it to match the one
  before, so other bodies move only when travel times change. Click another body to center on that.
- A launch window that closes can lengthen a trip overnight. These jumps are marked in purple on the map
  and under the slider, and the biggest are listed on the right. A jump is a change of over 10% from one
  date to the next that is also at least five times what is usual for that trip.
- On budgets well above 1,000 km/s the solver flies nearly straight and can't bend around the Sun, so it waits
  until the Sun is out of the way. Those jumps are bigger than a real ship would see, and the page says so.
- Several layouts can fit one date almost equally well. The animation picks the run of layouts that moves
  least, up to 15% worse than each date's best. If it still has to switch, the page says so
  separately, because no travel time jumped.
- A ship can wait for a later date's trip, so where the search missed one, the earlier dates use it too.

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
    node app/test_missions.mjs
    node app/test_series.mjs
    node app/test_reach.mjs
    .venv/bin/python -m pip install scipy
    .venv/bin/python prototype/test_solver.py
