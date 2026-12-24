# solar-travel

Plans trips between bodies in the Solar System, from a delta-v budget, an acceleration limit and
a date.

## Run the trip planner

Needs Python 3.10 or later. The install includes JPL's DE440 positions, about 120 MB.

    pip install -r app/requirements.txt
    python app/server.py

Then open http://127.0.0.1:8000. The address bar holds the current trip, so it can be bookmarked.

| Folder | What it is |
|---|---|
| `app/` | The page (`static/`) and a small server |
| `prototype/` | The trajectory solver, in Python |

The page reaches the solver only through the interface in [app/API.md](app/API.md), so a backend
in another language can replace the Python one. To check one, start it and run
`BASE_URL=http://127.0.0.1:8000 python app/test_app.py`.

## Tests

    python app/test_app.py
    pip install scipy && python prototype/test_solver.py
