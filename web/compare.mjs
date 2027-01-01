// Compares the web solver with a running server on random trips: node web/compare.mjs [URL] [COUNT] [SEED]
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";

const [url = "http://localhost:8000", count = 200, seed = 1] = process.argv.slice(2);
const dist = new URL("dist/", import.meta.url);

// the browser's worker, with the few names it uses
const worker = new Worker(`
  const { parentPort } = require("node:worker_threads");
  globalThis.postMessage = m => parentPort.postMessage(m);
  parentPort.on("message", data => onmessage({ data }));
  ${readFileSync(new URL("worker.js", dist), "utf8")}`, { eval: true });
const next = () => new Promise((done, fail) => { worker.once("message", done); worker.once("error", fail); });
worker.setMaxListeners(0);

const tables = Buffer.concat(JSON.parse(readFileSync(new URL("sky.json", dist), "utf8")).map(piece => Buffer.from(piece, "base64")));
const ready = next();
worker.postMessage({ module: new WebAssembly.Module(readFileSync(new URL("solver.wasm", dist))), tables });
await ready;

function here(request) {
  let text = "";
  return new Promise((done, fail) => {
    const take = m => {
      if (m.part) text += m.part;
      else { worker.off("message", take); worker.off("error", fail); done(text); }
    };
    worker.on("message", take);
    worker.once("error", fail);
    worker.postMessage(request);
  });
}

let state = +seed;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;   // the same trips every time
const between = (low, high) => +(low * (high / low) ** random()).toPrecision(4);

for (const path of ["/api/catalog", "/api/orbits?date=2026-12-24", "/api/ephemeris?date=1977-08-20&days=4000", "/api/ephemeris?date=2026-12-24&days=600&from=170000", "/api/orbits?date=nonsense"]) {
  const a = await (await fetch(url + path)).text(), b = await here("GET " + path);
  const x = numbers(a), y = numbers(b), apart = x.length === y.length ? Math.max(0, ...x.map((v, i) => Math.abs(v - y[i]))) : Infinity;
  console.log(path, a.trim() === b.trim() ? "same" : apart < 1e-5 ? `within ${apart.toExponential(0)} AU` : `DIFFERENT by ${apart}`);
}
function numbers(text) { return (text.match(/-?\d+(\.\d+)?(e-?\d+)?/g) ?? []).map(Number); }

const catalog = JSON.parse(await here("GET /api/catalog")), bodies = [...catalog.bodies, ...catalog.distant].map(b => b.id);
let same = 0, times = [0, 0];
for (let i = 0; i < +count; i++) {
  const origin = bodies[Math.floor(random() * bodies.length)];
  let destination = origin;
  while (destination === origin) destination = bodies[Math.floor(random() * bodies.length)];
  const year = 1950 + Math.floor(random() * 180), month = 1 + Math.floor(random() * 12), pad = n => String(n).padStart(2, "0");
  const body = JSON.stringify({ origin, destination, date: `${year}-${pad(month)}-${pad(1 + Math.floor(random() * 28))}`,
    dv_km_s: between(8, 1e5), accel_g: between(0.02, 1000), may_wait: random() < 0.7, stop: i % 3 > 0 });
  const replies = [await (await fetch(url + "/api/trips", { method: "POST", body })).text(), await here("POST /api/trips\n" + body)];
  const [a, b] = replies.map((reply, k) => {
    const lines = reply.trim().split("\n").map(l => JSON.parse(l));
    times[k] += lines.at(-1).seconds ?? 0;
    const trips = lines.flatMap(l => l.trip ?? []);
    return trips.sort((x, y) => x.arrive_day - y.arrive_day)[0] ?? { arrive_day: Infinity, kind: lines.at(-1).error ?? "none" };
  });
  if (a.kind === b.kind && a.model === b.model && (a.arrive_day === b.arrive_day || Math.abs(b.arrive_day / a.arrive_day - 1) < 1e-4)) same++;
  else console.log(body, "\n  server", a.kind, a.model, a.arrive_day, "\n  web   ", b.kind, b.model, b.arrive_day);
}
console.log(`${same} of ${count} trips agree to 0.01%. Seconds: server ${times[0].toFixed(1)}, web ${times[1].toFixed(1)}`);
worker.terminate();
