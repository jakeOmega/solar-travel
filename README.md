# solar-travel

Plans trips between bodies in the Solar System, from a date and a ship: either a delta-v budget and
an acceleration limit, or an engine (your own or one of 38 real, proposed and fictional drives) and its
propellant. It covers the planets, nine dwarf planets and likely candidates, four asteroids, the Sun's
gravity lens focus at 550 AU, and six nearby stars.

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

### Web version

`web/` builds the app as plain files that run in the visitor's browser, with no server. That is how it is shared as a
claude.ai artifact. See [web/README.md](web/README.md).

### Python version

The solver was first written in Python, and that version stays as the reference. It gives the same
trips, more slowly, except that it tries at most two flybys. It needs Python 3.10 or later, and the install includes JPL's DE440 positions, about
120 MB.

    python3 -m venv .venv
    .venv/bin/python -m pip install -r app/requirements.txt
    .venv/bin/python app/server.py

- **Ubuntu or Debian:** if the first line fails, run `sudo apt install python3-venv` and repeat it.
- **WSL with a Windows browser:** add `--host 0.0.0.0` to the last line.
- **Windows without WSL:** use `py` for `python3`, and `.venv\Scripts\python` for `.venv/bin/python`.

## Flybys

On small budgets the planner looks for routes past other planets. It tries any number of flybys in any order,
including several of the same planet, with burns on the way where they help. `backend/src/flybys.rs`
explains how.

- Seeing these routes can take a few seconds. Simpler trips show up first.
- The search looks at dates some days apart and then refines the best routes. It can still miss a better one, most
  of all when a budget is only just enough.
- A ship may burn close to a planet it passes, where a burn does the most good. It gets no such bonus at the planet
  it leaves until it has been to another, because leaving is counted from outside that planet's gravity.

## Moons

The planner and the drive race also take 21 moons: Earth's, both of Mars, and the larger ones of Jupiter, Saturn, Uranus, Neptune and
Pluto. They need the Rattle backend or the web version.

- **Around one planet**, such as Io to Callisto or Earth to the Moon, the map centers on the planet and the whole trip is solved
  around it, with waiting, extra burns and flybys of its other moons. Only the planet pulls on the ship on the way. The Sun's pull is left out, and a moon's counts only for a flyby or an orbit around it.
- **Between a planet and its moon**, the trip starts or ends in an orbit around the planet, at the altitude you set.
- **To or from anywhere else**, such as Io to Earth, the trip includes the climb out of the planet's gravity from the moon's distance, or the slowing down
  there. It starts or ends where the moon is on the day, so the ship may wait until the moon heads the right way, and that counts. Even with
  waiting turned off it may stay with its moon for up to one turn around the planet. Engines so weak that they wind out over many turns can start anywhere on the
  orbit, so for those the moon's place is left open, and the map shows the moon at its planet.
- **Flybys on the way out**: on such trips from or to a moon of Jupiter, Saturn or Uranus, the ship may pass other moons, and come back
  to its own, to get out of the planet's gravity or into it for less. Io to Earth on 20 km/s takes 538 days that way in 2027, not 923. The trip log
  names the moons and the dates. Zoom in on the planet on the map to see the path past them.
- **How it finds those**: a first answer takes it that each moon is in the right place in time (`backend/src/hops.rs`). Then the solver finds
  a way out or in with the moons where they are, in the direction the trip needs (`backend/src/meet.rs`), and fits the trip to
  it (`backend/src/dated.rs`), usually within 3 seconds. If it finds none, the page says so.
- Trips end matched to the moon's motion, outside its own gravity. **Count leaving and entering orbits** adds an orbit around the moon.
- Moons are within about a degree of where they really are, from 1950 to 2135. Their orbits are ellipses that turn and swing,
  fitted to published theories by `prototype/moons.py`.
- Engines that are weak next to the planet's pull wind from one orbit to the other over many turns. Turning into the plane
  of a tilted orbit is counted between moons, but not for a planet's own orbit.
- **On any trip's map**, zoom in on a planet or double-click it to see its moons where they are on the date, with orbits and sizes to scale.
  The map then stays with the planet as time goes on. This works in the planner, the race, the grand tour and the launch windows.
- Trips in the travel-time maps, launch windows and the grand tour don't go to moons.

## To the stars

The planner, the drive race and the travel-time map also offer places far beyond the planets. The travel-time map leaves
them unticked, because they push everything else together. The Python version doesn't have them.

- **Gravity lens focus:** 550 AU out, where the Sun's gravity brings light from a star behind it to a focus. It is
  placed opposite TRAPPIST-1, and the ship stops there.
- **Stars:** Alpha Centauri, Barnard's Star, Sirius, Epsilon Eridani, Tau Ceti and TRAPPIST-1, 4.3 to 41 light-years
  away. They move, and a ship has to match that motion: 143 km/s for Barnard's Star.
- **How far is that?** in the results sets the distance and the travel time against Neptune's, and **Zoom out from Earth**
  backs away from the inner planets until the whole trip is in view.
- Trips to stars are direct. Flybys are not searched, though on small budgets they could save centuries. Nor are trips over
  100,000 years. `backend/src/far.rs` explains the method.

## Playing a trip

Every page with a **Play** button has the same two controls beside it, and both can be changed while it plays.

- **Speed** runs from a tenth of normal speed to four times.
- **Slow down near…** drops to a fifth of the chosen speed around the moments worth watching: flybys, the engine
  starting or stopping, a close pass of the Sun, stops, arrivals or jumps, depending on the page. The more
  there are, the less time each gets, so a run takes at most about twice as long. `app/static/playback.js` does this.

## Onboard view

The strip under the map shows the trip from inside the ship, and follows the time slider and Play.
**Onboard** hides it.

- **Clocks:** both start when the ship leaves. Above about 10% of light speed they visibly drift apart. The
  readings include the ship's speed and the Sun's gravity, so on slow trips to the outer planets the
  ship's clock can end up slightly ahead of Earth's.
- **Message to Earth:** how long a radio message sent now takes to arrive. The answer has to catch up with
  the moving ship, and its wait is given in ship time.
- **Sun:** drawn next to a dashed ring, its size from Earth. Flying away at high speed makes the Sun wider,
  dimmer and redder than it would look to someone at rest there, and flying toward it does the opposite.

The page works this out from the trip's path (`app/static/onboard.js`), so a backend needs nothing extra.

## Arrive by a date

"Find" in the planner can look for the lowest delta-v, the lowest acceleration, or with an engine the
least propellant that arrives by the end of a date. The page does this by solving about 60 trips
(`app/static/arrive.js`), so a backend needs nothing extra. For the least delta-v or propellant it first asks the Rattle backend for the
trip with the lowest delta-v by that date, which can be a slow one with many flybys, and then looks for anything lower. Trips that only
guess where moons are don't count, unless there are no others. That takes seconds, longer on small budgets, or from half a minute to
many minutes with the Python version. Slow trips are not always solved to the best answer, so it checks a range of
values below each answer instead of only closing in on one.

## Compare with real missions

http://localhost:8000/missions.html sets eight real missions, from Pioneer 10 to Perseverance, beside the
solver's best trip from the same launch date.

- Most of them flew past their destination, but the solver's trips end by stopping. So the solver gets the
  real craft's leaving speed, its burns on the way and the speed it had left on arrival.
- The real paths are rebuilt from the dates at each body, not from tracking data. The page shows how flyby distances and
  speeds from that compare with published ones. `prototype/missions.py` does this and writes `app/static/mission-paths.js`.
- Most budgets allow no margin, so they test the solver hard. It matches or beats all eight, and finds Cassini's own
  route past Venus twice, Earth and Jupiter by itself. The Python version misses that one and Mariner 10's.
- The list fills in within seconds, or many minutes with the Python version.
- Dawn is left out: its rocket and its ion engine did very different jobs, and the planner's ships have one engine.

## Race drives side by side

http://localhost:8000/race.html sends up to six drives on the same trip and plays them together. Every ship
starts with the same payload and propellant, so the race compares engines. Change them ship by ship to compare whole designs.

- Finishing order counts from the date, so a ship that waits for a launch window loses that time.
- The clock normally speeds up as it goes. On a steady clock a fusion ship that takes days would be over in
  an instant next to a nuclear thermal one that takes years. "Steady" turns that off.

## See launch windows

http://localhost:8000/launch.html colors every departure date and delta-v budget by travel time, so windows
show up as they open and close. The first view takes a second or two, and all 4,800 trips about 45 seconds
on a four-core computer. The Python version takes hours to finish, though the coarse view comes sooner.

- Click a spot to see that trip, then open it in the planner. The line below the chart is the row under the
  pointer, and the best departure dates for the chosen budget are listed on the right.
- Each trip leaves on its date, direct or with one extra burn on the way. Flybys are not searched, though
  on small budgets they can win.
- The range of budgets and years is set to suit the route, until you type your own.
- A ship can leave fuel unused. Where the search did worse with a larger budget, the chart uses the trip for a
  smaller one, and says so when you click it.

## See what a ship can reach

http://localhost:8000/reach.html takes a ship, a starting body and a date, and finds the earliest arrival at
every other body. Slide or play through time to see which are within reach by then, on a map of where the
bodies really are.

- Each body has its own best trip from the start, waiting first if that arrives sooner. Click a body for its trip.
- The date stays put when you change the ship, so ships can be compared at the same moment.
- Distances from the Sun are squeezed so that Mercury and Eris fit on one map. **True scale** turns that off.
- The slider runs faster toward the end, because first arrivals can be days apart and last ones years apart.

## Take off and land

http://localhost:8000/surface.html works out the flight between the ground and a circular orbit, in either direction, for every
body that has both: 37 planets, dwarf planets, asteroids and moons. Give it an acceleration, or an engine and its propellant.
It shows the delta-v and where that goes, the path to scale, and the same ship at all the other bodies.

- **Taking off:** the ship burns until its path reaches up to the orbit, coasts there and burns again. The page tries many ways to
  steer and throttle and keeps the one that takes the least. It counts gravity, the speed the turning ground gives, and air drag. In air, the
  ship stays below a pressure you can set, and slow enough to need no heat shield.
- **Landing without air** is the same flight backward, for a ship that lands with empty tanks.
- **Landing through air** is a short burn out of orbit, a fall behind a heat shield without lift or parachutes, and a last burn that ends at
  the ground. An engine too weak to stop that fall in time brakes all the way from orbit.
- These are best cases. With a good chemical engine, Earth takes about 8.6 km/s, or 9.1 before the ground's 0.46 km/s. The page shows the [typical case](#best-and-typical-cases) next to them.
- **In the planner**, tick **Take off from Earth's surface** or **Land on Mars**, or whatever the two ends are. The trip then goes by way of the orbits it
  counts anyway. What the two flights need comes out of the ship's budget, and their time counts. Landing propellant is carried all the way.
  The ship's own engine has to lift it, so weak engines can't do this.
- **On the map by minimum delta-v**, tick **Take off from the surface**, **Land on the surface** or both. Distances then include those flights.
  The trips between the orbits stay the same, so nothing is solved again. Giant planets and the Sun keep their orbits.
- The pages do these sums themselves (`app/static/ascent.js`, `app/static/legs.js`), so a backend needs nothing extra beyond the sizes, masses and
  orbits in its catalog. The Python version doesn't send those, so it lacks this.
- Phobos, which has no lasting orbits, and the giant planets, which have no ground, are left out.

## Best and typical cases

The main numbers are best cases: perfect steering, no surprises and empty tanks at the end. The planner, the page for taking off and landing and the one for
vehicles also show a typical case. The map by minimum delta-v has a box that switches to it. `app/static/typical.js` holds the margins it adds to the delta-v:

| Part | Margin | Where it comes from |
|---|---|---|
| Taking off | 5% | Falcon 9, Zenit 2 and Antares 230 have 6.2, 6.4 and 3.2% more than the best case with their published payloads. Apollo's planners counted on 3.6% more at the Moon. Atlas V 401 and Delta IV Medium have 13 and 17%, for reasons that weren't found. |
| Landing on the engine all the way | 20% | Apollo's plan took 21% more than the best case ([NASA TN D-6846](https://ntrs.nasa.gov/citations/19720018205)) |
| Landing through air | 4%, and 30 s of hovering | Apollo's allowances for picking a spot and hovering. Not checked against a real landing. |
| Between orbits | 5% | A usual margin for course corrections and a reserve, not a measured one |

- For the soonest arrival, the planner solves the trip a second time with what the margins leave of the budget, and carries the reserve to the end.
  For the least delta-v or propellant it adds the margins to the best trip. A search for the lowest acceleration has no typical case.
- The maps by travel time, the race, the launch windows and the grand tour show best cases only. A 5% smaller budget gives about the typical case there.

## Build vehicles with stages

http://localhost:8000/vehicles.html puts vehicles together from up to eight stages, each with a drive from the list or your own engine. It needs
the Rattle backend or the web version.

- **Results:** delta-v, acceleration and burn time of each stage, whether the vehicle gets to orbit from any body with ground, and the most it can lift there.
- **Saving:** vehicles stay in the browser, separately for each address the app runs at. **Save all to a file** and **Open a file** move them between
  browsers, or to the web version. The address bar holds the whole vehicle too, launcher included, so a link shares it.
- **Launchers:** any vehicle can take another one to orbit. Pick it under **Gets to orbit**. The other one, with full tanks, has to weigh no more than
  the launcher's max payload, and starts its trip with all its propellant. The launcher can keep enough propellant to land again, which costs it payload.
  Only its last stage lands.
- **Landers:** a ship can carry another vehicle that lands while it stays in orbit. Pick it under **Lands with**. With full tanks it has to fit in the ship's
  max payload. **Landing and coming back** shows what the way down takes from any body's orbit, and whether the rest gets it back up. The stage that did the
  landing stays on the ground if those above it can fly home alone. The Apollo lunar module, an example, lands and returns the way it did.
- **Air-breathing engines:** a stage can have a second kind of engine next to its rocket, which pushes with the air around it and then rides along to orbit.
  Nuclear ones use no propellant and work in any air; jets that burn fuel need Earth's. The ship climbs on them, and the rocket starts when they get too weak
  (`breath` and `push` in `app/static/ascent.js`). Their thrust goes with the density of the air, grows at first with speed and ends at the speed that heats the air as much as the engine could.
  Flying fast in air heats the ship, and for engines good for more than a few km/s that is what holds it back. The page says so when it matters, and **Heat the ship can take** sets the limit.
  The pressure of the oncoming air limits it too: **Most air pressure at takeoff** is 35 kPa unless you change it. With enough of both, strong jets fling a ship out of the air so fast
  that a rocket far weaker than gravity has time to do the rest.
  The fusion and antimatter ones are made up.
  As a check, a ship with the masses and engines of the Skylon spaceplane lifts 10 t to 300 km here in the best case, where its designers said 15 t. Skylon would have flown on wings, and ships here climb
  without lift. Ships with such engines may take four times the heat from the air that others do, as they are built to fly fast in it. With the same limit they lift a quarter or so less. The engines aren't used for landing.
- **In the planner**, describe the ship by **Vehicle with stages**. Tick **Take off from Earth's surface** to start on the launcher, and **Land on** to use the lander. The trip log says where each
  stage is dropped. `surface.html` shows the flight itself.
- **How close it is:** to a 200 km orbit, a Falcon 9 with nothing recovered lifts 28.6 t in the best case and typically 24.4 t, where SpaceX says 22.8. An Atlas V 401
  without its fairing typically lifts 12.8 t, where its maker says 9.8. An upper stage weaker than gravity still gets to orbit if the first stage throws it high enough. Taking off and landing are worked out
  stage by stage (`app/static/vehicle.js`). Between orbits the solver flies one engine with the same total delta-v, first push and burn time as the stages,
  which makes little difference unless burns fill much of the trip and the stages are very unlike each other.
- Left out: boosters that burn beside another stage, lower stages that fly back, and thrust lost to air.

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
- **Exact distances to the selected body** draws every distance to the body in the middle at its true size and
  fits only the others, which then have larger errors. Click another body to make its distances the exact ones.

### Map by minimum delta-v

**Distances show** switches the map from travel time to the minimum delta-v between each two bodies, in km/s. "Minimum delta-v"
lets trips take as long as they like. "By a deadline" makes every trip arrive within some years of the date, and shorter
deadlines cost more.

- **Count leaving and entering orbits** works as described under [Trips from orbit to orbit](#trips-from-orbit-to-orbit), but takes any
  number of days in and out of the orbits for granted.
- **Take off from the surface** and **Land on the surface** add the flights between the ground and those orbits, described under
  [Take off and land](#take-off-and-land). A flat map fits worse then: nearby planets, such as Earth and Mars, are drawn too close together.
- With that off, trips start and end moving along with each body but far outside its gravity, as everywhere else in this app.
- With no deadline the search looks 300 years ahead, or 100,000 for stars. Star trips that slow are only roughly solved.
- With a deadline of 100 years, no low orbits and the ten bodies it starts with, half of the distances are within about 6% of the truth if flybys are off, and
  within 14% if they are on. Flybys make some far places cheaper to reach than near ones, which no flat map can show.
- Without flybys the map takes a few seconds. With them it takes about a minute and a half on a four-core computer, so
  the page draws the map without them first.
- Point at a body or a number in the table to see that trip's route and dates. Pick a number in the table, or the buttons that appear
  for a body, to open the route in the planner on top of the map, solved with the map's own rules. "Back to the map" returns to the
  map as it was, also to a paused animation. The list of launch windows has a button for each window's route.
- The search for flybys tries departures in the first five years for trips away from the Sun, and arrivals in the last five of
  40 years for trips toward it. A cheaper route may exist outside that. The Python version doesn't have this map.
- **Leave on the date itself** takes away the wait for a better date, so the map changes from day to day. Animated, it shows launch
  windows opening and closing, and lists the cheapest date for each body. Turn on exact distances to see them true to size, for trips from the
  selected body, to it, or the mean of both.
  - Each trip has one burn to leave and one to arrive, and goes less than once around the Sun. With more freedom a
    ship could leave on time and then loiter near its origin until the planets line up, for next to nothing.
  - Flybys are allowed if the box for them is ticked, but only for trips of the body in the middle, because they are slow to search. **Flybys for
    every pair of bodies** gives them to all: about two minutes a map on a four-core computer.
  - A burn at a flyby may be 1 km/s at most: a ship that burns hard at a planet it passes is really launching from there, later. That also rules out
    some cheaper routes, so a menu allows 2 km/s, 5 km/s or any size. Launch windows then show less.
  - It can't return straight to the planet it left, and the trip may take up to twice as long as a simple one, or 1.5 or 3 times.
  - Two years of maps take about 15 seconds without flybys and about four minutes with them on a four-core computer. The work goes on in a
    hidden tab. Phones may stop it when the screen locks or another app is open.
  - The browser keeps finished trips with flybys for 30 days, until the solver changes. So after a reload or a crash, **Animate** goes on from there.

### Animate it over dates

**Animate** under the map solves the same trips for a run of dates, from three months to 30 years, then
plays the maps in order. With ten bodies each date takes one to three seconds on a four-core computer at
100 km/s and up, and longer on smaller budgets. A year at one map every 10 days is 37 dates.

- The selected body stays in the middle. Each map is turned and mirrored around it to match the one
  before, so other bodies move only when travel times change. Click another body to center on that.
- A launch window that closes can lengthen a trip overnight. These jumps are marked in purple on the map
  and under the slider, and the biggest are listed on the right. A jump is a change of over 10% from one
  date to the next that is also at least five times what is usual for that trip.
- On budgets well above 1,000 km/s ships fly nearly straight. When the Sun is in the way they bend around it or
  wait, whichever arrives sooner, so a trip takes a little longer for a few dates.
- Several layouts can fit one date almost equally well. The animation picks the run of layouts that moves
  least, up to 15% worse than each date's best. If it still has to switch, the page says so
  separately, because no travel time jumped.
- A ship can wait for a later date's trip, so where the search missed one, the earlier dates use it too.
- **Save as GIF** writes the animation to a file, as the map is framed at that moment and at the speed chosen beside Play.

## Plan a grand tour

http://localhost:8000/tour.html takes a set of bodies, up to 10, with a stay at each, and finds the order that
finishes soonest. A tour ends when its last stay is over, or back at the start if you ask for that.

- **Budget for each leg** (the default): the ship refuels at every stop. The search compares every order, or
  rules it out because it can't be faster, supposing no leg is over 10% quicker than the quickest one seen for it. The seven other
  planets take a few seconds, and ten bodies about a minute. The Python version takes many times longer.
- **Budget for the whole tour:** the search also splits the budget between the legs. It improves the order and
  the split step by step, so a slightly faster tour may exist. With seven bodies this takes up to a minute or so.

The page does the search (`app/static/tour-search.js`), so a backend only has to solve single trips.

## What is here

| Folder | What it is |
|---|---|
| `backend/` | The solver and server, in Rattle |
| `app/` | The pages (`static/`), the interface between them and a backend, and the Python server |
| `web/` | The version without a server, for sharing |
| `prototype/` | The reference solver, in Python |

The pages reach the solver only through the interface in [app/API.md](app/API.md), so either
backend can serve them, or another one. To check one, start it and run
`BASE_URL=http://localhost:8000 .venv/bin/python app/test_app.py`.

## Tests

These need the Python version's setup. `backend/README.md` has the checks on the Rattle version.

    .venv/bin/python app/test_app.py
    node app/test_fit.mjs
    node app/test_arrive.mjs
    node app/test_ascent.mjs
    node app/test_vehicle.mjs
    node app/test_missions.mjs
    node app/test_series.mjs
    node app/test_gif.mjs
    node app/test_tour.mjs
    node app/test_onboard.mjs
    node app/test_course.mjs
    node app/test_windows.mjs
    node app/test_reach.mjs
    node app/test_playback.mjs
    .venv/bin/python -m pip install scipy
    .venv/bin/python prototype/test_solver.py

## Arriving without stopping

Trips normally end moving along with the destination. **Arrive at full speed, without stopping**, on every page but the grand tour and the
real missions, drops that, for impacts and flyby probes. It needs the Rattle backend or the web version.

- All the delta-v can go into getting there sooner, or on the map of minimum delta-v, the slowing down is left out of the cost.
- The speed past the destination is before its gravity counts. The speed if it hits is at the surface, or at the cloud tops of a
  giant planet, with its gravity and without any air.
- At the Sun the trip ends 0.1 AU out, which is as close as the planner goes.
- A very weak engine may get a trip that slows down anyway, when that is the soonest one the planner finds.
- **Count leaving orbit** still works, and only the origin's altitude matters.

## Trips from orbit to orbit

Trips normally start and end moving along with each body, far outside its gravity. **Count leaving and entering orbits**, on every
page but the real missions, starts and ends them in circular orbits instead. It needs the Rattle backend or the web version.

- They are low orbits unless you set an altitude: 200 to 300 km up at the rocky planets, just above the clouds at the giants, and
  outside the main rings at Saturn. Pages with many bodies take one altitude for all, and others body by body. An altitude for
  all that is too low or too far out for a body becomes the nearest one that works there.
- The ship burns along its path until it has the speed it needs (`backend/src/moor.rs`). A strong engine does that in one short
  burn, and gains from doing it deep in the body's gravity. A weak one spirals out over many turns, which costs more delta-v
  and can take months.
- From a high orbit, a strong ship may first drop close to the body and burn there. The time to fall counts.
- Turning into the orbit's plane is left out. Taking off and landing are too, except in the planner, which can [count them](#take-off-and-land). So are Saturn's rings, for altitudes you set.
- The real missions page leaves this out, because its figures for the missions are for speeds far from each planet.
