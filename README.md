# solar-travel

Plans trips between bodies in the Solar System, from a delta-v budget, an acceleration limit and
a date.

## Run the trip planner

Needs Python 3.10 or later. The install includes JPL's DE440 positions, about 120 MB.

    pip install -r app/requirements.txt
    python app/server.py

Then open http://127.0.0.1:8000. The address bar holds the current trip, so it can be bookmarked.

## Draw the travel-time map

http://127.0.0.1:8000/times.html solves all 72 trips between the nine bodies, then draws them on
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
`BASE_URL=http://127.0.0.1:8000 python app/test_app.py`.

## Tests

    python app/test_app.py
    node app/test_fit.mjs
    pip install scipy && python prototype/test_solver.py
