// What a launch or a landing needs to know about each body, besides its size and mass, which come from the catalog.

/** Hours in one turn around the axis.  Moons are missing because each one here always faces its planet. */
export const DAY_HOURS = {
  mercury: 1407.5, venus: 5832.6, earth: 23.9345, mars: 24.6229, vesta: 5.3421, ceres: 9.0742, pallas: 7.8132, psyche: 4.1959,
  hygiea: 13.8256, orcus: 10.5, pluto: 153.29, haumea: 3.9153, quaoar: 17.679, makemake: 11.413, gonggong: 22.4, eris: 378.9, sedna: 10.27,
};
/** Measurements disagree on these, or leave room for twice as long. */
export const DAY_UNSURE = new Set(["orcus", "makemake", "gonggong", "sedna"]);

/**
 * Air: [height in km, density in kg/m³], from the ground up to where it no longer matters.  In between, the logarithm runs straight.
 * Earth: U.S. Standard Atmosphere 1976.  Venus: from the temperatures and pressures of the reference atmosphere (VIRA).
 * Mars: a typical day, near averages of the Viking and Mars Global Surveyor profiles.  It varies with the season and the
 * weather by tens of percent, more higher up.  Titan: from temperatures and pressures measured by Huygens and Cassini.
 * The air of Triton and Pluto is some 10,000 times thinner than Earth's, too thin to matter, so they count as having none.
 */
export const AIR = {
  venus: [[0, 64.8], [5, 49.9], [10, 37.7], [15, 27.9], [20, 20.4], [25, 14.6], [30, 10.2], [35, 6.83], [40, 4.40], [45, 2.69], [50, 1.59],
    [55, 0.921], [60, 0.469], [65, 0.209], [70, 0.0839], [75, 0.0330], [80, 0.0119], [90, 1.15e-3], [100, 7.9e-5], [120, 2e-7], [150, 1e-9]],
  earth: [[0, 1.225], [2, 1.0066], [5, 0.7364], [8, 0.5258], [11, 0.3648], [15, 0.1948], [20, 0.08891], [25, 0.04008], [30, 0.01841],
    [40, 3.996e-3], [50, 1.027e-3], [60, 3.097e-4], [70, 8.283e-5], [80, 1.846e-5], [90, 3.416e-6], [100, 5.604e-7], [110, 9.708e-8], [130, 8.15e-9], [150, 2.08e-9]],
  mars: [[0, 0.0155], [10, 6.4e-3], [20, 2.4e-3], [30, 8.5e-4], [40, 2.8e-4], [50, 8.5e-5], [60, 2.4e-5], [70, 6.5e-6], [80, 1.7e-6], [100, 1e-7], [120, 1e-8], [140, 1e-9]],
  titan: [[0, 5.4], [10, 3.5], [20, 2.05], [30, 1.16], [40, 0.64], [50, 0.357], [70, 0.085], [100, 0.0221], [150, 5.6e-3], [200, 1.5e-3], [300, 1.6e-4], [400, 2.2e-5],
    [500, 3.2e-6], [600, 5e-7], [800, 1.5e-8], [900, 3.5e-9]],
};

/** What can be launched from or landed on, or nothing for giant planets, stars and bodies that hardly pull.  SI units. */
export function groundOf(catalog, id) {
  const b = [...catalog.bodies, ...catalog.moons ?? []].find(b => b.id === id);
  if (!b?.orbit_km || !b.gm_km3_s2 || ["jupiter", "saturn", "uranus", "neptune"].includes(id)) return null;
  const hours = b.period_days ? 24 * b.period_days : DAY_HOURS[id];
  return { id, mu: b.gm_km3_s2 * 1e9, radius: b.radius_km * 1e3, spin: 2 * Math.PI / (hours * 3600), hours, air: AIR[id] ?? null, orbit: b.orbit_km };
}
