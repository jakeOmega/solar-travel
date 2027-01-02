// The strip under the travel-time map that animates it over a run of dates.
// It solves every date's trips, has series.js line the maps up, then plays them.
import { add, getJSON, startOf } from "./common.js";
import { player } from "./playback.js";
import { record } from "./record.js";
import { jumps, sequence, shareTrips, useLaterTrips } from "./series.js";

const $ = id => document.getElementById(id);
const DAY_MS = 86400000, MOST = 400;          // more maps than this would take too long to solve and fit
const LINGER = 4;                             // dates a jump stays marked on the map after it happens
const sayDate = date => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Lets the page draw before going on.  Timers would wait up to a minute each while the tab is hidden, but messages don't. */
const breathe = () => new Promise(done => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(0);
});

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
 *   names, last (latest date), parallel,
 *   now(): { q, ids, cost, exact, size } or null while the page has no map to start from; q: solver settings,
 *     exact: see problem() in fit.js,  size(trip, a, b): what a trip from a to b counts as on the map, a time or a delta-v, or null,
 *   windows(film): { title, none, list: [{ id, k, size, count, note }] }, each body's cheapest launch window, date k of `count` found,
 *     or null where dates don't matter that way; the strip then marks jumps,
 *   say(size): that in words,  what(): what sizes are,
 *   kindOf(q, a, b): text that differs where q asks for another kind of trip from a to b,  pace(q, n): words on how long n maps take,
 *   title(): what the animation shows, for a file of it,  scale(): what the map's rings are,
 *   aim(trips): function (a, b) giving the size the map aims for,
 *   place(id, sky): real position,  solve(q, a, b, signal): { trip, error },
 *   recall([[q, a, b]]): the same for each one solved before the page was loaded, else undefined,
 *   openWindow(w): show the trip of a launch window, whose date is in view,
 *   begin(), ended(): this is about to solve, or was closed or cancelled,
 *   show(film, t, newDate): draw the film at t (0 is the first date, 1.5 is between the second and third),
 *   close(): go back to the single map,  saved(): settings changed
 * }
 */
export function filmStrip(page) {
  let film = null, at = 0, shown = -1, work = null, awake = null, saving = null, kept = { ship: "", trips: new Map(), skies: new Map() };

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
      : n > MOST ? `That is ${n} maps. Pick a longer step or a shorter span, for ${MOST} at most.` : `${n} maps to solve.${page.pace(p.q, n)}`);
  }

  function reset() {
    work?.abort();
    work = null;
    stopSaving();
    awake?.release().catch(() => {});
    awake = null;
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
    page.begin();
    const mine = work = new AbortController(), signal = mine.signal, { date: _, ...ship } = p.q;
    if (kept.ship !== JSON.stringify(ship)) kept = { ship: JSON.stringify(ship), trips: new Map(), skies: new Map() };
    const store = kept, pairs = p.ids.flatMap(a => p.ids.filter(b => b !== a).map(b => [a, b]));
    const name = (date, a, b) => `${date} ${a}>${b} ${page.kindOf(ship, a, b)}`;
    $("film").className = "working";
    $("film-close").textContent = "Cancel";
    $("film-progress").hidden = false;
    // a phone that goes to sleep stops the work
    navigator.wakeLock?.request("screen").then(lock => { if (work === mine) awake = lock; else lock.release(); }, () => {});
    const keep = (date, a, b, { trip, error }) => store.trips.set(name(date, a, b), { error, trip: trip && Object.fromEntries(
      ["depart_day", "arrive_day", "kind", "via", "model", "inside_sun_limit", "dv_used_km_s", "arrive_speed_km_s"].map(k => [k, trip[k]])) });
    const missing = () => p.dates.flatMap(date => pairs.filter(([a, b]) => !store.trips.has(name(date, a, b))).map(([a, b]) => [date, a, b]));
    let jobs = missing();
    const before = await page.recall(jobs.map(([date, a, b]) => [{ ...ship, date }, a, b]));
    if (signal.aborted) return;
    jobs.forEach((job, i) => { if (before[i]) keep(...job, before[i]); });
    jobs = missing();
    const start = performance.now();
    let next = 0, solved = 0, enough = false;
    $("enough").onclick = () => { enough = true; };
    const whole = () => p.dates.filter(date => store.skies.has(date) && pairs.every(([a, b]) => store.trips.has(name(date, a, b))));
    const tell = () => {
      if (!jobs.length) return;
      const spent = (performance.now() - start) / 1000, left = spent * (jobs.length / solved - 1);
      $("film-progress").value = solved / jobs.length;
      const about = left > 5400 ? `${(left / 3600).toFixed(1)} hours` : left > 90 ? `${Math.round(left / 60)} min` : `${Math.max(5, 5 * Math.round(left / 5))} s`;
      say(`Solving map ${Math.min(p.dates.length, 1 + p.dates.length - Math.ceil((jobs.length - solved) / pairs.length))} of ${p.dates.length}`
        + (spent > 3 && solved ? `, about ${about} left.` : "."));
    };
    const clock = setInterval(tell, 500);
    try {
      tell();
      const worker = async () => {
        while (next < jobs.length && !enough) {
          const [date, a, b] = jobs[next++];
          keep(date, a, b, await page.solve({ ...ship, date }, a, b, signal));
          solved++;
        }
      };
      const skies = async () => {
        for (const date of p.dates) if (!store.skies.has(date)) {
          store.skies.set(date, startOf(await getJSON(`/api/ephemeris?date=${date}&days=1`, signal)));
        }
      };
      await Promise.all([skies(), ...Array.from({ length: page.parallel }, worker)]);
      const dates = whole();
      if (dates.length < 2) { work = null; $("film").className = ""; return offer(); }
      let trips = dates.map(date => ({ date, trips: new Map(pairs.map(([a, b]) => [`${a}>${b}`, store.trips.get(name(date, a, b))])) }));
      trips = p.q.may_wait === false ? trips.map(f => f.trips) : p.q.within_days ? shareTrips(trips, p.q.within_days) : useLaterTrips(trips);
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

  /** Lay out every date and find the jumps.  False if some date has no map. */
  async function fitAll(made, signal) {
    const { cost, exact, size: sizeOf } = page.now(), n = made.dates.length;
    const maps = await sequence(made.ids, made.trips.map(page.aim), made.skies.map(sky => id => page.place(id, sky)), cost, async k => {
      $("film-progress").value = k / n;
      say(`Lining up map ${k + 1} of ${n}.`);
      await breathe();
      signal.throwIfAborted();
    }, exact);
    if (maps.some(m => !m)) return false;
    made.maps = maps.map(m => m.map);
    made.rearranged = maps.flatMap((m, k) => (m.rearranged ? [k] : []));
    // sudden changes, the biggest first; of a pair's two directions only the bigger
    made.jumps = made.dates.slice(1).map(() => []);
    // delta-v for leaving on the date itself rises and falls steeply all the time, so there windows say more
    made.windows = page.windows(made);
    if (!made.windows) for (const pair of made.trips[0].keys()) {
      const [a, b] = pair.split(">");
      for (const j of jumps(made.trips.map(m => { const t = m.get(pair).trip; return t ? sizeOf(t, a, b) : null; }))) {
        const size = j.from == null || j.to == null ? Infinity : Math.abs(Math.log(j.to / j.from));
        const list = made.jumps[j.step], twin = list.findIndex(o => o.a === b && o.b === a);
        if (twin >= 0 && list[twin].size >= size) continue;
        if (twin >= 0) list.splice(twin, 1);
        list.push({ ...j, a, b, size });
      }
    }
    for (const list of made.jumps) list.sort((x, y) => y.size - x.size);
    return true;
  }

  // ---- showing ----

  const change = j => j.to == null ? "no trip any more" : j.from == null ? `now possible, ${page.say(j.to)}` : `${page.say(j.from)}, then ${page.say(j.to)}`;

  function open(made) {
    film = made;
    playback.about(film.windows ? "windows" : "jumps");
    $("film").className = film.windows ? "ready windows" : "ready";
    $("film-close").textContent = "Close";
    $("film-progress").hidden = true;
    say("");
    awake?.release().catch(() => {});
    awake = null;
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
    for (const w of film.windows?.list ?? []) {
      const mark = add(box, "i", null, "window");
      mark.style.left = `${100 * w.k / steps}%`;
    }
    film.jumps.forEach((found, k) => {
      if (!found.length) return;
      const mark = add(box, "i");
      mark.style.left = `${100 * (k + 0.5) / steps}%`;
      mark.style.height = `${Math.round(4 + 12 * Math.min(1, found[0].size / Math.LN2))}px`;     // full height: twice or half the time
    });
  }

  const biggest = () => film.jumps.flat().sort((x, y) => y.size - x.size).slice(0, 12);
  function list() {
    const box = $("film-jumps"), count = film.jumps.flat().length, top = biggest().sort((x, y) => x.step - y.step);
    box.replaceChildren();
    if (film.windows) listWindows(box);
    else {
      add(box, "h2", count > top.length ? `Biggest jumps in ${page.what()}, of ${count}` : `Jumps in ${page.what()}`);
      if (!count) add(box, "p", `None. Every ${page.what()} changes smoothly over these dates.`, "hint");
      for (const j of top) {
        const b = add(box, "button", `${page.names[j.a]} to ${page.names[j.b]}`);
        b.type = "button";
        add(b, "small", `${sayDate(film.dates[j.step + 1])}: ${change(j)}`);
        b.onclick = () => { pause(); put(j.step + 1); };
      }
    }
    if (film.rearranged.length) add(box, "p", `The best layout itself changed on ${film.rearranged.length === 1 ? "one date" : `${film.rearranged.length} dates`} `
      + `(${film.rearranged.slice(0, 6).map(k => sayDate(film.dates[k])).join(", ")}${film.rearranged.length > 6 ? " and later" : ""}). `
      + `Bodies move more there than their ${page.what()} changes${film.windows ? "." : ", so those dates are not marked as jumps."}`, "hint");
  }
  /** Each body's cheapest date. */
  function listWindows(box) {
    const { title, none, list } = film.windows;
    add(box, "h2", title);
    if (!list.length) add(box, "p", none, "hint");
    for (const w of list) {
      const row = add(box, "div", null, "launch"), b = add(row, "button", page.names[w.id]), go = add(row, "button", "Route");
      b.type = go.type = "button";
      go.setAttribute("aria-label", `Show the route of ${page.names[w.id]}'s window`);
      go.onclick = () => { pause(); put(w.k, true); page.openWindow(w); };
      add(b, "small", `${sayDate(film.dates[w.k])}: ${page.say(w.size)}${w.count > 1 ? `, best of ${w.count} windows` : ""}${w.note ? `. ${w.note}` : ""}`);
      b.onclick = () => { pause(); put(w.k); };
    }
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

  /** The windows open around date k. */
  const near = k => (film.windows?.list ?? []).filter(w => Math.abs(w.k - k) <= 1);
  const windowText = w => `${page.names[w.id]} window, ${page.say(w.size)}`;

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
      for (const w of near(k)) add(box, "span", windowText(w), "window");
      if (j) add(box, "span", `${page.names[j.a]} to ${page.names[j.b]}: ${change(j)}`);
    }
    const newDate = k !== shown || fresh;
    shown = k;
    page.show(film, at, newDate);
  }

  const MAP_MS = 200;                          // each map's time on screen at normal speed
  const last = () => film.dates.length - 1;
  const playback = player({
    button: $("play"), near: "jumps",
    length: () => film ? last() * MAP_MS : 0,
    at: () => at * MAP_MS, go: ms => put(ms / MAP_MS),
    moments: () => film.windows ? film.windows.list.map(w => w.k * MAP_MS) : biggest().map(j => (j.step + 0.5) * MAP_MS),
  });
  const { play, stop: pause } = playback;

  // ---- saving ----

  let link = null;                             // the finished file's address
  function stopSaving() {
    saving?.abort();
    saving = null;
    if (link) URL.revokeObjectURL(link);
    link = null;
    $("saved").replaceChildren();
    $("saved").hidden = true;
    $("save").disabled = false;
  }
  $("save").onclick = async () => {
    stopSaving();
    pause();
    const mine = saving = new AbortController(), was = at, box = $("saved");
    // long ones get fewer frames a second
    const ms = playback.frames(50).length > 500 ? 100 : 50, places = playback.frames(ms);
    $("save").disabled = true;
    box.hidden = false;
    const text = add(box, "span", "Drawing the GIF."), stop = add(box, "button", "Cancel");
    stop.type = "button";
    stop.onclick = () => { stopSaving(); put(was, true); };
    try {
      const blob = await record({
        svg: $("plane"), signal: mine.signal,
        times: places.map((p, i) => ({ at: p / MAP_MS, ms: i === places.length - 1 ? 1500 : ms })),
        show(t) {
          put(t);
          const k = Math.round(at), notes = near(k).map(w => ({ text: windowText(w), color: "--coast" })), j = film.marked.at(-1);
          if (j) notes.push({ text: `${page.names[j.a]} to ${page.names[j.b]}: ${change(j)}`, color: "--jump" });
          return { date: sayDate(film.dates[k]), notes, title: page.title(), scale: page.scale() };
        },
        tell: share => { text.textContent = `Drawing the GIF: ${Math.round(100 * share)}%.`; },
      });
      const file = `solar-system-map-${film.dates[0]}.gif`;
      link = URL.createObjectURL(blob);
      box.replaceChildren();
      const image = add(box, "img");
      image.src = link;
      image.alt = "The animation as a GIF";
      const words = add(box, "p", `${(blob.size / 1e6).toFixed(1)} MB. `), save = add(box, "a", "Save the file");
      save.href = link;
      save.download = file;
      // where pages may not download by themselves, the frame around this one does it
      if (window.saveFile) save.onclick = async e => {
        e.preventDefault();
        try { await window.saveFile(file, blob); words.textContent = "Saved. "; }
        catch (e) { words.textContent = e?.code === "declined" ? "Not saved. " : "Saving isn't possible here. Try a right click or a long press on the picture. "; }
      };
      const close = add(box, "button", "Close");
      close.type = "button";
      close.onclick = stopSaving;
      put(was, true);
      $("save").disabled = false;
      saving = null;
    } catch (e) {
      if (mine.signal.aborted) return;
      stopSaving();
      say(`Saving failed: ${e.message}`);
    }
  };

  for (const id of ["span", "every"]) $(id).addEventListener("change", () => { reset(); page.saved(); page.ended(); });
  $("animate").onclick = make;
  $("scrub").addEventListener("input", () => { pause(); put(+$("scrub").value); });
  $("film-close").onclick = () => { reset(); page.ended(); };

  return {
    offer, reset, pause,
    /** The chosen body changed, and launch windows are for that one. */
    recenter() {
      if (!film?.windows) return;
      film.windows = page.windows(film);
      marks(); list();
    },
    /** Fit again after a change in how times count or errors weigh. */
    async refit() {
      if (!film) return;
      const made = film, was = at, { playing } = playback;
      stopSaving();
      pause();
      work?.abort();
      const mine = work = new AbortController();
      $("film-progress").hidden = false;
      try {
        if (!await fitAll(made, mine.signal)) return reset();
        open(made);
        put(was, true);
        if (playing) play();
      } catch (e) { if (!mine.signal.aborted) throw e; }       // else a newer change took over
      finally { if (work === mine) { work = null; $("film-progress").hidden = true; } }
    },
  };
}
