# Solver and server in Rattle

A port of `prototype/` and `app/server.py`. It serves the interface in `app/API.md` and the pages in
`app/static/`, using only the standard library. `../run.sh` starts it.

The code is in Rattle's Rust dialect, which is close to ordinary Rust, so the same files build with
either compiler. Nothing in it is formally proved. Rattle is a research preview, so treat this as
a server for your own computer, not a public one.

| File | What it does |
|---|---|
| `src/thrust.rs` | Direct trips with continuous thrust and relativity |
| `src/spiral.rs` | Trips with weak engines, with any number of burns and turns around the Sun |
| `src/far.rs` | Trips to and from the stars |
| `src/assist.rs` | Waiting and a burn on the way, with instant burns, and what any route costs |
| `src/flybys.rs` | Routes past any number of planets, on a grid of dates |
| `src/polish.rs` | Moves such a route off the grid, to its earliest arrival |
| `src/least.rs` | The least delta-v that arrives by a deadline |
| `src/plan.rs` | Decides which of those to try |
| `src/moons.rs` | Orbits of the moons, and a sky scaled so that a planet stands in for the Sun |
| `src/hops.rs` | Flybys of other moons on the way from a moon out of its planet's gravity, or in |
| `src/wind.rs` | Very weak engines around a planet, which wind slowly between orbits |
| `src/moor.rs` | Leaving and entering orbits around planets and moons |
| `src/sun.rs` | Trips to and from the Sun, over the places on the orbit where they may end |
| `src/lambert.rs`, `src/bodies.rs`, `src/vector.rs` | Coasting arcs, body positions, small maths |
| `src/trips.rs`, `src/json.rs`, `src/main.rs` | Requests, replies and the web server |
| `data/planets.bin` | Planet positions from JPL's DE440, 1950 to 2470, made by `make_planets.py` |
| `bin/solar-travel` | The program, ready to run |

## Changing it

A panic ends the whole program in Rattle, so code that handles requests must return errors instead.
Threads can't be killed either, so long loops check `Stop`.

With Rust, from the repository's top folder:

    rustc -O --edition 2024 backend/src/main.rs -o backend/bin/solar-travel-rust
    backend/bin/solar-travel-rust

With Rattle, using the toolchain that `rattle/build-toolchain.sh` on the `rattle-probe` branch makes. Building
that compiler takes about five hours, but a program then takes under a minute:

    rattle-build backend/src/main.rs backend/bin/solar-travel
    strip backend/bin/solar-travel

## Checking it

These need the Python version's setup from the main README. With `./run.sh` going:

    BASE_URL=http://localhost:8000 .venv/bin/python app/test_app.py

To compare it with the Python version on random trips, also start `.venv/bin/python app/server.py --port 8100`:

    .venv/bin/python backend/compare.py http://localhost:8100 http://localhost:8000

To check trips of the least delta-v, run `python3 backend/check_least.py`. It asks the earliest-arrival search for the
same trip on 3% less, which should never arrive in time.

Trips without flybys normally agree in kind, and in arrival to better than 0.01%. Slow trips with a burn on the way
can arrive sooner here, because this version restarts that search and tries more starting points. So can trips on
small budgets, or only this version finds one, because it looks for longer chains of flybys.
This version also looks for an extra burn when the direct trip shows no need of one. When the bodies lie badly, a way
past the Sun can take a fraction of the time.
This version also bends direct trips around the Sun (`src/around.rs`), where the Python version flies through
the limit or waits. It solves many direct trips precisely that the Python version only estimates, because it
searches longer when its first guess fails (`search` in `src/thrust.rs`). That can take seconds.

Engines with less than half of the Sun's pull, at the end of the trip nearer the Sun, go to `src/spiral.rs` first.
On 129 random trips of that kind that `src/thrust.rs` could only estimate, it solves 120, half of them in about 0.5 s.
Where both solve a trip they mostly agree to 0.01%, and where they don't the sooner one is the answer. The failures
are the weakest engines and budgets that are only just enough. It is not used to or from the Sun beyond Mars and the
asteroids.
