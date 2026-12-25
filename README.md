# solar-travel

Plans trips between bodies in the Solar System, from a delta-v budget, an acceleration limit and
a date. It covers the planets, nine dwarf planets and likely candidates, and four asteroids.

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

| Folder | What it is |
|---|---|
| `app/` | The page (`static/`) and a small server |
| `prototype/` | The trajectory solver, in Python |

The page reaches the solver only through the interface in [app/API.md](app/API.md), so a backend
in another language can replace the Python one. To check one, start it and run
`BASE_URL=http://localhost:8000 .venv/bin/python app/test_app.py`.

## Tests

    .venv/bin/python app/test_app.py
    .venv/bin/python -m pip install scipy
    .venv/bin/python prototype/test_solver.py
