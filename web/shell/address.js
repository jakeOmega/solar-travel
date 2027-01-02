// What follows # in a shared link.  claude.ai only passes on letters, digits and hyphens, so a trip such as
// planner.html#origin=earth is written planner-origin-3dearth: a page's name, then its own address with every
// other character as a hyphen and its two hex digits.

const NAMES = { planner: "planner.html", map: "times.html", tour: "tour.html", race: "race.html", launch: "launch.html",
  reach: "reach.html", missions: "missions.html", surface: "surface.html", vehicles: "vehicles.html" };
export const FILES = new Set(Object.values(NAMES));

export function encode(file, hash) {
  const name = Object.keys(NAMES).find(n => NAMES[n] === file) ?? "planner";
  const text = new TextEncoder().encode(hash);
  const safe = [...text].map(b => /[a-z0-9]/i.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-" + b.toString(16).padStart(2, "0"));
  return name + (hash && "-" + safe.join(""));
}

/** Opens the planner for anything it can't read. */
export function decode(text) {
  const [, name, rest = ""] = /^([a-z]+)(?:-(.*))?$/i.exec(text) ?? [];
  if (!Object.hasOwn(NAMES, name)) return { file: NAMES.planner, hash: "" };
  try {
    return { file: NAMES[name], hash: decodeURIComponent(rest.replaceAll("-", "%")).replace(/[^\w.~%+=&,:-]/g, "") };
  } catch {
    return { file: NAMES[name], hash: "" };
  }
}
