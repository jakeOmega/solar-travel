// The strip under the travel-time map that animates it over a run of dates.
// It solves every date's trips, has series.js line the maps up, then plays them.
import { add, duration, getJSON } from "./common.js";
import { jumps, sequence, useLaterTrips } from "./series.js";

const $ = id => document.getElementById(id);
const DAY_MS = 86400000, MOST = 400;          // more maps than this would take too long to solve and fit
const LINGER = 4;                             // dates a jump stays marked on the map after it happens
const sayDate = date => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Dates from `start`, every `every` days for `span` days, that the solver covers. */
export function dateRun(start, span, every, last) {
  const out = [];
  for (let d = 0; d <= span; d += every) {
    const date = new Date(Date.parse(start) + d * DAY_MS).toISOString().slice(0, 10);
    if (date > last) break;
    out.push(date);
  }
  return out;
}

/**
 * page: {
 *   names, last (latest date), sunLimit (closest the solver flies to the Sun, in AU), parallel,
 *   now(): { q, ids, cost, days } or null while the page has no map to start from; q: solver settings,
 *     days(trip): the time a trip counts as,
 *   aim(trips): function (a, b) giving the time the map aims for,
 *   place(id, sky): real position,  solve(q, a, b, signal): { trip, error },
 *   show(film, t, newDate): draw the film at t (0 is the first date, 1.5 is between the second and third),
 *   close(): go back to the single map,  saved(): settings changed
 * }
 */
export function filmStrip(page) {
  let film = null, at = 0, shown = -1, playing = 0, work = null, kept = { ship: "", trips: new Map(), skies: new Map() };

  const settings = () => ({ span: +$("span").value, every: +$("every").value });
  function plan() {
    const now = page.now(), { span, every } = settings();
    return now && { ...now, dates: dateRun(now.q.date, span, every, page.last) };
  }
  function say(text) { $("film-status").textContent = text; }

  /** Offer to start, whenever nothing is running or shown. */
  function offer() {
    if (work || film) return;
    const p = plan(), n = p?.dates.length ?? 0;
    $("animate").disabled = !p || n < 2 || n > MOST;
    say(!p ? "" : n < 2 ? `The solver's dates end on ${sayDate(page.last)}.`
      : n > MOST ? `That is ${n} maps. Pick a longer step or a shorter span, for ${MOST} at most.` : `${n} maps to solve.`);
  }

  function reset() {
    work?.abort();
    work = null;
    pause();
    const had = film;
    film = null; shown = -1;
    $("film").className = "";
    $("film-jumps").replaceChildren();
    $("caption").replaceChildren();
    $("film-progress").hidden = true;
    if (had) page.close();
    offer();
  }

  // ---- solving ----

  async function make() {
    const p = plan();
    if (!p) return;
    reset();
    const mine = work = new AbortController(), signal = mine.signal, { date: _, ...ship } = p.q;
    if (kept.ship !== JSON.stringify(ship)) kept = { ship: JSON.stringify(ship), trips: new Map(), skies: new Map() };
    const store = kept, pairs = p.ids.flatMap(a => p.ids.filter(b => b !== a).map(b => [a, b]));
    const name = (date, a, b) => `${date} ${a}>${b}`;
    const jobs = p.dates.flatMap(date => pairs.filter(([a, b]) => !store.trips.has(name(date, a, b))).map(([a, b]) => [date, a, b]));
    $("film").className = "working";
    $("film-close").textContent = "Cancel";
    $("film-progress").hidden = false;
    const start = performance.now();
    let next = 0, solved = 0, enough = false;
    $("enough").onclick = () => { enough = true; };
    const whole = () => p.dates.filter(date => store.skies.has(date) && pairs.every(([a, b]) => store.trips.has(name(date, a, b))));
    const tell = () => {
      if (!jobs.length) return;
      const spent = (performance.now() - start) / 1000, left = spent * (jobs.length / solved - 1);
      $("film-progress").value = solved / jobs.length;
      const about = left > 90 ? `${Math.round(left / 60)} min` : `${Math.max(5, 5 * Math.round(left / 5))} s`;
      say(`Solving map ${Math.min(p.dates.length, 1 + p.dates.length - Math.ceil((jobs.length - solved) / pairs.length))} of ${p.dates.length}`
        + (spent > 3 && solved ? `, about ${about} left.` : "."));
    };
    const clock = setInterval(tell, 500);
    try {
      tell();
      const worker = async () => {
        while (next < jobs.length && !enough) {
          const [date, a, b] = jobs[next++], { trip, error } = await page.solve({ ...ship, date }, a, b, signal);
          store.trips.set(name(date, a, b), { error, trip: trip && Object.fromEntries(
            ["depart_day", "arrive_day", "kind", "model", "sun_min_au", "inside_sun_limit"].map(k => [k, trip[k]])) });
          solved++;
        }
      };
      const skies = async () => {
        for (const date of p.dates) if (!store.skies.has(date)) {
          store.skies.set(date, (await getJSON(`/api/ephemeris?date=${date}&days=1`, signal)).bodies);
        }
      };
      await Promise.all([skies(), ...Array.from({ length: page.parallel }, worker)]);
      const dates = whole();
      if (dates.length < 2) { work = null; $("film").className = ""; return offer(); }
      let trips = dates.map(date => ({ date, trips: new Map(pairs.map(([a, b]) => [`${a}>${b}`, store.trips.get(name(date, a, b))])) }));
      trips = p.q.may_wait ? useLaterTrips(trips) : trips.map(f => f.trips);
      const made = { ids: p.ids, dates, trips, skies: dates.map(d => store.skies.get(d)) };
      clearInterval(clock);
      if (!await fitAll(made, signal)) { work = null; $("film").className = ""; return say("Too few trips were found to draw these maps."); }
      work = null;
      open(made);
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) play();
    } catch (e) {
      if (signal.aborted) return;
      mine.abort();
      work = null;
      $("film").className = "";
      say(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then press Animate again." : `The solve failed: ${e.message}`);
    } finally {
      clearInterval(clock);
      // stopping aborts the requests still open, but never those of a newer run
      if (work === null || work === mine) $("film-progress").hidden = true;
    }
  }

  /**
   * Whether a trip seems to have waited for the Sun to get out of its way: it leaves late, then just clears it.
   * Only for budgets that make trips nearly straight; slower ones wait for launch windows.
   */
  const blocked = t => !!t && t.depart_day > 0 && t.sun_min_au < 1.1 * page.sunLimit;

  /** Lay out every date and find the jumps.  False if some date has no map. */
  async function fitAll(made, signal) {
    const { q, cost, days } = page.now(), n = made.dates.length;
    const maps = await sequence(made.ids, made.trips.map(page.aim), made.skies.map(sky => id => page.place(id, sky)), cost, async k => {
      $("film-progress").value = k / n;
      say(`Lining up map ${k + 1} of ${n}.`);
      await new Promise(done => setTimeout(done));
      signal.throwIfAborted();
    });
    if (maps.some(m => !m)) return false;
    made.maps = maps.map(m => m.map);
    made.rearranged = maps.flatMap((m, k) => (m.rearranged ? [k] : []));
    // sudden changes, the biggest first; of a pair's two directions only the bigger
    made.jumps = made.dates.slice(1).map(() => []);
    for (const pair of made.trips[0].keys()) {
      const [a, b] = pair.split(">");
      for (const j of jumps(made.trips.map(m => { const t = m.get(pair).trip; return t ? days(t) : null; }))) {
        const size = j.from == null || j.to == null ? Infinity : Math.abs(Math.log(j.to / j.from));
        const list = made.jumps[j.step], twin = list.findIndex(o => o.a === b && o.b === a);
        if (twin >= 0 && list[twin].size >= size) continue;
        if (twin >= 0) list.splice(twin, 1);
        const [before, after] = [made.trips[j.step], made.trips[j.step + 1]].map(m => m.get(pair).trip);
        list.push({ ...j, a, b, size, sun: q.dv_km_s > 1000 && blocked(before) !== blocked(after) });
      }
    }
    for (const list of made.jumps) list.sort((x, y) => y.size - x.size);
    return true;
  }

  // ---- showing ----

  const change = j => j.to == null ? "no trip any more" : j.from == null ? `now possible, ${duration(j.to)}` : `${duration(j.from)}, then ${duration(j.to)}`;

  function open(made) {
    film = made;
    $("film").className = "ready";
    $("film-close").textContent = "Close";
    $("film-progress").hidden = true;
    say("");
    $("scrub").max = film.dates.length - 1;
    marks();
    list();
    at = 0; shown = -1;
    put(0, true);
  }

  /** One mark per jump date under the slider, taller for a bigger jump. */
  function marks() {
    const box = $("film-marks"), steps = film.dates.length - 1;
    box.replaceChildren();
    film.jumps.forEach((found, k) => {
      if (!found.length) return;
      const mark = add(box, "i");
      mark.style.left = `${100 * (k + 0.5) / steps}%`;
      mark.style.height = `${Math.round(4 + 12 * Math.min(1, found[0].size / Math.LN2))}px`;     // full height: twice or half the time
    });
  }

  function list() {
    const box = $("film-jumps"), all = film.jumps.flat().sort((x, y) => y.size - x.size), top = all.slice(0, 12).sort((x, y) => x.step - y.step);
    box.replaceChildren();
    add(box, "h2", all.length > top.length ? `Biggest jumps in travel time, of ${all.length}` : "Jumps in travel time");
    if (!all.length) add(box, "p", "None. Every travel time changes smoothly over these dates.", "hint");
    for (const j of top) {
      const b = add(box, "button", `${page.names[j.a]} to ${page.names[j.b]}`);
      b.type = "button";
      add(b, "small", `${sayDate(film.dates[j.step + 1])}: ${change(j)}`);
      b.onclick = () => { pause(); put(j.step + 1); };
    }
    const sun = all.filter(j => j.sun).length;
    if (sun) add(box, "p", `In ${sun === all.length ? "all" : sun} of these the Sun seems to be in the way: the solver waits for a straight path past it. `
      + "A real ship could bend around it, so those jumps look bigger here than they need to be.", "warn");
    if (film.rearranged.length) add(box, "p", `The best layout itself changed on ${film.rearranged.length === 1 ? "one date" : `${film.rearranged.length} dates`} `
      + `(${film.rearranged.slice(0, 6).map(k => sayDate(film.dates[k])).join(", ")}${film.rearranged.length > 6 ? " and later" : ""}). `
      + "Bodies move more than their travel times do there, so those dates are not marked as jumps.", "hint");
  }

  /** The jumps marked at time t: each date's biggest, fading over the next few dates. */
  function marked(t) {
    const out = [];
    for (let k = Math.max(0, Math.floor(t - LINGER)); k < film.jumps.length && k < t; k++) {
      const j = film.jumps[k][0], fade = t <= k + 1 ? 1 : 1 - (t - k - 1) / LINGER;
      if (j && fade > 0) out.push({ ...j, fade });
    }
    return out;
  }

  function put(t, fresh) {
    at = Math.min(Math.max(t, 0), film.dates.length - 1);
    const k = Math.round(at), now = marked(at);
    $("scrub").value = at;
    $("scrub").setAttribute("aria-valuetext", sayDate(film.dates[k]));
    film.marked = now;
    if (k !== shown || fresh || now.length) {
      const box = $("caption");
      box.replaceChildren();
      add(box, "b", sayDate(film.dates[k]));
      const j = now.at(-1);
      if (j) add(box, "span", `${page.names[j.a]} to ${page.names[j.b]}: ${change(j)}`);
    }
    const newDate = k !== shown || fresh;
    shown = k;
    page.show(film, at, newDate);
  }

  function pause() {
    cancelAnimationFrame(playing);
    playing = 0;
    $("play").textContent = "Play";
  }
  function play() {
    if (at >= film.dates.length - 1) at = 0;
    $("play").textContent = "Pause";
    let last = null;
    const tick = time => {
      const t = at + (last == null ? 0 : Math.min(time - last, 100) / 1000 * +$("speed").value);
      last = time;
      playing = requestAnimationFrame(tick);
      put(t);
      if (at >= film.dates.length - 1) pause();
    };
    playing = requestAnimationFrame(tick);
  }

  for (const id of ["span", "every"]) $(id).addEventListener("change", () => { reset(); page.saved(); });
  $("animate").onclick = make;
  $("play").onclick = () => (playing ? pause() : play());
  $("scrub").addEventListener("input", () => { pause(); put(+$("scrub").value); });
  $("film-close").onclick = reset;

  return {
    offer, reset,
    /** Fit again after a change in how times count or errors weigh. */
    async refit() {
      if (!film) return;
      const made = film, was = at;
      pause();
      work?.abort();
      const mine = work = new AbortController();
      $("film-progress").hidden = false;
      try {
        if (!await fitAll(made, mine.signal)) return reset();
        open(made);
        put(was, true);
      } catch (e) { if (!mine.signal.aborted) throw e; }       // else a newer change took over
      finally { if (work === mine) { work = null; $("film-progress").hidden = true; } }
    },
  };
}
