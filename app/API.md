# Solver interface

The pages talk to the solver only through these four HTTP endpoints. A backend in another
language replaces the Python one by serving them, plus the files in `static/`. No page change
is needed.

Units are AU, km/s and days unless a name says otherwise. Axes are the J2000 ecliptic, centred
on the Sun. A day count of 0 is 00:00 on the requested date. The prototype treats that as TDB,
about a minute from UTC.

Errors are `{"error": "message"}` with status 400 for a bad request and 404 for an unknown path.

## GET /api/catalog

```json
{"solver": "python-prototype", "build": "04810aedf5291f84",
 "limits": {"date": ["1950-01-01", "2130-12-31"], "dv_km_s": [1, 1000000], "accel_g": [0.01, 100000],
            "ship": {"isp_s": [100, 30570322], "thrust_n": [0.001, 1e12], "dry_t": [0.001, 1e9],
                     "propellant_ratio": [0.01, 1000], "start_g": [5e-6, 100000]},
            "within_days": [30, 109575], "any_days": 36525000},
 "sun_min_au": 0.1, "sun_orbit_au": 0.1,
 "bodies": [{"id": "mercury", "name": "Mercury", "radius_km": 2439.7,
             "group": "planet", "major": true, "orbit_km": {"usual": 200, "range": [50, 107869]},
             "gm_km3_s2": 22032}]}
```

`gm_km3_s2` and `orbit_km` are optional. Without them the page for taking off and landing (`surface.html`) and those options in the planner are missing.

Bodies are listed outward from the Sun. `group` is `planet`, `dwarf` (which includes likely
candidates) or `asteroid`. `major` marks the eight planets and Pluto, for anything that should not
grow with the list. The page takes the ends of its sliders and the range of its
boxes from `limits`. If `limits.ship` is missing, it hides the choice of describing the ship by its
engine, so a backend can leave that out. The same goes for `limits.within_days` and the map of least delta-v.

`build` is optional: any text that changes when the solver or its positions do. The travel-time map keeps slow trips in the browser
under it, and keeps none without it.

`sun_orbit_au` is optional. If it is there, `/api/trips` also takes `"sun"` as the origin or the
destination, meaning a circular orbit that far from the Sun, in the plane of the other body's orbit.
A ship may join or leave it at any point, moving with it. The Sun is not in `bodies`, because it has
no orbit or ephemeris. The Rattle backend has it and the Python one doesn't.

`distant` is optional too: places beyond the bodies, in the same form plus `au`, their distance from the Sun at
J2000. `group` is `beyond` (the gravity lens focus) or `star`. `/api/trips` takes them at either end. They move in straight
lines and have no orbits, so `/api/orbits` leaves them out. The Rattle backend has them and the Python one doesn't.

`moons` is optional as well, in the same form plus `planet`, the id of the body it circles, `from_planet_km`, its mean distance from that, and
`planet_orbit_km`, the highest orbit around the planet that a trip to or from that moon may use. They are not in `bodies`. `limits.near.dv_km_s` is the range of budgets for trips around
one planet. The Rattle backend has them and the Python one doesn't.

## GET /api/orbits?date=2026-12-24

`{"orbits": {"mercury": [[x, y, z], ...]}}`. A closed outline of each body's orbit on that date,
for drawing. The osculating ellipse is enough.

With `&center=jupiter`, a planet with moons, it has the orbits of those moons in place of the bodies, around that planet. Axes stay those of the ecliptic.

## GET /api/ephemeris?date=2026-12-24&days=400

`{"bodies": {"mercury": {"step": 3.66, "pos": [[x, y, z], ...], "vel": [[x, y, z], ...]}}}`

Samples from day 0 to `days`, `step` days apart, for cubic Hermite interpolation. Velocities are
AU per day. A step of 1/24 of an orbit at perihelion distance, and at most 400 days,
keeps the error near 1 part in 100,000. `days` may be up
to 120,000, because slow direct trips to the outermost bodies can take centuries. No trip
is longer than that, except to or from a star, where it can take up to 100,000 years.

A backend with `distant` places adds `"distant": {"sirius": {"pos": [x, y, z], "vel": [x, y, z]}}`, with positions on day 0.
It also takes `from`: the samples then start that many days after the date, and days count from there. After 2470 the
planets go on along the ellipses they were on, so their places slowly become guesses.

With `center` it has the planet's moons around it, as above. `days` may be up to 1,666 turns of the inmost
moon, which is 530 days at Mars and 45,000 at Earth.

## POST /api/trips

```json
{"origin": "earth", "destination": "saturn", "date": "2026-12-24",
 "dv_km_s": 14, "accel_g": 3, "may_wait": true}
```

To describe the ship by its engine, send `ship` in place of `dv_km_s` and `accel_g`:

```json
{"origin": "earth", "destination": "saturn", "date": "2026-12-24", "may_wait": true,
 "ship": {"isp_s": 925, "thrust_n": 333600, "dry_t": 100, "propellant_ratio": 2}}
```

`dry_t` is everything but propellant, in tonnes, and `propellant_ratio` is propellant mass over that.
With exhaust speed `ve = isp_s * 9.80665` m/s, the budget is `ve * ln(1 + propellant_ratio)` and must
be within the limits on `dv_km_s`. Thrust is constant and the ship gets lighter, so after using
delta-v `b` it accelerates at `start * exp(b / ve)`, where
`start = thrust_n / (1000 * dry_t * (1 + propellant_ratio))` must be within `start_g`. If both forms
are sent, `ship` is used. The replies have the same form either way.

`dv_km_s` is proper delta-v (c times rapidity), so it can exceed the speed of light. `accel_g` is what the crew feels. With
`may_wait` false the ship leaves on the date itself.

`start_day` is optional: the trip starts that many days after 00:00 on `date`, and may be a fraction. Days in the
reply then count from that moment. The start has to be within the limits on `date`. The grand tour (`tour.html`) uses
it to leave a body as soon as a stay is over.

`low_orbits` (default false) starts and ends trips in circular orbits around their bodies, in place of matching each
body's motion far outside its gravity. `origin_orbit_km` and `destination_orbit_km` set the altitudes, within the body's
`orbit_km.range` in the catalog. Without them it is `orbit_km.usual`. The first and last events hold all the delta-v of
leaving one orbit and entering the other. A ship may drop low first and burn there. Its path starts when it leaves the
orbit and ends when it is in the other, with the body's own positions for the time it is still close to it. This has no
effect at the Sun, stars and the lens focus. The Rattle backend has it and the Python one doesn't.

Moons work at either end. If both ends belong to one planet, that is two of its moons or one and the planet itself, the trip stays around it.
Each trip then has `center`, the planet's id, and positions, speeds, `sun_min_au` and `sun_turns` are around that planet. Only it pulls
on the ship, and `via` holds moons. A planet at one end means a circular orbit around it, at its `_orbit_km` even without `low_orbits`, in the plane
of the moon's orbit and anywhere along it. With `low_orbits` the moons have orbits too. Otherwise a moon stands for its planet, with
the climb from the moon's distance, or the way down to it, in the first or last event. On such trips a ship may also fly by other moons, or the same one again, between its moon and open space, if `flybys` and `may_wait` don't forbid it with
`within_days`. The first or last event then has `moons`, their ids in the order passed, and `moon_days`, the time that takes, which is part of the trip. These flybys
are not in `via`. Trips that take it that each moon is where it is needed, the ones at the ends too, have `moon_guess` true. Their path starts or ends at the planet and doesn't show these flybys.
They come first. Trips that go by where the moons are have `moon_guess` false. Their path starts or ends at the moon and goes past the others, and the event there has
`moon_dates`, the day of each flyby, which is empty without any. Once a trip with `moon_guess` false has come, leave out those where it is true. Without `may_wait` the ship
may still stay with its moon for up to one turn around the planet, which counts. Engines that take many turns around the planet to leave the moon give trips without
`moon_guess`. Those leave open where the moon is, and with `stop` false their speed at the moon takes it that the ship crosses its orbit at a right angle.

`stop` (default true) set to false lets the ship arrive at any speed, for an impact or a flyby probe. It starts matched to
its origin, or in orbit there, as usual. Nothing is spent at the end, so the `arrive` event has a `dv_km_s` of 0, and
`destination_orbit_km` has no effect. A trip to the Sun ends on coming within `sun_orbit_au` of it. Works with `within_days`
too. Each trip then also has `arrive_speed_km_s` and, where there is a surface to hit, `impact_speed_km_s`. With a weak engine, the earliest trip found may be one
that stops anyway; its `arrive` event holds the burn. Trips to a place never fly past that same place on the way. A backend that has this puts `"no_stop": true` in the catalog, and the page hides the
option without it. The Rattle backend has it and the Python one doesn't.

To ask for the least delta-v instead of the earliest arrival, send `within_days` in place of `dv_km_s`, and `flybys`
to allow them (default true):

```json
{"origin": "earth", "destination": "saturn", "date": "2026-12-26", "accel_g": 3, "within_days": 36525, "flybys": true}
```

The ship may wait, but has to arrive within that many days of the start. For no deadline, send `limits.any_days`: the
search then looks 300 years ahead, or all of it for a star. `ship` doesn't apply. With `may_wait` false the ship leaves
on the start itself, with one burn to leave and one to arrive, and less than once around the Sun. Otherwise it could loiter
near its origin for next to nothing, and the date would hardly matter. For the same reason a burn at a
flyby may be `flyby_burn_km_s` at most (0.1 to 1000, default 1), no leg returns to the planet it left, and such a trip takes at most `flyby_patience` (1 to 4, default 2) times
as long as half an ellipse between the two orbits. The trip
with the lowest `dv_used_km_s` is best, and one without flybys comes first if there is one. The Rattle backend has this
and the Python one doesn't.

The reply is `application/x-ndjson`: one JSON object per line, sent as soon as it is known, so the
page can show a quick answer while a long search goes on.

| Line | Meaning |
|---|---|
| `{"trip": {...}}` | A trip was found. They come in any order; the earliest `arrive_day` is best, or with `within_days` the lowest `dv_used_km_s`. See `moon_guess` above for the exception |
| `{"done": true, "seconds": 3.1}` | Last line. No trip lines before it means none was found |
| `{"error": "..."}` | Last line, if the solve failed. Trips already sent still stand |

If the client closes the connection, the solve should stop.

The travel-time map (`times.html`) sends one of these requests for each ordered pair of bodies it plots, up to
five at a time: 90 to start with, and 462 for every body. Its
animation sends them again for each date. With flybys, its map of least delta-v first asks for every trip without them. Keeping recent replies in memory makes a
reload instant.

The launch window chart (`launch.html`) sends up to 4,800 of these with `may_wait` false, five at a time.

### Trip

| Field | Meaning |
|---|---|
| `kind` | `direct` (leaves on the date), `window` (waits, then direct; `full-thrust` when burns take over 3% of the trip), `midcourse` (extra burn on the way), `flyby` (which may also have burns on the way) |
| `via` | Flyby body ids in order. One may come up more than once |
| `model` | `full-thrust` (continuous thrust; relativity, except where a weak engine needs any number of burns), `impulsive` (instant burns), `estimate` (fast model only) |
| `limited_by` | `budget` or `acceleration` (for a `ship`, thrust) |
| `depart_day`, `arrive_day` | Days after the requested date |
| `center` | The planet that the trip stays around. Missing for trips around the Sun |
| `ship_days` | Trip length on the ship's clock |
| `dv_used_km_s`, `peak_speed_km_s` | Peak speed is relative to the Sun |
| `arrive_speed_km_s` | Only with `stop` false: speed relative to the destination on arrival, before its gravity adds to it |
| `impact_speed_km_s` | Only with `stop` false, and not at the Sun, stars or the lens focus: speed at the surface (the cloud tops of a giant), with its gravity |
| `sun_min_au`, `inside_sun_limit` | Closest approach to the Sun, and whether it breaks `sun_min_au` |
| `sun_turns` | Times round the Sun. The Python version doesn't send it |
| `events` | In time order, see below |
| `path` | `day`, `pos`, `speed_km_s`: one entry per point. `thrust`: one flag per segment, so one shorter |

A day may repeat in `path` where speed jumps, at an instant burn or a flyby.

Trips to or from a star are `direct` or `window`, and each burn points one way.

A `direct` or `window` trip in `full-thrust` has a `burn` too if it had to bend around the Sun.

Events have `type` (`depart`, `burn`, `flyby`, `arrive`), `body` (null for a burn in open space),
`day`, `dv_km_s`, `burn_days` and `altitude_km` (closest approach, flybys only). In `full-thrust`
trips the last burn ends on its `day` and the others start on theirs. A weak engine that never stops has one
burn, at the `depart` event, and a `dv_km_s` of 0 at `arrive`.
