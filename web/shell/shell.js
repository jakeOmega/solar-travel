// Holds the page in view and the solver behind all pages, so moving between pages loads nothing twice.
import { decode, encode, FILES } from "./address.js";
import { Solver } from "./solver.js";

const $ = id => document.getElementById(id), frame = $("page");

// ---- light and dark: claude.ai has its own switch, which the pages' style sheets don't know ----

const system = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set();
const theme = {
  get dark() { const set = document.documentElement.dataset.theme; return set ? set === "dark" : system.matches; },
  /** Calls `f` on each change until the function it returns is called. */
  follow(f) { listeners.add(f); return () => listeners.delete(f); },
};
const changed = () => { for (const f of [...listeners]) f(); };
system.addEventListener("change", changed);
new MutationObserver(changed).observe(document.documentElement, { attributeFilter: ["data-theme"] });

// ---- the address, which people share ----

let shown = "";      // the hash that stands for what is in the frame

function open() {
  if (location.hash.slice(1) === shown && shown) return;
  const { file, hash } = decode(location.hash.slice(1));
  shown = location.hash.slice(1);
  frame.contentWindow.location.replace(new URL(file + (hash && "#" + hash), location.href));
}

/** A page says where it is now. */
function moved(at) {
  const now = encode(at.pathname.split("/").pop(), at.hash.slice(1));
  if (now === shown) return;
  shown = now;
  location.replace(new URL("#" + now, location.href));     // "#..." alone would be read from the page that called this
}

/** Pages link to each other by file name, and to the planner as "./". */
const file = path => FILES.has(path) ? path : "planner.html";

// ---- start ----

async function download(name, progress) {
  const reply = await fetch(name);
  if (!reply.ok) throw new Error(`${name} didn't load (${reply.status})`);
  const parts = [], reader = reply.body.getReader();
  for (let size = 0;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    progress(size += value.length);
  }
  return new Blob(parts).arrayBuffer();
}

try {
  const [program, sky] = await Promise.all([
    download("solver.wasm", () => {}),
    download("sky.json", size => { $("progress").value = size / TABLES_SIZE; }),
  ]);
  const pieces = JSON.parse(new TextDecoder().decode(sky)).map(piece => Uint8Array.from(atob(piece), c => c.charCodeAt(0)));
  const tables = await new Blob(pieces).arrayBuffer();
  const solver = new Solver(await WebAssembly.compile(program), tables);
  window.shell = { solver, theme, moved, file };
  frame.addEventListener("load", () => { $("loading").hidden = true; });
  addEventListener("hashchange", open);
  shown = "";
  open();
} catch (e) {
  $("progress").hidden = true;
  $("step").textContent = `This page couldn't start: ${e.message}. Reload it to try again.`;
}
