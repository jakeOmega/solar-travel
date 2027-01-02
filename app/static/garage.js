// The vehicles that someone has saved, and the examples next to them.  They stay in this browser, so each address the
// app runs at has its own.  Files carry them from one to another.
import { EXAMPLES } from "./examples.js";
import { checked, inAddress } from "./vehicle.js";

const KEY = "solar-travel vehicles";
let inMemory = null;                     // the list as JSON, where the browser keeps nothing

const stored = () => {
  if (inMemory !== null) return inMemory;
  try { return localStorage.getItem(KEY); } catch { return null; }
};
/** One kept under its launcher's id alone, so that a change to the launcher counts for everything that rides on it */
const trim = v => ({ ...checked(v), ...(launcherOf(v) && { launcher: launcherOf(v) }) });
const launcherOf = v => typeof v.launcher === "string" ? v.launcher : v.launcher?.id;
function listOf(text) {
  try {
    const all = JSON.parse(text);
    return Array.isArray(all) ? all.filter(checked).map(trim) : [];
  } catch { return []; }
}

export const saved = () => listOf(stored());
/** Returns whether the browser keeps it. */
function write(all) {
  const text = JSON.stringify(all);
  try { localStorage.setItem(KEY, text); inMemory = null; return true; } catch { inMemory = text; return false; }
}

const find = id => saved().find(v => v.id === id) ?? EXAMPLES.find(v => v.id === id);
/** With its launcher in place of that one's id.  A launcher gets to orbit by itself, so it has none. */
const whole = v => { const on = v.launcher && find(v.launcher); return { ...v, launcher: on && on.id !== v.id ? { ...on, launcher: null } : null }; };
/** A saved vehicle or an example, or null */
export const get = id => { const v = find(id); return v ? whole(v) : null; };
export const isExample = id => EXAMPLES.some(v => v.id === id);
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(36).padStart(2, "0")).join("");

const text = v => JSON.stringify(inAddress(v));
/** Whether two vehicles are the same, launchers included */
export const same = (a, b) => text(a) === text(b);

/** Saves a vehicle, in place of the one with its id.  A launcher that came with a link is saved as well.  Returns whether the browser keeps it. */
export function save(v) {
  const all = saved(), put = v => { const at = all.findIndex(o => o.id === v.id); if (at < 0) all.push(v); else all[at] = v; };
  if (v.launcher && !find(v.launcher.id)) put(trim({ ...v.launcher, launcher: null }));
  put(trim(v));
  return write(all);
}

/** Forgets a vehicle.  Those that rode on it go by themselves again, and their names are returned. */
export function remove(id) {
  const all = saved().filter(v => v.id !== id), riders = all.filter(v => v.launcher === id);
  for (const v of riders) delete v.launcher;
  write(all);
  return riders.map(v => v.name);
}

/** All saved vehicles as the text of a file, without the examples that they ride on, as every copy of the app has those */
export const toFile = () => JSON.stringify({ what: KEY, vehicles: saved() }, null, 2);

/** Adds the vehicles in a file.  One that differs from a saved one with the same id comes in beside it.  Returns how many are new, or null if the text isn't such a file. */
export function fromFile(content) {
  let all;
  try { all = JSON.parse(content).vehicles; } catch { return null; }
  if (!Array.isArray(all)) return null;
  const list = all.filter(checked).map(trim);
  if (!list.length) return null;
  const have = saved(), renamed = new Map(), plain = v => JSON.stringify({ ...v, launcher: v.launcher ?? null }, Object.keys({ id: 0, name: 0, payload_t: 0, returns: 0, stages: 0, launcher: 0, drive: 0, count: 0, isp_s: 0, thrust_n: 0, dry_t: 0, propellant_t: 0 }));
  const fresh = list.filter(v => { const old = have.find(o => o.id === v.id); if (old && plain(old) !== plain(v)) renamed.set(v.id, newId()); return !old || renamed.has(v.id); });
  const known = id => [...have, ...list, ...EXAMPLES].some(v => v.id === id);
  const added = fresh.map(({ launcher, ...v }) => ({ ...v, ...(renamed.has(v.id) && { id: renamed.get(v.id), name: `${v.name} (from a file)`.slice(0, 60) }), ...(known(launcher) && { launcher: renamed.get(launcher) ?? launcher }) }));
  write([...have, ...added]);
  return added.length;
}

/**
 * Fills a menu with the vehicles there are.  `extra` is one from a link, which is added if it isn't among them, and its choice then has the value "link".
 * Returns the value that stands for it.
 */
export function offer(menu, extra) {
  const group = (label, all) => {
    if (!all.length) return;
    const box = document.createElement("optgroup");
    box.label = label;
    box.append(...all.map(v => new Option(v.name, v.id)));
    menu.append(box);
  };
  for (const g of [...menu.querySelectorAll("optgroup")]) g.remove();
  const known = extra && get(extra.id), fits = known && same(known, extra);
  if (extra && !fits) group("From the link", [{ name: extra.name, id: "link" }]);
  group("Saved", saved());
  group("Examples", EXAMPLES);
  return extra ? fits ? extra.id : "link" : undefined;
}
