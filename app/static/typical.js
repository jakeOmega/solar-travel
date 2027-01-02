// What a real flight takes, next to the best case that the other files work out.
//
// The best case steers perfectly, meets no surprises and ends with empty tanks.  A typical one adds these shares of the delta-v.
//
// Taking off: 5%.  Falcon 9, Zenit 2 and Antares 230 have 6.2, 6.4 and 3.2% more delta-v with their published payloads than ascent.js finds they
//   need to the same orbits.  Apollo's planners counted on 1858 m/s for the Moon, 3.6% more than its 1793.
//   Atlas V 401 and Delta IV Medium have 13 and 17%, for reasons that weren't found.  Their upper stages start at about 0.3 g.
// Landing with the engine all the way: 20%.  Apollo's plan came to 2148 m/s from a 100 km orbit, 21% more than ascent.js finds, most of it for a
//   path that let the crew see the ground and pick a spot (NASA TN D-6846).
// Landing through air: 4% on both burns, and 30 s of hovering.  Apollo's allowances for picking a spot and hovering make 27 s of the Moon's
//   pull.  This is the least certain one, with no real landing to check it against.
// Between orbits: 5%, for course corrections and a reserve.  A usual margin, not a measured one.
const SHARE = { launch: 0.05, land: 0.2, fall: 0.04, trip: 0.05 }, HOVER = 30;

/** The share goes by all the delta-v flown, with that from air-breathing engines, which `gone` has.  The delta-v that a flight from launch or land in ascent.js typically takes, m/s */
export const typicalFlight = (way, ground, f) => way === "launch" ? f.dv + SHARE.launch * (f.gone ?? f.dv)
  : f.air ? (1 + SHARE.fall) * f.dv + HOVER * ground.mu / ground.radius ** 2 : (1 + SHARE.land) * f.dv;

/** The same for the way between orbits, in any unit, and how much of a budget that leaves for the best case */
export const typicalTrip = dv => (1 + SHARE.trip) * dv, usable = dv => dv / (1 + SHARE.trip);

/** What the typical case adds, in words.  up, down: whether there is a takeoff or a landing, and for the latter "air" if it falls through some.  trip: whether there is a way between */
export function aboutTypical({ up, down, trip }) {
  const parts = [up && `${100 * SHARE.launch}% for taking off`, trip && `${100 * SHARE.trip}% between orbits`,
    down && (down === "air" ? `${100 * SHARE.fall}% and ${HOVER} seconds of hovering for landing` : `${100 * SHARE.land}% for landing`)].filter(Boolean);
  return `The typical case adds ${parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}. That covers ${trip ? "course corrections, careful steering" : down ? "careful steering, time to pick a spot" : "careful steering, engine losses"} and a reserve. It is a rough estimate.`;
}
