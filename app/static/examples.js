// Vehicles to start from.  Nobody has to save them to use them.
//
// Real ones: masses and engines from Wikipedia's pages on the Saturn V, its stages, the F-1 and J-2 engines, and the Falcon 9 Full Thrust,
// with thrust and specific impulse in vacuum.  The fairing and the ring between stages count as part of a stage that they leave with.
// A Mars ship and its launcher are made up, with drives from drives.js.

const stage = (name, isp_s, thrust_n, dry_t, propellant_t, drive = "", count = 1) => ({ name, drive, count, isp_s, thrust_n, dry_t, propellant_t });

export const EXAMPLES = [
  { id: "example-falcon", name: "Falcon 9, nothing recovered", payload_t: 22.8, returns: false, note: "Full Thrust version. Its first stage includes the fairing.",
    stages: [stage("First stage", 311, 8227000, 23.9, 410.9), stage("Second stage", 348, 934000, 4, 107.5)] },
  { id: "example-saturn", name: "Saturn V", payload_t: 118, returns: false, note: "As flown to orbit with Apollo. NASA's 140 t to low orbit counts what is left in the third stage too.",
    stages: [stage("S-IC", 304, 38850000, 137, 2077), stage("S-II", 421, 5165500, 43, 443), stage("S-IVB", 421, 1033100, 13.5, 109.5)] },
  { id: "example-shuttle", name: "Nuclear shuttle", payload_t: 300, returns: true, note: "Made up, with an engine from a game. One stage that takes a ship to orbit and comes back.",
    stages: [stage("Shuttle", 5100, 15e6, 250, 200, "firestar", 3)] },
  { id: "example-mars", name: "Mars ship", payload_t: 60, returns: false, launcher: "example-shuttle", note: "Made up, with nuclear engines from a real study. It rides to orbit on the nuclear shuttle.",
    stages: [stage("Departure stage", 925, 667200, 30, 110, "nerva", 2), stage("Ship", 925, 667200, 30, 50, "nerva", 2)] },
];
