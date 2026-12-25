// Published figures for real and proposed drives, in vacuum and at full power.
//
// isp_s: specific impulse, s.  thrust_n: thrust of one engine, N.
// engine_t: mass of one engine, t, where the source gives it.
// engines: how many to start with, where one alone is too weak for a quick trip; otherwise 1.
// dry_t: ship mass without propellant to start from, t.  It is the source's own ship where
// design_ratio (propellant to everything else on that ship) is given, else a round number.

const NTRS = "https://ntrs.nasa.gov/";
const SOLAR = "One alone is very weak, so this starts with ten. Solar powered: real thrust drops far from the Sun, but the planner keeps it constant.";

export const GROUPS = { flown: "Flown in space", tested: "Tested on the ground", proposed: "Only proposed" };

export const DRIVES = [
  { id: "rl10b2", group: "flown", name: "RL10B-2, hydrogen-oxygen", isp_s: 465.5, thrust_n: 110100, engine_t: 0.301, dry_t: 10,
    note: "Delta IV upper stage engine.",
    source: "https://www.l3harris.com/sites/default/files/2024-01/AJRD-LHX_RL10_SpecSheet_CMYK_APPROVED_011024.pdf" },
  { id: "rs25", group: "flown", name: "RS-25, hydrogen-oxygen", isp_s: 452.3, thrust_n: 2279000, engine_t: 3.526, dry_t: 100,
    note: "Space Shuttle and SLS main engine, at 109% power.",
    source: "https://l3harris.com/sites/default/files/2024-07/l3harris-ar-rs-25-spec-sheet.pdf" },
  { id: "spt140", group: "flown", name: "SPT-140 Hall thruster", isp_s: 1800, thrust_n: 0.28, engines: 10, engine_t: 0.0085, dry_t: 1.5,
    note: "Used by the Psyche probe. " + SOLAR, source: "https://en.wikipedia.org/wiki/SPT-140" },
  { id: "nstar", group: "flown", name: "NSTAR ion engine", isp_s: 3100, thrust_n: 0.092, engines: 10, dry_t: 0.747, design_ratio: 0.57,
    note: "Used by Dawn, whose dry mass is filled in. " + SOLAR,
    source: "https://en.wikipedia.org/wiki/NASA_Solar_Technology_Application_Readiness" },
  { id: "nextc", group: "flown", name: "NEXT-C ion engine", isp_s: 4220, thrust_n: 0.235, engines: 10, engine_t: 0.014, dry_t: 0.6,
    note: "Flown on DART. " + SOLAR,
    source: NTRS + "api/citations/20210024276/downloads/NEXT-C_FactSheet_11_1_21_rev4%20(1).pdf" },
  { id: "nerva-xe", group: "tested", name: "NERVA XE-Prime, nuclear thermal", isp_s: 710, thrust_n: 245000, engine_t: 18.1, dry_t: 50,
    note: "Ground tests in 1969.", source: "https://www.nationalacademies.org/read/25977/chapter/4" },
  { id: "vasimr", group: "tested", name: "VASIMR VX-200, plasma", isp_s: 4900, thrust_n: 5.8, dry_t: 5,
    note: "Needs 200 kW of electricity. The mass of a power plant is up to you to include.",
    source: "https://www.adastrarocket.com/technical-papers-archives/Ben-JPP-2014.pdf" },
  { id: "nerva", group: "proposed", name: "Updated NERVA, nuclear thermal", isp_s: 925, thrust_n: 333600, engine_t: 8.5, dry_t: 100,
    note: "Engine mass is without radiation shielding.", source: NTRS + "api/citations/19920001875/downloads/19920001875.pdf" },
  { id: "gas-core", group: "proposed", name: "Open-cycle gas core, nuclear thermal", isp_s: 5200, thrust_n: 222400, engine_t: 113.4, dry_t: 300,
    note: "Engine mass includes its radiator.", source: NTRS + "api/citations/19920001890/downloads/19920001890.pdf" },
  { id: "orion", group: "proposed", name: "Orion, nuclear pulse, 10 m", isp_s: 1850, thrust_n: 3500000, engine_t: 90.9, dry_t: 200,
    note: "Thrust is the average over many small bombs.",
    source: "https://www.classe.cornell.edu/~seb/celestia/orion/files/19770085619_1977085619.pdf" },
  { id: "nswr", group: "proposed", name: "Nuclear salt-water rocket", isp_s: 6730, thrust_n: 13e6, dry_t: 300,
    note: "Zubrin's version with 20% enriched uranium.", source: "https://en.wikipedia.org/wiki/Nuclear_salt-water_rocket" },
  { id: "dfd", group: "proposed", name: "Direct Fusion Drive, 2 MW", isp_s: 12554, thrust_n: 16.2, engine_t: 2.857, dry_t: 3.92, design_ratio: 0.83,
    note: "From a Pluto orbiter study, whose dry mass is filled in.", source: "https://w3.pppl.gov/ppst/docs/thomas2017aiaa.pdf" },
  { id: "discovery2", group: "proposed", name: "Discovery II, fusion", isp_s: 35435, thrust_n: 27800, dry_t: 829, design_ratio: 1.04,
    note: "NASA study of a crewed ship to Jupiter and Saturn, whose dry mass is filled in.", source: NTRS + "citations/20050160960" },
  { id: "ffre", group: "proposed", name: "Fission-fragment rocket", isp_s: 527000, thrust_n: 43, engine_t: 113.4, dry_t: 296, design_ratio: 0.024,
    note: "NASA-funded study, whose dry mass is filled in.",
    source: "https://www.nasa.gov/wp-content/uploads/2019/04/niac_2011_phasei_werka_ffre_tagged.pdf" },
  { id: "ffre-ab", group: "proposed", name: "Fission-fragment with afterburner", isp_s: 32000, thrust_n: 4651, dry_t: 736, design_ratio: 0.47,
    note: "The same study, with gas added to the exhaust for more thrust.",
    source: "https://www.nasa.gov/wp-content/uploads/2019/04/niac_2011_phasei_werka_ffre_tagged.pdf" },
  { id: "daedalus1", group: "proposed", name: "Daedalus first stage, fusion pulse", isp_s: 1.08e6, thrust_n: 7.54e6, dry_t: 6670, design_ratio: 6.9,
    note: "Star probe study. The mass filled in includes the loaded second stage.", source: "https://en.wikipedia.org/wiki/Project_Daedalus" },
  { id: "daedalus2", group: "proposed", name: "Daedalus second stage, fusion pulse", isp_s: 939000, thrust_n: 663000, dry_t: 980, design_ratio: 4.1,
    note: "Star probe study, whose dry mass is filled in.", source: "https://en.wikipedia.org/wiki/Project_Daedalus" },
];
