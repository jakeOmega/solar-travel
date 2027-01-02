// Vehicles to start from.  Nobody has to save them to use them.
//
// Real ones: masses and engines from Wikipedia's pages on the Saturn V, its stages, the F-1 and J-2 engines, the Falcon 9 Full Thrust, the Atlas V, its Centaur stage and RD-180 engine, and the Apollo Lunar Module,
// with thrust and specific impulse in vacuum.  The fairing and the ring between stages count as part of a stage that they leave with.
// A Mars ship, its launcher and its lander are made up, with drives from drives.js.

const stage = (name, isp_s, thrust_n, dry_t, propellant_t, drive = "", count = 1, jet) => ({ name, drive, count, isp_s, thrust_n, dry_t, propellant_t, ...(jet && { jet }) });

export const EXAMPLES = [
  { id: "example-falcon", name: "Falcon 9, nothing recovered", payload_t: 22.8, returns: false, note: "Full Thrust version. Its first stage includes the fairing.",
    stages: [stage("First stage", 311, 8226900, 23.9, 410.9, "merlin1d", 9), stage("Second stage", 348, 934000, 4, 107.5, "merlin-vacuum")] },
  { id: "example-saturn", name: "Saturn V", payload_t: 118, returns: false, note: "As flown to orbit with Apollo. NASA's 140 t to low orbit counts what is left in the third stage too.",
    stages: [stage("S-IC", 304, 38850000, 137, 2077, "f1", 5), stage("S-II", 421, 5165500, 43, 443, "j2", 5), stage("S-IVB", 421, 1033100, 13.5, 109.5, "j2")] },
  { id: "example-atlas", name: "Atlas V 401", payload_t: 9.8, returns: false, note: "Its upper stage starts at 0.3 g, so the first one throws it high and it pushes mostly forward. The fairing is left out.",
    stages: [stage("Common core booster", 338, 4150000, 21.054, 284.089, "rd180"), stage("Centaur", 450.5, 99200, 2.247, 20.83, "rl10a")] },
  { id: "example-shuttle", name: "Nuclear shuttle", payload_t: 300, returns: true, note: "Made up, with an engine from a game. One stage that takes a ship to orbit and comes back.",
    stages: [stage("Shuttle", 5100, 15e6, 250, 200, "firestar", 3)] },
  { id: "example-air", name: "Air-breathing shuttle", payload_t: 14, returns: false, note: "Made up. One stage that climbs on nuclear jets, starts its hydrogen rockets when the air gets thin, and carries the jets along to orbit.",
    stages: [stage("Shuttle", 452.3, 4558000, 45, 240, "rs25", 2, { drive: "nuclear-jet", count: 2, thrust_n: 4e6, isp_s: 0, top: 2400, heat: 200, ram: false, oxygen: false, turns: false })] },
  { id: "example-mars", name: "Mars ship", payload_t: 60, returns: false, launcher: "example-shuttle", lander: "example-mars-lander",
    note: "Made up, with nuclear engines from a real study. It rides to orbit on the nuclear shuttle, and its payload is a lander and 10 t of other things.",
    stages: [stage("Departure stage", 925, 667200, 30, 110, "nerva", 2), stage("Ship", 925, 667200, 30, 50, "nerva", 2)] },
  { id: "example-lem", name: "Apollo lunar module", payload_t: 0.2, returns: false, note: "As on the first landings. Its payload is the crew. Small thrusters for steering are left out.",
    stages: [stage("Descent stage", 311, 45040, 2.134, 8.2, "lm-descent"), stage("Ascent stage", 311, 16000, 2.15, 2.353, "lm-ascent")] },
  { id: "example-mars-lander", name: "Mars lander", payload_t: 3, returns: false, note: "Made up, with methane engines. One stage that lands and comes back up, heat shield included.",
    stages: [stage("Lander", 370, 1e6, 8, 39)] },
];
