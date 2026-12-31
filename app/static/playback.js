// The Play button on every page that has one, with the speed menu and slow-down checkbox beside it.
import { add } from "./common.js";

const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4];
const SLOWEST = 1 / 5;                         // pace right at a moment
const NEAR_MS = 500, NEAR_SHARE = 0.04;        // a moment slows this much of the playback on each side of it, at most
const ALL_SHARE = 0.4;                         // and all moments together this share, or many would slow everything
const LONGEST_FRAME = 250;                     // ms; after a longer gap, such as a hidden tab, playback resumes where it was

/** The pace, from SLOWEST to 1, at each place in a playback of `length` ms with these moments (in ms) in it. */
export function pacing(moments, length) {
  const apart = [];                            // an engine that starts and stops at once is one moment
  for (const m of [...moments].sort((a, b) => a - b)) if (!(m - apart.at(-1) < 0.005 * length)) apart.push(m);
  const reach = Math.min(NEAR_MS, NEAR_SHARE * length, ALL_SHARE / 2 * length / apart.length);
  const pace = at => {
    const away = Math.min(...apart.map(m => Math.abs(m - at))) / reach;
    if (away >= 1) return 1;                   // also with no moments at all
    // fully slow over the nearer half, then back to normal without a jolt
    return SLOWEST + (1 - SLOWEST) * (away <= 0.5 ? 0 : (1 + Math.cos(2 * Math.PI * away)) / 2);
  };
  return { reach, pace };
}

/** Where a playback at `at` gets to in `ms` of real time.  Goes in small steps, so as not to jump over a moment. */
export function advance(at, ms, length, { reach, pace }) {
  while (ms > 0 && at < length) {
    const rate = pace(at), step = Math.min(ms, reach / 10 / rate);
    at += step * rate;
    ms -= step;
  }
  return Math.min(at, length);
}

/**
 * What is worth watching in a trip, as days: its events, the engine starting or stopping, and a close pass of the Sun.
 */
export function momentsOf({ events, path }) {
  const days = events.map(e => e.day), { day, pos, thrust } = path;
  thrust?.forEach((on, i) => { if (i && on !== thrust[i - 1]) days.push(day[i]); });
  const r = pos.map(p => Math.hypot(...p)), closest = r.reduce((best, x, i) => x < r[best] ? i : best, 0);
  if (r[closest] < 0.5 * Math.min(r[0], r.at(-1))) days.push(day[closest]);
  return days;
}

/**
 * Runs the Play button.  The page lays its playback out in ms at normal speed:
 *   length(): the whole of it, 0 while there is nothing to play,  at(): where it is now,  go(ms): show that place,
 *   moments(): places to slow down at, and `near`: what they are,
 *   start(): where to begin again after the end, normally 0,  paused(): the button stopped it
 */
export function player({ button, near, length, at, go, moments, start = () => 0, paused }) {
  const box = document.createElement("span");
  box.className = "pace playing";
  const label = add(box, "label", "Speed "), speed = add(label, "select");
  for (const s of SPEEDS) speed.append(new Option(`${s}×`, s, s === 1, s === 1));
  const check = add(box, "label"), slow = add(check, "input");
  slow.type = "checkbox";
  slow.checked = true;
  const words = add(check, "span"), about = what => { words.textContent = `Slow down near ${what}`; };
  about(near);
  button.after(box);

  let frame = 0;
  const now = () => pacing(slow.checked ? moments() : [], length());
  function stop() { cancelAnimationFrame(frame); frame = 0; button.textContent = "Play"; }
  function play() {
    if (!length()) return;
    if (at() >= length() * 0.9999) go(start());
    let last = performance.now();
    button.textContent = "Pause";
    const tick = time => {
      const end = length(), next = advance(at(), Math.min(LONGEST_FRAME, Math.max(0, time - last)) * speed.value, end, now());
      last = time;
      if (next >= end) stop(); else frame = requestAnimationFrame(tick);
      go(next);
    };
    frame = requestAnimationFrame(tick);
  }
  button.onclick = () => { if (frame) { stop(); paused?.(); } else play(); };
  return {
    play, stop,
    /** Every frame of a playback from the start, `ms` apart in real time, at the speed set now: places in it. */
    frames(ms) {
      const end = length(), pace = now(), out = [0];
      while (out.at(-1) < end) out.push(advance(out.at(-1), ms * speed.value, end, pace));
      return out;
    },
    /** Says what the moments are, where that changes. */
    about,
    get playing() { return !!frame; },
    /** How many times normal speed it runs at right now. */
    get rate() { return speed.value * now().pace(at()); },
  };
}
