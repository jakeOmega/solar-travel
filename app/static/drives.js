// Figures for real, proposed and fictional drives, in vacuum and at full power.
//
// isp_s: specific impulse, s.  thrust_n: thrust of one engine, N.
// engine_t: mass of one engine, t, where a figure was found, so the least a payload can be.  `engine_note` says where
// it comes from if not from the drive's own source, or what it is based on.
// engines: how many to start with, where one alone is too weak for a quick trip; otherwise 1.
// dry_t: a ship mass without propellant that suits it, t.  It is the source's own ship where
// design_ratio (propellant to everything else on that ship) is given, else a round number.
// Picking a drive never fills these two in.  The pages only mention them, through `aboutDrive`.
//
// The notes on fictional drives say which figures the story gives and which are estimates.

const NTRS = "https://ntrs.nasa.gov/";
const SOLAR = "One alone is very weak, so this starts with ten. Solar powered: real thrust drops far from the Sun, but the planner keeps it constant.";

export const GROUPS = { flown: "Flown in space", tested: "Tested on the ground", proposed: "Only proposed", fiction: "Science fiction" };

// Specific impulse of light, s: the most any exhaust can have.  The form shows six digits, so no more here.
const LIGHT = 30570300;
const TERRA_INVICTA = "https://wiki.hoodedhorse.com/Terra_Invicta/Drive_List";

export const DRIVES = [
  { id: "rl10b2", group: "flown", name: "RL10B-2, hydrogen-oxygen", isp_s: 465.5, thrust_n: 110100, engine_t: 0.301, dry_t: 10,
    note: "Delta IV upper stage engine.",
    source: "https://www.l3harris.com/sites/default/files/2024-01/AJRD-LHX_RL10_SpecSheet_CMYK_APPROVED_011024.pdf" },
  { id: "rs25", group: "flown", name: "RS-25, hydrogen-oxygen", isp_s: 452.3, thrust_n: 2279000, engine_t: 3.526, dry_t: 100,
    note: "Space Shuttle and SLS main engine, at 109% power.",
    source: "https://l3harris.com/sites/default/files/2024-07/l3harris-ar-rs-25-spec-sheet.pdf" },
  { id: "rl10a", group: "flown", name: "RL10A-4-2, hydrogen-oxygen", isp_s: 450.5, thrust_n: 99200, engine_t: 0.17, dry_t: 8,
    note: "Upper stage engine of the Atlas V.", source: "https://en.wikipedia.org/wiki/Centaur_(rocket_stage)" },
  { id: "j2", group: "flown", name: "J-2, hydrogen-oxygen", isp_s: 421, thrust_n: 1033100, engine_t: 1.788, dry_t: 50,
    note: "Drove the Saturn V's second and third stages.", source: "https://en.wikipedia.org/wiki/Rocketdyne_J-2" },
  { id: "f1", group: "flown", name: "F-1, kerosene-oxygen", isp_s: 304, thrust_n: 7770000, engine_t: 8.4, dry_t: 300,
    note: "Five of them lifted the Saturn V.", source: "https://en.wikipedia.org/wiki/F-1_(rocket_engine)" },
  { id: "rd180", group: "flown", name: "RD-180, kerosene-oxygen", isp_s: 338, thrust_n: 4150000, engine_t: 5.48, dry_t: 100,
    note: "First stage engine of the Atlas V.", source: "https://en.wikipedia.org/wiki/RD-180" },
  { id: "merlin1d", group: "flown", name: "Merlin 1D, kerosene-oxygen", isp_s: 311, thrust_n: 914100, engine_t: 0.47, dry_t: 30,
    note: "Nine of them lift the Falcon 9. Thrust is a ninth of that stage's.", source: "https://en.wikipedia.org/wiki/Falcon_9_Full_Thrust" },
  { id: "merlin-vacuum", group: "flown", name: "Merlin 1D Vacuum, kerosene-oxygen", isp_s: 348, thrust_n: 934000, dry_t: 20,
    note: "Upper stage engine of the Falcon 9.", source: "https://en.wikipedia.org/wiki/Falcon_9_Full_Thrust" },
  { id: "lm-descent", group: "flown", name: "Lunar module descent engine", isp_s: 311, thrust_n: 45040, engine_t: 0.179, dry_t: 5,
    note: "Landed the Apollo crews on the Moon.", source: "https://en.wikipedia.org/wiki/Apollo_Lunar_Module" },
  { id: "lm-ascent", group: "flown", name: "Lunar module ascent engine", isp_s: 311, thrust_n: 16000, engine_t: 0.0948, dry_t: 2,
    note: "Brought the Apollo crews back up from the Moon.", source: "https://en.wikipedia.org/wiki/Apollo_Lunar_Module" },
  { id: "spt140", group: "flown", name: "SPT-140 Hall thruster", isp_s: 1800, thrust_n: 0.28, engines: 10, engine_t: 0.0085, dry_t: 1.5,
    note: "Used by the Psyche probe. " + SOLAR, source: "https://en.wikipedia.org/wiki/SPT-140" },
  { id: "nstar", group: "flown", name: "NSTAR ion engine", isp_s: 3100, thrust_n: 0.092, engines: 10, engine_t: 0.0082, engine_note: "from NASA Glenn", dry_t: 0.747, design_ratio: 0.57,
    note: "Used by Dawn. " + SOLAR,
    source: "https://en.wikipedia.org/wiki/NASA_Solar_Technology_Application_Readiness" },
  { id: "nextc", group: "flown", name: "NEXT-C ion engine", isp_s: 4220, thrust_n: 0.235, engines: 10, engine_t: 0.014, dry_t: 0.6,
    note: "Flown on DART. " + SOLAR,
    source: NTRS + "api/citations/20210024276/downloads/NEXT-C_FactSheet_11_1_21_rev4%20(1).pdf" },
  { id: "nerva-xe", group: "tested", name: "NERVA XE-Prime, nuclear thermal", isp_s: 710, thrust_n: 245000, engine_t: 18.1, dry_t: 50,
    note: "Ground tests in 1969.", source: "https://www.nationalacademies.org/read/25977/chapter/4" },
  { id: "vasimr", group: "tested", name: "VASIMR VX-200, plasma", isp_s: 4900, thrust_n: 5.8, engine_t: 1, engine_note: "estimated from 5 kg per kW, assumed by its makers for a cargo tug", dry_t: 5,
    note: "Needs 200 kW of electricity. The mass of a power plant is up to you to include.",
    source: "https://www.adastrarocket.com/technical-papers-archives/Ben-JPP-2014.pdf" },
  { id: "nerva", group: "proposed", name: "Updated NERVA, nuclear thermal", isp_s: 925, thrust_n: 333600, engine_t: 8.5, dry_t: 100,
    note: "Engine mass is without radiation shielding.", source: NTRS + "api/citations/19920001875/downloads/19920001875.pdf" },
  { id: "sabre", group: "proposed", name: "SABRE as a rocket, hydrogen-oxygen", isp_s: 460, thrust_n: 2940000, engine_t: 14.3, engine_note: "from its designers' thrust of 14 times its weight", dry_t: 50,
    note: "For the Skylon spaceplane. The same engine also breathes air, which you can add in the vehicle builder.", source: "https://en.wikipedia.org/wiki/SABRE_(rocket_engine)" },
  { id: "gas-core", group: "proposed", name: "Open-cycle gas core, nuclear thermal", isp_s: 5200, thrust_n: 222400, engine_t: 113.4, dry_t: 300,
    note: "Engine mass includes its radiator.", source: NTRS + "api/citations/19920001890/downloads/19920001890.pdf" },
  { id: "orion", group: "proposed", name: "Orion, nuclear pulse, 10 m", isp_s: 1850, thrust_n: 3500000, engine_t: 90.9, dry_t: 200,
    note: "Thrust is the average over many small bombs.",
    source: "https://www.classe.cornell.edu/~seb/celestia/orion/files/19770085619_1977085619.pdf" },
  { id: "nswr", group: "proposed", name: "Nuclear salt-water rocket", isp_s: 6730, thrust_n: 13e6, engine_t: 33, engine_note: "from an Atomic Rockets list", dry_t: 300,
    note: "Zubrin's version with 20% enriched uranium.", source: "https://en.wikipedia.org/wiki/Nuclear_salt-water_rocket" },
  { id: "dfd", group: "proposed", name: "Direct Fusion Drive, 2 MW", isp_s: 12554, thrust_n: 16.2, engine_t: 2.857, dry_t: 3.92, design_ratio: 0.83,
    note: "From a Pluto orbiter study.", source: "https://w3.pppl.gov/ppst/docs/thomas2017aiaa.pdf" },
  { id: "discovery2", group: "proposed", name: "Discovery II, fusion", isp_s: 35435, thrust_n: 27800, engine_t: 357, engine_note: "reactor, nozzle, cooling and power conversion", dry_t: 829, design_ratio: 1.04,
    note: "NASA study of a crewed ship to Jupiter and Saturn.", source: NTRS + "citations/20050160960" },
  { id: "ffre", group: "proposed", name: "Fission-fragment rocket", isp_s: 527000, thrust_n: 43, engine_t: 113.4, dry_t: 296, design_ratio: 0.024,
    note: "NASA-funded study.",
    source: "https://www.nasa.gov/wp-content/uploads/2019/04/niac_2011_phasei_werka_ffre_tagged.pdf" },
  { id: "ffre-ab", group: "proposed", name: "Fission-fragment with afterburner", isp_s: 32000, thrust_n: 4651, engine_t: 269, engine_note: "the whole propulsion system", dry_t: 736, design_ratio: 0.47,
    note: "The same study, with gas added to the exhaust for more thrust.",
    source: "https://www.nasa.gov/wp-content/uploads/2019/04/niac_2011_phasei_werka_ffre_tagged.pdf" },
  { id: "daedalus1", group: "proposed", name: "Daedalus first stage, fusion pulse", isp_s: 1.08e6, thrust_n: 7.54e6, dry_t: 6670, design_ratio: 6.9,
    note: "Star probe study. Its payload includes the loaded second stage.", source: "https://en.wikipedia.org/wiki/Project_Daedalus" },
  { id: "daedalus2", group: "proposed", name: "Daedalus second stage, fusion pulse", isp_s: 939000, thrust_n: 663000, dry_t: 980, design_ratio: 4.1,
    note: "Star probe study.", source: "https://en.wikipedia.org/wiki/Project_Daedalus" },

  { id: "hermes", group: "fiction", name: "Hermes, The Martian", isp_s: 5000, thrust_n: 472, dry_t: 110, design_ratio: 1.15,
    note: "Nuclear-powered plasma engines. The novel gives an acceleration of 2 mm/s\u00b2. The rest is from a NASA check of its route, which assumed the specific impulse and the ship's mass. Thrust is worked out from those for a full ship.",
    source: "https://ntrs.nasa.gov/api/citations/20150019662/downloads/20150019662.pdf" },
  { id: "absyrtis", group: "fiction", name: "Absyrtis, Contraband Rocket", isp_s: 2680, thrust_n: 24.6e6, dry_t: 337, design_ratio: 2,
    note: "Nuclear-catalyst rocket from the 1956 novel by Lee Correy, the pen name of rocket engineer G. Harry Stine. Its propellant is invented. Figures as listed by Atomic Rockets.",
    source: "https://www.projectrho.com/public_html/rocket/realdesigns.php" },
  { id: "firestar", group: "fiction", name: "Firestar Fission Lantern, Terra Invicta", isp_s: 5100, thrust_n: 5e6, dry_t: 300,
    note: "Nuclear thermal engine. Both figures are from the game.", source: TERRA_INVICTA },
  { id: "protium", group: "fiction", name: "Protium Converter Torch, Terra Invicta", isp_s: 1.046e6, thrust_n: 9.76e6, dry_t: 1000,
    note: "Fusion of ordinary hydrogen. Both figures are from the game.", source: TERRA_INVICTA },
  { id: "pion", group: "fiction", name: "Pion Torch, Terra Invicta", isp_s: 1.501e6, thrust_n: 1e7, dry_t: 1000,
    note: "Antimatter engine. Both figures are from the game.", source: TERRA_INVICTA },
  { id: "epstein", group: "fiction", name: "Epstein drive, The Expanse", isp_s: 1.93e6, thrust_n: 6.37e6, dry_t: 250, design_ratio: 0.123,
    note: "Fusion drive. The story gives no thrust or specific impulse. These are the ToughSF blog's estimates for the Rocinante cruising. Its hard burns push several times harder by adding water, on less specific impulse.",
    source: "https://toughsf.blogspot.com/2019/10/the-expanses-epstein-drive.html" },
  { id: "antares", group: "fiction", name: "Photon drive, Antares Dawn", isp_s: LIGHT, thrust_n: 1.57e6, dry_t: 100,
    note: "Exhaust of pure light. Thrust in high gear for the novel's battlecruiser Discovery, as listed by Atomic Rockets.",
    source: "https://www.projectrho.com/public_html/rocket/realdesigns.php" },
  { id: "spin", group: "fiction", name: "Spin drive, Project Hail Mary", isp_s: LIGHT, thrust_n: 30.9e6, dry_t: 100, design_ratio: 20,
    note: "Exhaust of pure light from Astrophage. Thrust is worked out from the novel's 1.5 g and the ship's full mass of 2,100 t, as readers quote them. Thrust stays constant here, so a nearly empty ship accelerates far harder than in the story.",
    source: "https://www.physicsforums.com/threads/relativistic-space-travel-optimizing-proper-time-project-hail-mary.1084422/" },
  { id: "torch", group: "fiction", name: "Mass-conversion torch, Time for the Stars", isp_s: LIGHT, thrust_n: 1.47e9, dry_t: 25000,
    note: "Drive of the torchship Lewis and Clark in Heinlein's novel. Thrust is worked out from about 50,000 t at 3 g. The specific impulse is an upper limit, as if all its fuel left as light.",
    source: "https://projectrho.com/public_html/rocket/torchships.php" },
  { id: "plasma-core", group: "fiction", name: "Plasma core, antimatter", isp_s: 799185, thrust_n: 49000, engine_t: 500, dry_t: 1000,
    note: "Antimatter heats hydrogen into plasma held by magnets. A concept from real studies that nobody can build yet. Figures as listed by Atomic Rockets.",
    source: "https://www.projectrho.com/public_html/rocket/enginelist3.php" },
  { id: "beam-core", group: "fiction", name: "Beam core, antimatter", isp_s: 1.01937e7, thrust_n: 1e7, engine_t: 10, dry_t: 300,
    note: "Magnets point the particles from matter meeting antimatter straight out of the back, at a third of light speed. A concept from real studies that nobody can build yet. Figures as listed by Atomic Rockets. A 2012 simulation suggests its exhaust could reach 69% of light speed.",
    source: "https://www.projectrho.com/public_html/rocket/enginelist3.php" },
  { id: "kugelblitz", group: "fiction", name: "Kugelblitz, black hole", isp_s: LIGHT, thrust_n: 5.34e8, engine_t: 606000, engine_note: "the black hole", dry_t: 1e6,
    note: "Rides on the Hawking radiation of a tiny black hole. The figures assume a 606,000 t hole giving off 160 petawatts, from a 2009 paper by Crane and Westmoreland, and lasting about 3.5 years. Thrust is worked out from that power and is an upper limit, as if all of it left as light in one direction. A lighter hole pushes harder but dies sooner.",
    source: "https://arxiv.org/pdf/0908.1803" },
];

const mass = t => t < 1 ? `${+(t * 1000).toPrecision(3)} kg` : `${(+t.toPrecision(3)).toLocaleString("en")} t`;

/** The least payload this many engines leave room for, as they count as payload.  Only a hint. */
function leastPayload(d, count) {
  if (!d.engine_t) return "No published engine mass was found, so the minimum payload is unknown.";
  const n = count >= 1 ? count : 1;
  return `Minimum payload is roughly ${mass(d.engine_t * n)}, the mass of the ${n > 1 ? `${n} engines` : "engine"} alone${d.engine_note ? ` (${d.engine_note})` : ""}.`;
}

/** What to tell someone who picks this drive: its background, a ship that suits it and the least it can weigh. */
export function aboutDrive(d, count) {
  const t = d.dry_t.toLocaleString("en");
  return `${d.note} ${leastPayload(d, count)} ${d.design_ratio ? `Its own ship has a payload of ${t} t and ${d.design_ratio} : 1 propellant.` : `Suits a payload of around ${t} t.`} `;
}
