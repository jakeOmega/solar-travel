// Engines that push with the air around them, to go next to the rocket engines of a stage.  Their rockets are in drives.js.
//
// thrust_n: of one engine on the ground on Earth, N.  For a ramjet, at its best speed there.
// isp_s: specific impulse in propellant from the ship's tanks, s.  0 for a nuclear engine, which uses none.
// top: the speed at which it stops giving thrust, m/s.  Estimates, from how hot the engine or its fuel makes the air, unless the note says otherwise.
// ram: whether it only works in flight, like a ramjet.  oxygen: whether it burns fuel with the air, which needs Earth's.
// turns: whether it is one engine with the rocket, so that only one of them runs at a time.
// heat: the most heat from the air, kW/m², that a ship for it takes, if not the usual.
// engine_t: mass of one engine, t.

export const JET_GROUPS = { nuclear: "Nuclear, in any air", fuel: "Burning fuel, in Earth's air", fiction: "Science fiction, in any air" };

export const JETS = [
  { id: "nuclear-jet", group: "nuclear", name: "Nuclear jet, made up", thrust_n: 2e6, isp_s: 0, top: 2400, engine_t: 10,
    note: "Thrust and mass are guesses. It weighs a little more than the nuclear rocket engine of Project Timberwind, which was designed to push with 30 times its weight but never built. Air at 2500 °C sets its top speed.",
    source: "https://en.wikipedia.org/wiki/Project_Timberwind" },
  { id: "nerva-jet", group: "nuclear", name: "Nuclear jet with a NERVA reactor, estimated", thrust_n: 750000, isp_s: 0, top: 2400, engine_t: 15,
    note: "An estimate: the heat of the updated NERVA's reactor, which weighs 8.5 t, put into air. The mass of the rest is a guess. It is heavy for its thrust, so it suits no small ship.",
    source: "https://ntrs.nasa.gov/api/citations/19920001875/downloads/19920001875.pdf" },
  { id: "j87", group: "nuclear", name: "General Electric J87, nuclear turbojet", thrust_n: 121700, isp_s: 0, top: 1000, engine_t: 7.142,
    note: "Developed for a nuclear bomber until 1959. The mass is without its reactor, so a real one is far too heavy for a launch.",
    source: "https://en.wikipedia.org/wiki/General_Electric_J87" },
  { id: "tory", group: "nuclear", name: "Project Pluto's Tory II-C, nuclear ramjet", thrust_n: 155700, isp_s: 0, top: 1750, ram: true,
    note: "Ran on the ground in 1964, for a missile at three times the speed of sound. It gives nothing standing still. No figure for its mass was found.",
    source: "https://nnss.gov/wp-content/uploads/2023/07/DOENV_763.pdf" },
  { id: "sabre-air", group: "fuel", name: "SABRE, breathing air", thrust_n: 1.96e6, isp_s: 3600, top: 2200, engine_t: 0, oxygen: true, turns: true,
    note: "One engine with SABRE as a rocket, so choose that as this stage's drive too. Its mass is counted there. Designed for the Skylon spaceplane and never built whole.",
    source: "https://en.wikipedia.org/wiki/SABRE_(rocket_engine)" },
  { id: "j58", group: "fuel", name: "Pratt & Whitney J58, turbojet", thrust_n: 151240, isp_s: 1895, top: 1500, engine_t: 2.7, oxygen: true,
    note: "Two of them drove the SR-71 at three times the speed of sound. With afterburner.",
    source: "https://en.wikipedia.org/wiki/Pratt_%26_Whitney_J58" },
  { id: "fusion-jet", group: "fiction", name: "Fusion jet", thrust_n: 5e6, isp_s: 0, top: 10000, heat: 1000, engine_t: 15,
    note: "Made up. A fusion reactor turns the air into plasma. At full thrust that takes about 40 GW, or 0.1 g of deuterium and helium-3 a second, too little to count. It comes with a better heat shield than usual." },
  { id: "fusion-ramjet", group: "fiction", name: "Fusion ramjet", thrust_n: 1e7, isp_s: 0, top: 15000, heat: 2000, engine_t: 10, ram: true,
    note: "Made up. Lighter for its thrust than the fusion jet, as it has no compressor, but a rocket has to get it going. It comes with a better heat shield than usual." },
  { id: "antimatter-jet", group: "fiction", name: "Antimatter jet", thrust_n: 1e7, isp_s: 0, top: 30000, heat: 5000, engine_t: 10,
    note: "Made up. At full thrust it turns about 1.4 g of antimatter and ordinary matter a second into 250 GW of heat. That is far more antimatter than has ever been made. It comes with a heat shield to match." },
];
