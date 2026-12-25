// The sums behind the comparison of a real mission with the solver, apart from the page.

/** What the real trip costs by the solver's rules, which make a ship stop at the end, in km/s. */
export function budget({ cost_km_s: c }) {
  return Math.ceil((c.leave + c.burns + c.flybys + c.arrive) * 100) / 100;      // rounded up, so that the real trip still fits
}

/** The trip to ask the solver for. */
export function request(m) {
  return { origin: m.origin, destination: m.destination, date: m.date, dv_km_s: budget(m), accel_g: 3, may_wait: true };
}

/**
 * Who arrives first.  `days` is how much sooner the winner is there.  The real trip is always
 * possible within the budget, so "real" means that the solver missed it.
 */
export function verdict(real, solved) {
  if (!solved) return { winner: "none", days: null };
  const days = real.arrive_day - solved.arrive_day;
  if (Math.abs(days) < 0.005 * real.arrive_day) return { winner: "tie", days: Math.abs(days) };
  return { winner: days > 0 ? "solver" : "real", days: Math.abs(days) };
}

/** Bodies passed on the way, in order. */
export const passed = trip => trip.events.filter(e => e.type === "flyby").map(e => e.body);
