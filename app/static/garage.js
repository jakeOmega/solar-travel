// The vehicles that someone has saved, and the examples next to them.  They stay in this browser, so each address the
// app runs at has its own.  Files carry them from one to another.
import { EXAMPLES } from "./examples.js";
import { OTHERS, checked, inAddress } from "./vehicle.js";

const KEY = "solar-travel vehicles";
let inMemory = null;                     // the list as JSON, where the browser keeps nothing

const stored = () => {
  if (inMemory !== null) return inMemory;
  try { return localStorage.getItem(KEY); } catch { return null; }
};
const idOf = other => typeof other === "string" ? other : other?.id;
/** One kept with the ids alone of its launcher and lander, so that a change to those counts for everything that uses them */
const trim = v => ({ ...checked(v), ...Object.fromEntries(OTHERS.filter(k => idOf(v[k])).map(k => [k, idOf(v[k])])) });
/** A vehicle by itself */
const alone = v => ({ ...v, ...Object.fromEntries(OTHERS.map(k => [k, null])) });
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
/** With its launcher and lander in place of their ids.  Those go by themselves, so they have none. */
const whole = v => ({ ...v, ...Object.fromEntries(OTHERS.map(k => { const other = v[k] && v[k] !== v.id && find(v[k]); return [k, other ? alone(other) : null]; })) });
/** A saved vehicle or an example, or null */
export const get = id => { const v = find(id); return v ? whole(v) : null; };
export const isExample = id => EXAMPLES.some(v => v.id === id);
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(36).padStart(2, "0")).join("");

const text = v => JSON.stringify(inAddress(v));
/** Whether two vehicles are the same, launchers and landers included */
export const same = (a, b) => text(a) === text(b);

/** Saves a vehicle, in place of the one with its id.  A launcher or lander that came with a link is saved as well.  Returns whether the browser keeps it. */
export function save(v) {
  const all = saved(), put = v => { const at = all.findIndex(o => o.id === v.id); if (at < 0) all.push(v); else all[at] = v; };
  for (const k of OTHERS) if (v[k] && !find(v[k].id)) put(trim(alone(v[k])));
  put(trim(v));
  return write(all);
}

/** Forgets a vehicle.  Those that it launched or landed for go without it, and their names are returned: { launcher: [names], lander: [names] } */
export function remove(id) {
  const all = saved().filter(v => v.id !== id), left = {};
  for (const k of OTHERS) {
    const users = all.filter(v => v[k] === id);
    for (const v of users) delete v[k];
    left[k] = users.map(v => v.name);
  }
  write(all);
  return left;
}

/** All saved vehicles as the text of a file, without the examples that they use, as every copy of the app has those */
export const toFile = () => JSON.stringify({ what: KEY, vehicles: saved() }, null, 2);

/** Adds the vehicles in a file.  One that differs from a saved one with the same id comes in beside it.  Returns how many are new, or null if the text isn't such a file. */
export function fromFile(content) {
  let all;
  try { all = JSON.parse(content).vehicles; } catch { return null; }
  if (!Array.isArray(all)) return null;
  const list = all.filter(checked).map(trim);
  if (!list.length) return null;
  const have = saved(), renamed = new Map(), plain = v => JSON.stringify({ ...alone(v), ...v }, ["id", "name", "payload_t", "press_kpa", "returns", "stages", ...OTHERS, "drive", "count", "isp_s", "thrust_n", "dry_t", "propellant_t", "jet", "top", "heat", "ram", "oxygen", "turns"]);
  const fresh = list.filter(v => { const old = have.find(o => o.id === v.id); if (old && plain(old) !== plain(v)) renamed.set(v.id, newId()); return !old || renamed.has(v.id); });
  const known = id => [...have, ...list, ...EXAMPLES].some(v => v.id === id);
  const added = fresh.map(v => ({ ...checked(v), ...(renamed.has(v.id) && { id: renamed.get(v.id), name: `${v.name} (from a file)`.slice(0, 60) }), 
    ...Object.fromEntries(OTHERS.filter(k => known(v[k])).map(k => [k, renamed.get(v[k]) ?? v[k]])) }));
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
