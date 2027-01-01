// Canvas map: orbits, bodies at a moment, and the selected trip. Positions are ecliptic AU.
import { AU_KM, LIGHT_YEAR, distance, num } from "./common.js";
import { MoonSky } from "./moons.js";

const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const MOONS_FROM = 14;                           // px from its planet at which a moon appears
const TILT = 62 * Math.PI / 180;

/** The samples that hold a day, or the last ones before it, and the day counted from their start. */
function stretch(eph, id, day) {
  const late = eph.late?.findLast(l => l.from <= day);
  return late ? [late.bodies[id], day - late.from] : [eph.bodies[id], day];
}

export function bodyAt(eph, id, day) {
  if (id === "sun" || id === eph.center) return [0, 0, 0];
  if (eph.around?.bodies[id]) {                    // a moon, where everything else is around the Sun
    const a = bodyAt(eph, eph.around.center, day), b = bodyAt({ bodies: eph.around.bodies }, id, day);
    return a.map((x, k) => x + b[k]);
  }
  const far = eph.distant?.[id];
  if (far) return far.pos.map((x, k) => x + day * far.vel[k]);
  const [{ step, pos, vel }, since] = stretch(eph, id, day), t = Math.min(since, step * pos.length);
  const i = Math.max(0, Math.min(Math.floor(t / step), pos.length - 2));
  const s = t / step - i, q = 1 - s;
  const a = (1 + 2 * s) * q * q, b = s * q * q * step, c = s * s * (3 - 2 * s), d = s * s * (s - 1) * step;
  return [0, 1, 2].map(k => a * pos[i][k] + b * vel[i][k] + c * pos[i + 1][k] + d * vel[i + 1][k]);
}

/** Whether a body's place on a day is known, and not just where it was last. */
function known(eph, id, day) {
  if (eph.distant?.[id]) return true;
  const [{ step, pos }, since] = stretch(eph, id, day);
  return since <= step * pos.length;
}

// Index of the segment holding `day`, and how far along it is.
export function locate(days, day) {
  let lo = 0, hi = days.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (days[m] <= day) lo = m; else hi = m; }
  const span = days[hi] - days[lo];
  return [lo, span > 0 ? Math.min(1, Math.max(0, (day - days[lo]) / span)) : 0];
}

export class SkyMap {
  constructor(canvas) {
    this.canvas = canvas;
    this.view = { x: 0, y: 0, scale: 100 };
    this.tilted = false;
    this.touched = false;      // the person has moved the view since the last fit
    this.scene = null;
    this.moons = null;         // a MoonSky, on pages whose map can show moons
    new ResizeObserver(() => { if (this.touched) this.draw(); else this.fit(); }).observe(canvas);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
    this.listen();
  }

  flat(p) {                    // AU on the drawing plane, y up
    // around a planet, seen from above the orbits of its moons
    const axes = this.scene?.axes, [x, y, z] = axes ? axes.map(a => a[0] * p[0] + a[1] * p[1] + a[2] * p[2]) : p;
    return this.tilted ? [x, y * Math.cos(TILT) + z * Math.sin(TILT)] : [x, y];
  }
  px(p) {
    const [x, y] = this.flat(p), v = this.view;
    return [this.w / 2 + (x - v.x) * v.scale, this.h / 2 - (y - v.y) * v.scale];
  }

  /** The points a fitted view has to hold. */
  toFit(s) {
    if (s.trip) return [...s.trip.path.pos, bodyAt(s.eph, s.origin, 0), bodyAt(s.eph, s.destination, 0), [0, 0, 0]];
    return [[0, 0, 0], ...[s.origin, s.destination].flatMap(id => s.orbits[id] ?? [bodyAt(s.eph, id, 0)])];
  }

  /** The places beyond the planets that this page offers. */
  distant(s) { return Object.keys(s?.eph?.distant ?? {}).filter(id => s.names[id]); }

  fit() {
    cancelAnimationFrame(this.pulling);
    const s = this.scene;
    if (!s || !this.canvas.clientWidth) return;
    const pts = this.toFit(s).map(p => this.flat(p));
    const [x0, x1] = extent(pts, 0), [y0, y1] = extent(pts, 1);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const pad = Math.min(70, w * 0.13);
    this.view = {
      x: (x0 + x1) / 2, y: (y0 + y1) / 2,
      scale: Math.min((w - 2 * pad) / (x1 - x0 || 1), (h - 2 * 70) / (y1 - y0 || 1)),
    };
    this.touched = false;
    this.draw();
  }

  /** Starts at the inner planets and backs away until the whole trip is in view. */
  pullBack() {
    this.fit();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const end = this.view, near = 0.3 * Math.min(this.w, this.h) / 1.6, start = performance.now(), MS = 9000;
    if (!(end.scale < near)) return;
    const tick = now => {
      const f = Math.min(1, Math.max(0, now - start) / MS), scale = near * (end.scale / near) ** f;
      if (f >= 1) return this.fit();
      // the Sun moves steadily across the screen from the middle to where it ends up
      this.view = { x: end.x * end.scale * f / scale, y: end.y * end.scale * f / scale, scale };
      this.touched = true;
      this.draw();
      this.pulling = requestAnimationFrame(tick);
    };
    this.pulling = requestAnimationFrame(tick);
  }

  zoom(factor, cx = this.w / 2, cy = this.h / 2) {
    cancelAnimationFrame(this.pulling);
    const v = this.view, close = this.scene?.center, least = close ? 1e3 : this.distant(this.scene).length ? 1e-4 : 2, scale = Math.min(close ? 1e9 : this.moons ? 3e7 : 1e6, Math.max(least, v.scale * factor));
    const ax = (cx - this.w / 2), ay = -(cy - this.h / 2);
    v.x += ax / v.scale - ax / scale;
    v.y += ay / v.scale - ay / scale;
    v.scale = scale;
    this.touched = true;
    this.draw();
  }

  /** Lets the map show moons, if the backend has any, for scenes whose days count from this date. */
  showMoons(catalog, date) {
    if (!catalog.moons || this.moons?.date === date) return;
    this.moons = new MoonSky(catalog, date, () => this.draw());
    this.canvas.title = "Zoom in on a planet, or double-click it, to see its moons";
  }

  /** Zooms in on the planet at a point until its moons fill the map, or on the point itself. */
  visit(x, y) {
    const s = this.scene;
    if (!s) return;
    const near = this.moons && !s.center && s.eph ? [...this.moons.planets.keys()].map(id => ({ id, at: this.px(bodyAt(s.eph, id, s.day)) }))
      .map(p => ({ ...p, off: Math.hypot(p.at[0] - x, p.at[1] - y) })).filter(p => p.off < 24).sort((a, b) => a.off - b.off)[0] : null;
    if (!near) return this.zoom(2.5, x, y);
    cancelAnimationFrame(this.pulling);
    const wide = Math.max(...this.moons.of(near.id).map(m => m.from_planet_km)) / AU_KM, [cx, cy] = this.flat(bodyAt(s.eph, near.id, s.day));
    this.view = { x: cx, y: cy, scale: 0.42 * Math.min(this.w, this.h) / wide };
    this.touched = true;
    this.draw();
  }

  /** The planets that the map is zoomed in on far enough to tell them from their moons. */
  close(s) {
    if (!this.moons || s.center || !s.eph) return [];
    return [...this.moons.planets.keys()].filter(id => {
      const wide = Math.max(...this.moons.of(id).map(m => m.from_planet_km)) / AU_KM * this.view.scale;
      if (wide < MOONS_FROM || !known(s.eph, id, s.day)) return false;
      const [x, y] = this.px(bodyAt(s.eph, id, s.day));
      return x > -wide && x < this.w + wide && y > -wide && y < this.h + wide;
    });
  }

  /** Keeps a planet in place on the map as time goes on, while its moons are in view. */
  follow(s) {
    const day = s.day ?? 0, was = this.followed;
    if (was?.eph === s.eph && was.day !== day && this.touched) {
      const a = this.flat(bodyAt(s.eph, was.id, was.day)), b = this.flat(bodyAt(s.eph, was.id, day));
      this.view.x += b[0] - a[0]; this.view.y += b[1] - a[1];
    }
    const off = id => { const [x, y] = this.px(bodyAt(s.eph, id, day)); return Math.hypot(x - this.w / 2, y - this.h / 2); };
    const id = this.close(s).sort((a, b) => off(a) - off(b))[0];
    this.followed = id && { id, day, eph: s.eph };
  }

  /** The moons of a planet, to scale. */
  drawMoons(g, s, planet, ink, soft, orbit, bg) {
    const { scale } = this.view, home = bodyAt(s.eph, planet, s.day), now = this.moons.at(planet, s.day), ends = s.stops ?? [s.origin, s.destination];
    if (!now) return;
    const add = p => p.map((x, k) => x + home[k]), shown = this.moons.of(planet).filter(m => m.from_planet_km / AU_KM * scale >= MOONS_FROM);
    for (const m of shown) {
      const ring = Array.from({ length: 121 }, (_, i) => add(bodyAt(now, m.id, m.period_days * i / 120)));
      this.line(g, ring, ends.includes(m.id) ? soft : orbit, 1);
    }
    for (const m of shown) {
      const at = this.px(add(bodyAt(now, m.id, now.day))), main = ends.includes(m.id);
      this.dot(g, at, Math.max(main ? 4.5 : 3, m.radius_km / AU_KM * scale), main ? ink : soft);
      this.label(g, at, m.name, main ? ink : soft, bg, Math.max(8, m.radius_km / AU_KM * scale + 4));
    }
  }

  /**
   * A planet that the map is zoomed in on and a trip starts or ends at a moon of, if the trip goes by where the moons are.
   * Then the way from there, or past other moons, is drawn around the planet, like the orbits, and not along the planet's own way around the Sun.
   * Gives its points from `from` to `to`, where the ship is off the map, moved to where the planet is now.
   */
  passing(s, close) {
    const p = s.trip?.path, out = [];
    for (const e of s.trip?.events ?? []) {
      const planet = close.find(id => this.moons.of(id).some(m => m.id === e.body));
      if (!planet || !e.moon_dates) continue;
      const now = bodyAt(s.eph, planet, s.day), first = e.type === "depart", far = 1.2 * Math.hypot(this.w, this.h) / this.view.scale, last = p.day.length - 1;
      const at = i => { const home = bodyAt(s.eph, planet, p.day[i]); return p.pos[i].map((x, k) => x - home[k]); };
      const pts = [], step = first ? 1 : -1;
      let i = first ? 0 : last;
      for (; i >= 0 && i <= last; i += step) {
        const r = at(i);
        pts.push(r.map((x, k) => x + now[k]));
        if (Math.hypot(...r) > far && ((e.moon_dates.at(first ? -1 : 0) ?? e.day) - p.day[i]) * step < 0) break;
      }
      const end = Math.min(last, Math.max(0, i));
      out.push({ e, planet, pts: first ? pts : pts.reverse(), from: first ? 0 : end, to: first ? end : last });
    }
    return out;
  }

  /** The stretch of its orbit that a planet near the middle of the map is on, which is too coarse as part of the whole. */
  stretch(s, id) {
    const a = bodyAt(s.eph, id, s.day), b = bodyAt(s.eph, id, s.day + 0.5), pace = 2 * Math.hypot(...a.map((x, k) => b[k] - x));
    const days = 1.5 * Math.hypot(this.w, this.h) / this.view.scale / pace;
    return Array.from({ length: 41 }, (_, i) => bodyAt(s.eph, id, s.day + days * (i / 20 - 1)));
  }

  listen() {
    const c = this.canvas, held = new Map();
    c.addEventListener("wheel", e => {
      e.preventDefault();
      this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0016)), e.offsetX, e.offsetY);
    }, { passive: false });
    c.addEventListener("dblclick", e => this.visit(e.offsetX, e.offsetY));
    c.addEventListener("pointerdown", e => { c.setPointerCapture(e.pointerId); held.set(e.pointerId, [e.offsetX, e.offsetY]); });
    for (const n of ["pointerup", "pointercancel"]) c.addEventListener(n, e => held.delete(e.pointerId));
    c.addEventListener("pointermove", e => {
      const was = held.get(e.pointerId);
      if (!was) return;
      cancelAnimationFrame(this.pulling);
      const now = [e.offsetX, e.offsetY], share = 1 / held.size;
      this.view.x -= (now[0] - was[0]) * share / this.view.scale;
      this.view.y += (now[1] - was[1]) * share / this.view.scale;
      this.touched = true;
      held.set(e.pointerId, now);
      if (held.size === 2) {
        const other = [...held].find(([id]) => id !== e.pointerId)[1];
        const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.zoom(d(now, other) / (d(was, other) || 1), (now[0] + other[0]) / 2, (now[1] + other[1]) / 2);
      } else this.draw();
    });
  }

  draw() {
    const c = this.canvas, dpr = devicePixelRatio || 1;
    this.w = c.clientWidth; this.h = c.clientHeight;
    if (c.width !== Math.round(this.w * dpr) || c.height !== Math.round(this.h * dpr)) {
      c.width = Math.round(this.w * dpr); c.height = Math.round(this.h * dpr);
    }
    const g = c.getContext("2d"), s = this.scene;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!s) return;
    const ink = css("--ink"), soft = css("--soft"), orbit = css("--orbit"), bg = css("--bg");
    g.font = "13px " + getComputedStyle(document.body).fontFamily;
    g.lineJoin = g.lineCap = "round";
    const ends = s.stops ?? [s.origin, s.destination];
    s.sizes ??= Object.fromEntries(Object.entries(s.orbits).map(([id, ring]) => [id, Math.max(...ring.map(p => Math.hypot(...p)))]));
    const wide = id => !(s.sizes[id] * this.view.scale < 9);       // not lost in the Sun's dot
    this.follow(s);
    const close = this.close(s);
    const drawn = Object.keys(s.orbits).filter(id => (s.major.has(id) || ends.includes(id)) && wide(id));   // others would clutter
    this.labels = [];

    const shared = id => close.some(p => p !== id && s.orbits[p] === s.orbits[id]);      // a moon that has its own orbit to show here
    for (const id of drawn.filter(id => !shared(id))) {
      this.line(g, close.includes(id) ? this.stretch(s, id) : s.orbits[id], ends.includes(id) ? soft : orbit, ends.includes(id) ? 1.3 : 1);
    }
    const sun = this.px([0, 0, 0]);
    this.dot(g, sun, Math.max(6, (s.center?.radius ?? 0) * this.view.scale), css(s.center ? "--soft" : "--sun"));

    const passing = this.passing(s, close);
    if (s.trip) {
      const p = s.trip.path, held = i => passing.some(w => i >= w.from && i < w.to);
      for (const w of passing) this.line(g, w.pts, css("--coast"), 2);
      for (let i = 0; i < p.thrust.length;) {        // one stroke per run of burning or coasting
        if (held(i)) { i++; continue; }
        let j = i;
        while (j < p.thrust.length && p.thrust[j] === p.thrust[i] && !held(j)) j++;
        // null marks time spent at a body, which has its orbit drawn already
        if (p.thrust[i] !== null) this.line(g, p.pos.slice(i, j + 1), css(p.thrust[i] ? "--burn" : "--coast"), p.thrust[i] ? 5 : 2);
        i = j;
      }
      for (const w of passing) w.e.moon_dates.forEach((day, k) => {
        const i = Math.round(locate(p.day, day).reduce((a, b) => a + b)) - w.from, at = this.px(w.pts[i] ?? w.pts[0]);
        g.beginPath(); g.arc(...at, 4, 0, 7);
        g.fillStyle = bg; g.fill(); g.strokeStyle = css("--coast"); g.lineWidth = 2; g.stroke();
        this.label(g, at, `${k + 1}`, soft, bg, 8);
      });
      for (const e of s.trip.events) {               // where each event happens
        const way = passing.find(w => w.e === e), at = this.px(way ? way.pts.at(e.type === "depart" ? 0 : -1) : this.shipAt(e.day)), name = e.body ? s.names[e.body] : "";
        g.beginPath(); g.arc(...at, 7, 0, 7);
        g.fillStyle = bg; g.fill();
        g.strokeStyle = e.type === "flyby" ? css("--coast") : css("--burn"); g.lineWidth = 2; g.stroke();
        const text = e.label ?? { depart: `Leave ${name}`, arrive: `Reach ${name}`, flyby: `Pass ${name}`, burn: "Burn" }[e.type];
        this.label(g, at, text, ink, bg, 13);
      }
    }
    this.trails?.(g);                                // for pages that draw more than one trip
    for (const id of this.distant(s)) {
      const p = bodyAt(s.eph, id, s.day), at = this.px(p), main = ends.includes(id);
      if (Math.hypot(at[0] - sun[0], at[1] - sun[1]) < 9) continue;
      this.dot(g, at, main ? 5.5 : 4, css(id === "lens-focus" ? main ? "--ink" : "--soft" : "--sun"));
      this.label(g, at, `${s.names[id]}, ${distance(Math.hypot(...p))}`, main ? ink : soft, bg, 9);
    }
    for (const id of drawn) {
      if (s.orbits[id] === s.orbits[ends.find(e => e !== id && !s.major.has(e))] && !close.includes(id)) continue;      // its moon takes its place
      if (shared(id)) continue;
      if (s.eph && !known(s.eph, id, s.day)) continue;
      const at = this.px(s.eph ? bodyAt(s.eph, id, s.day) : s.orbits[id][0]);
      const main = ends.includes(id), size = close.includes(id) ? this.moons.radius.get(id) / AU_KM * this.view.scale : 0;
      this.dot(g, at, Math.max(main ? 5.5 : 4, size), main ? ink : soft);
      const planet = !close.includes(id) && drawn.find(p => p !== id && s.orbits[p] === s.orbits[id]), name = s.names[id].replace("the ", "");
      this.label(g, at, planet ? `${name} at ${s.names[planet]}` : name, main ? ink : soft, bg, Math.max(9, size + 4));
    }
    for (const id of close) this.drawMoons(g, s, id, ink, soft, orbit, bg);
    this.label(g, sun, s.center?.name ?? (wide("neptune") ? "Sun" : "Solar System"), ends.includes(s.center?.id) ? ink : soft, bg, Math.max(10, (s.center?.radius ?? 0) * this.view.scale + 4));
    if (s.trip) {
      const at = this.px(this.shipAt(s.day));
      g.beginPath();
      g.moveTo(at[0], at[1] - 9); g.lineTo(at[0] + 8, at[1] + 6); g.lineTo(at[0] - 8, at[1] + 6); g.closePath();
      g.fillStyle = ink; g.fill(); g.strokeStyle = bg; g.lineWidth = 2; g.stroke();
    }
    this.ruler(g, soft);
  }

  shipAt(day) {
    const { trip, eph, origin } = this.scene, p = trip.path, end = trip.events.at(day <= p.day[0] ? 0 : -1);
    if ((day <= p.day[0] || day >= p.day.at(-1)) && end.moon_dates && this.moons) {      // it stays with a moon
      const planet = [...this.moons.planets.keys()].find(id => this.moons.of(id).some(m => m.id === end.body)), now = this.moons.at(planet, day);
      if (now) { const home = bodyAt(eph, planet, day); return bodyAt(now, end.body, now.day).map((x, k) => x + home[k]); }
    }
    if (day <= p.day[0]) return origin === "sun" || origin === eph.center ? p.pos[0] : bodyAt(eph, origin, day);     // trips to and from the Sun end on an orbit around it
    const [i, f] = locate(p.day, day);
    return p.pos[i].map((v, k) => v + f * (p.pos[i + 1][k] - v));
  }

  line(g, pts, color, width) {
    g.beginPath();
    let last = null;
    for (const p of pts) {
      const q = this.px(p);
      if (!last) g.moveTo(...q);
      else if (this.view.scale < 2e4) g.lineTo(...q);
      else {                                       // the canvas loses precision far outside the view
        const part = clipped(last, q, -50, -50, this.w + 50, this.h + 50);
        if (part) { g.moveTo(...part[0]); g.lineTo(...part[1]); }
      }
      last = q;
    }
    g.strokeStyle = color; g.lineWidth = width; g.stroke();
  }
  dot(g, at, r, color) { g.beginPath(); g.arc(...at, r, 0, 7); g.fillStyle = color; g.fill(); }

  // Put a label at the first free spot around its point; leave it out when there is none.
  label(g, [x, y], text, color, bg, gap) {
    const w = g.measureText(text).width, h = 15;
    const spots = [[x + gap, y - h / 2], [x - gap - w, y - h / 2], [x - w / 2, y - gap - h], [x - w / 2, y + gap]];
    for (const [a, b] of spots) {
      const hit = this.labels.some(l => a < l[2] + 3 && a + w > l[0] - 3 && b < l[3] && b + h > l[1]);
      if (hit || a < 4 || a + w > this.w - 4 || b < 4 || b + h > this.h - 4) continue;
      this.labels.push([a, b, a + w, b + h]);
      g.textBaseline = "middle";
      g.globalAlpha = 0.85; g.fillStyle = bg; g.fillRect(a - 2, b, w + 4, h); g.globalAlpha = 1;
      g.fillStyle = color; g.fillText(text, a, b + h / 2);
      return;
    }
  }

  ruler(g, color) {
    const unit = 110 / this.view.scale > 0.1 * LIGHT_YEAR ? LIGHT_YEAR : 1, raw = 110 / this.view.scale / unit, ten = 10 ** Math.floor(Math.log10(raw));
    const au = [5, 2, 1].map(k => k * ten).find(k => k <= raw) * unit, w = au * this.view.scale, y = this.h - 18;
    g.strokeStyle = g.fillStyle = color; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(14, y - 4); g.lineTo(14, y); g.lineTo(14 + w, y); g.lineTo(14 + w, y - 4); g.stroke();
    g.textBaseline = "alphabetic";
    const km = au * 149.6;
    g.fillText(unit > 1 ? distance(au) : au >= 0.05 ? `${(+au.toPrecision(1)).toLocaleString("en")} AU` : km >= 1 ? `${+km.toPrecision(2)} million km` : `${num(+(km * 1e6).toPrecision(2))} km`, 14, y - 9);
  }
}

/** The part of a line from a to b inside a box, if any. */
function clipped(a, b, left, top, right, bottom) {
  let from = 0, to = 1;
  for (const [p, d, lo, hi] of [[a[0], b[0] - a[0], left, right], [a[1], b[1] - a[1], top, bottom]]) {
    if (!d) { if (p < lo || p > hi) return null; continue; }
    const t = [(lo - p) / d, (hi - p) / d].sort((x, y) => x - y);
    from = Math.max(from, t[0]); to = Math.min(to, t[1]);
  }
  return from < to ? [from, to].map(t => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]) : null;
}

/** What a scene needs besides when its sky is around a planet. */
export function around(catalog, eph, orbits) {
  const hub = catalog.bodies.find(b => b.id === eph.center);
  return hub && { center: { id: hub.id, name: hub.name, radius: hub.radius_km / AU_KM }, axes: across(orbits), major: new Set(Object.keys(orbits)) };
}

/** For a scene around a planet: two axes across the orbits of its moons, and the one they go around. */
function across(orbits) {
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => a.map(x => x / Math.hypot(...a));
  const pole = unit(Object.values(orbits).map(ring => unit(cross(ring[0], ring[Math.floor(ring.length / 4)]))).reduce((a, b) => a.map((x, k) => x + b[k])));
  const up = unit(cross(pole, Math.abs(pole[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [cross(up, pole), up, pole];
}

function extent(pts, k) {
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { if (p[k] < lo) lo = p[k]; if (p[k] > hi) hi = p[k]; }
  return [lo, hi];
}
