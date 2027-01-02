// Opens every page of web/dist in a browser and checks that it solves: node web/test_pages.mjs [SCREENSHOT_FOLDER]
// Needs Playwright with Chromium.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const [shots] = process.argv.slice(2), dist = fileURLToPath(new URL("dist/", import.meta.url));
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", wasm: "application/wasm" };
const files = createServer(async (q, r) => {
  const name = new URL(q.url, "http://x").pathname.slice(1) || "index.html";
  const content = await readFile(dist + name).catch(() => null);
  r.writeHead(content ? 200 : 404, { "Content-Type": TYPES[name.split(".").pop()] ?? "application/octet-stream" }).end(content);
});
await new Promise(done => files.listen(0, done));
const home = `http://localhost:${files.address().port}/`;
const browser = await chromium.launch();

/** Opens an address and gives the page inside it once `ready`, a test run in that page, holds. */
async function visit(hash, ready, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options }), wrong = [];
  page.on("pageerror", e => wrong.push(e.message));
  page.on("console", m => m.type() === "error" && wrong.push(m.text()));
  await page.goto(home + hash);
  const inner = () => page.frames().find(f => f !== page.mainFrame());
  const until = async test => {
    const end = Date.now() + 40000;
    while (!await inner()?.evaluate(test).catch(() => false)) {
      if (Date.now() > end) throw new Error(`${hash}: timed out. ${wrong} ${await inner()?.evaluate(() => document.body.innerText).catch(() => "")}`);
      await page.waitForTimeout(100);
    }
  };
  await until(ready);
  return { page, inner, until, wrong };
}

const big = "/\\d (days|years|hours)/.test(document.querySelector('.big')?.textContent)";
const status = "document.querySelector('#status')?.textContent";
const tests = {
  async planner() {
    const v = await visit("#planner-origin-3dearth-26destination-3dsaturn-26date-3d2026-2d12-2d24-26dv-5fkm-5fs-3d14-26accel-5fg-3d3", big);
    assert.equal(await v.inner().evaluate(() => document.querySelector("#destination").value), "saturn");
    await v.until("!/ing/.test(document.querySelector('#status').textContent)");
    // the typical case takes longer
    await v.until("/^Typically about .*(days|years).*Arrives/.test(document.querySelector('.typical').textContent)");
    // a change shows in the address, and a click on a page link goes there
    await v.inner().selectOption("#destination", "mars");
    await v.page.waitForFunction(() => location.hash.includes("destination-3dmars"));
    await v.until(big);
    return v;
  },
  async star() {
    const v = await visit("#planner-origin-3dearth-26destination-3dalpha-2dcentauri-26date-3d2026-2d12-2d26-26dv-5fkm-5fs-3d300000-26accel-5fg-3d1", big);
    await v.until("/gets to Neptune/.test(document.querySelector('#scale').textContent)");
    assert.match(await v.inner().evaluate(() => document.querySelector(".big").textContent), /^9\.8\d years$/);
    return v;
  },
  async moons() {
    const v = await visit("#planner-origin-3dio-26destination-3dcallisto-26date-3d2027-2d01-2d01-26dv-5fkm-5fs-3d20-26accel-5fg-3d1", big);
    await v.until("!/ing/.test(document.querySelector('#status').textContent)");
    assert.match(await v.inner().evaluate(() => document.querySelector("#speed-title").textContent), /Jupiter/);
    return v;
  },
  async tomoon() {
    // from a trip that ends over a century on to one around a planet
    const v = await visit("#planner-origin-3dearth-26destination-3dmars-26date-3d2027-2d01-2d01-26accel-5fg-3d3-26goal-3dleast-26low-5forbits-3dtrue", "document.querySelector('.big')");
    await v.until("/^Solved/.test(document.querySelector('#status').textContent)");
    await v.inner().selectOption("#destination", "moon");
    await v.until("/^Solved/.test(document.querySelector('#status').textContent) && /to the Moon/.test(document.querySelector('#answer').textContent)");
    return v;
  },
  async moonpasses() {
    const v = await visit("#planner-origin-3dio-26destination-3dearth-26date-3d2027-2d01-2d01-26dv-5fkm-5fs-3d20-26accel-5fg-3d1", big);
    await v.until("/^Solved/.test(document.querySelector('#status').textContent)");
    assert.match(await v.inner().evaluate(() => document.querySelector("#log").textContent), /on the way out.*1\. Europa, \d+ Jan 2027; 2\. /);
    return v;
  },
  async links() {
    const v = await visit("", big);
    await v.inner().click("#to-reach");
    await v.page.waitForFunction(() => location.hash.startsWith("#reach"));
    await v.until("document.querySelector('#to-planner')");
    await v.inner().click("#to-planner");
    await v.page.waitForFunction(() => location.hash.startsWith("#planner"));
    await v.until(big);
    const popup = v.page.waitForEvent("popup");
    await v.page.evaluate(() => { location.hash = "#missions"; });
    await v.until("[...document.querySelectorAll('a')].some(a => a.textContent === 'Source')");
    await v.inner().locator("a", { hasText: "Source" }).first().click();
    await (await popup).close();
    return v;
  },
  dark: async () => {
    const v = await visit("", big, { colorScheme: "light" });
    const colour = () => v.inner().evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await colour(), "rgb(247, 249, 251)");
    await v.page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    assert.equal(await colour(), "rgb(16, 24, 32)");
    return v;
  },
  async orbits() {
    const v = await visit("#planner-origin-3dearth-26destination-3dmars-26date-3d2026-2d12-2d26-26dv-5fkm-5fs-3d20", big);
    const text = id => v.inner().evaluate(id => document.querySelector(id).textContent, id);
    await v.inner().check("#low-orbits");
    await v.inner().fill("#orbit-mars", "400");
    await v.until("/Mars 400 km/.test(document.querySelector('#notes').textContent)");
    await v.page.waitForTimeout(500);
    await v.page.reload();                       // the altitude survives in the address
    await v.until("/Mars 400 km/.test(document.querySelector('#notes')?.textContent)");
    await v.inner().selectOption("#goal", "least");
    await v.until("/km.s$/.test(document.querySelector('.big')?.textContent) && /Solved/.test(" + status + ")");
    assert(Math.abs(parseFloat(await text(".big")) - 5.6) < 0.2, await text(".big"));
    return v;
  },
  surface: async () => {
    const v = await visit("#surface-way-3dland-26body-3dmars", "/km.s$/.test(document.querySelector('.big')?.textContent)");
    const text = id => v.inner().evaluate(id => document.querySelector(id).textContent, id);
    assert.match(await text("#parts"), /Dropping out of orbit.*Stopping at the ground/);
    await v.inner().selectOption("#way", "launch");
    await v.inner().selectOption("#body", "earth");
    await v.until("/^8\\.\\d+ km.s$/.test(document.querySelector('.big').textContent)");
    await v.page.waitForFunction(() => location.hash.includes("body-3dearth"));
    assert.match(await v.inner().evaluate(() => document.querySelector(".typical").textContent), /^Typically about 8\.\d+ km\/s$/);
    await v.inner().click("#whole");
    await v.until("[...document.querySelectorAll('#everywhere td button')].length === 74");
    // on to a trip that takes off here and lands there
    await v.inner().click("#to-planner");
    await v.until("/Take off from Earth/.test(document.querySelector('#log')?.textContent)");
    await v.inner().check("#to-surface");
    await v.until("/Land on Mars/.test(document.querySelector('#log').textContent)");
    await v.inner().uncheck("#low-orbits");
    await v.until("!/Take off|Land on/.test(document.querySelector('#log').textContent) && !document.querySelector('#to-surface').checked");
    return v;
  },
  vehicles: async () => {
    const v = await visit("#vehicles", "document.querySelector('#ascent dl')");
    const text = id => v.inner().evaluate(id => document.querySelector(id).textContent, id);
    assert.match(await text("#ascent"), /Nuclear shuttle takes it to.*Best case.*Typical.*Kept to land again/);
    await v.until("/lands and gets back to that orbit/.test(document.querySelector('#descent').textContent)");
    await v.inner().fill("#name", "Test ship");
    await v.inner().fill("#payload", "55");
    await v.inner().click("#save");
    assert.match(await text("#state"), /^Saved$/);
    await v.page.reload();                       // it is kept, and the address still names it
    await v.until("/^Saved$/.test(document.querySelector('#state').textContent) && document.querySelector('#ascent dl')");
    await v.inner().click("#add-bottom");
    assert.match(await text("#state"), /^Changed since/);
    await v.inner().click("#stages li:last-child header button:last-child");
    assert.match(await text("#state"), /^Saved$/);
    // claude.ai saves files for the page, and a file brings vehicles back
    await v.page.evaluate(() => { window.claude = { use: async () => ({ save: async file => { window.kept = await file.data.text(); } }) }; });
    await v.inner().click("#export");
    await v.page.waitForFunction(() => window.kept);
    await v.inner().click("#delete");
    assert.equal(await v.inner().evaluate(() => document.querySelectorAll("#saved button").length), 0);
    await v.inner().setInputFiles("#file", { name: "vehicles.json", mimeType: "application/json", buffer: Buffer.from(await v.page.evaluate(() => window.kept)) });
    await v.until("document.querySelectorAll('#saved button').length === 1 && document.querySelector('#ascent dl')");
    // a second engine in the same stage, which breathes air
    await v.inner().selectOption(".air select", "nuclear-jet");
    await v.until("/Saved by breathing air.*Rocket starts/.test(document.querySelector('#ascent').textContent)  || document.querySelectorAll('.air input').length === 8");
    await v.inner().selectOption(".air select", "");
    assert.match(await text("#state"), /^Saved$/);
    await v.inner().click("#examples button:nth-child(5)");
    await v.until("/Saved by breathing air.*Rocket starts.*km up/.test(document.querySelector('#ascent').textContent)");
    await v.inner().selectOption(".air select", "antimatter-jet");
    assert.equal(await v.inner().evaluate(() => [...document.querySelectorAll(".air label")].find(l => /^Heat/.test(l.textContent)).querySelector("input").value), "5,000");
    await v.inner().fill(".air label:has-text('Heat the ship') input", "200");
    await v.until("/(Heat|The pressure) of the air holds it back/.test(document.querySelector('#ascent').textContent)");
    await v.inner().fill("#press", "60");
    await v.until("/vehicle=[^&]*_0-60_/.test(document.querySelector('#to-ground').href) && /You can|Saved by breathing air/.test(document.querySelector('#ascent').textContent)");
    await v.inner().click("#to-ground");
    await v.until("document.querySelector('#most').value === '60'");
    await v.until("/You can change that in the builder/.test(document.querySelector('#notes')?.textContent) && /Rocket starts/.test(document.querySelector('#answer')?.textContent) && /Saved by breathing air/.test(document.querySelector('#parts').textContent)");
    await v.inner().click("#edit-vehicle");
    await v.until("document.querySelectorAll('#saved button').length === 1 && document.querySelector('#ascent dl')");
    await v.inner().click("#saved button");
    await v.until("document.querySelector('#name').value === 'Test ship' && document.querySelector('#ascent dl')");
    // on to a trip that the launcher starts
    await v.inner().click("#to-planner");
    await v.until("/Take off from Earth on Nuclear shuttle/.test(document.querySelector('#log')?.textContent)");
    assert.match(await text("#log"), /Drops Departure stage/);
    await v.inner().click("#log a");
    await v.until("/^8.\\d+ km.s$/.test(document.querySelector('.big')?.textContent) && /Kept to land again/.test(document.querySelector('#answer').textContent)");
    // the ship carries a lander, which a trip that lands uses
    await v.inner().selectOption("#way", "land");
    await v.inner().selectOption("#body", "mars");
    await v.until("/Getting back up takes/.test(document.querySelector('#answer').textContent)");
    await v.inner().click("#to-planner");
    await v.until("/Land on Mars with Mars lander.*stays in orbit.*can come back up/.test(document.querySelector('#log')?.textContent)");
    return v;
  },
  phone: () => visit("", big, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }),
  map: () => visit("#map", "/All \\d+ trips solved/.test(" + status + ")"),
  least: async () => {
    const v = await visit("#map-by-3ddv-26flybys-3dfalse-26date-3d2026-2d12-2d26", "/All \\d+ trips solved/.test(" + status + ")");
    assert.match(await v.inner().evaluate(() => document.querySelector("#table-title").textContent), /^Minimum delta-v in km\/s/);
    assert.equal(await v.inner().evaluate(() => document.querySelector("#by").value), "dv");
    await v.inner().check("#low-orbits");
    await v.until("/All \\d+ trips solved/.test(" + status + ") && /low_orbits=true/.test(location.hash)");
    // taking off and landing come on top of the same trips
    const cell = () => v.inner().evaluate(() => { const at = [...document.querySelectorAll("#table thead th")].findIndex(h => h.textContent === "Mars"); return +[...document.querySelectorAll("#table tbody tr")].find(r => r.firstChild.textContent === "Earth").children[at + 1].textContent; });
    const space = await cell();
    await v.inner().check("#from-surface");
    await v.inner().check("#to-surface");
    await v.until("/to_surface=true/.test(location.hash) && /Take off\\s*Land/.test(document.querySelector('#from').innerText)");
    assert(Math.abs(await cell() - space - 8.43 - 0.97) < 0.15, `${space}, then ${await cell()}`);
    await v.inner().uncheck("#from-surface");
    await v.inner().uncheck("#to-surface");
    await v.until("!/surface/.test(location.hash)");
    assert.equal(await cell(), space);
    await v.inner().check("#typical");
    await v.until("/typical=true/.test(location.hash)");
    assert(Math.abs(await cell() / space - 1.05) < 0.005, `${space}, then ${await cell()}`);
    await v.inner().uncheck("#typical");
    await v.inner().fill("#orbit-all", "35,786");
    await v.until("/orbit_km=35786/.test(location.hash) && /All \\d+ trips solved/.test(" + status + ")");
    assert.match(await v.inner().evaluate(() => document.querySelector("#notes").textContent), /circular orbits 35,786 km up/);
    await v.inner().fill("#orbit-all", "");
    await v.inner().check("#flybys");
    await v.until("/no flybys yet/.test(" + status + ")");
    await v.inner().selectOption("#by", "time");
    await v.until("/All \\d+ trips solved/.test(" + status + ") && /^Travel times/.test(document.querySelector('#table-title').textContent)");
    return v;
  },
  windows: async () => {
    const v = await visit("#map-by-3ddv-26may-5fwait-3dfalse-26exact-3dtrue-26bodies-3dearth-2cmars-2cjupiter-26date-3d2028-2d01-2d01-26every-3d20", "/All \\d+ trips solved/.test(" + status + ")");
    await v.inner().click("#animate");
    await v.until("document.querySelector('#film').classList.contains('ready')");
    const list = await v.inner().evaluate(() => document.querySelector("#film-jumps").innerText);
    assert.match(list, /^Launch windows from Earth\n+Mars\n+.*(Nov|Dec) 2028: 6\.?\d* km/);
    // the route of a window, in the planner on top of the map, costs what the map says
    const address = await v.page.evaluate(() => location.hash);
    await v.inner().click(".launch button + button");
    const trip = v.inner().frameLocator ? v.inner().frameLocator("#route-page") : v.inner().locator("#route").contentFrame();
    await trip.locator("#status", { hasText: /^Solved/ }).waitFor({ state: "attached" });
    const said = await v.inner().evaluate(() => document.querySelector(".routebar span").textContent), cost = await trip.locator(".big").innerText();
    assert(said.startsWith(cost + " on the map"), `${said}, but ${cost}`);
    assert.equal(await trip.locator(".pending").count(), 0);
    assert.equal(await v.page.evaluate(() => location.hash), address);
    await v.inner().click(".routebar button");
    await v.until("!document.querySelector('#route') && document.querySelector('#film').classList.contains('ready')");
    await v.inner().selectOption("#ways", "back");
    // which trips get flybys changes with this, so the map is solved again
    await v.until("/All \\d+ trips/.test(" + status + ") && /Only trips to Earth/.test(document.querySelector('#notes').textContent) && !document.querySelector('#animate').disabled");
    await v.inner().click("#animate");
    await v.until("/^Launch windows to Earth/.test(document.querySelector('#film-jumps').innerText)");
    // claude.ai saves files for the page
    await v.page.evaluate(() => { window.claude = { use: async () => ({ save: async file => { window.kept = [file.filename, file.data.size]; } }) }; });
    await v.inner().click("#save");
    await v.until("document.querySelector('#saved a')");
    await v.inner().click("#saved a");
    await v.until("/Saved/.test(document.querySelector('#saved').textContent)");
    const [name, size] = await v.page.evaluate(() => window.kept);
    assert(name === "solar-system-map-2028-01-01.gif" && size > 20000, `${name}, ${size}`);
    return v;
  },
  pairs: async () => {
    const v = await visit("#map-by-3ddv-26may-5fwait-3dfalse-26exact-3dtrue-26every-5fpair-3dtrue-26bodies-3dvenus-2cearth-2cmars-2cjupiter-26date-3d2028-2d01-2d01-26span-3d91-26every-3d30", "/All \\d+ trips solved/.test(" + status + ")");
    assert(!/Only trips from/.test(await v.inner().evaluate(() => document.querySelector("#notes").textContent)));
    await v.inner().click("#animate");
    await v.until("document.querySelector('#film').classList.contains('ready')");
    // after a reload the trips come from the browser's own store, so this map no longer goes without flybys for a time
    await v.page.reload();
    await v.until("/All \\d+ trips/.test(" + status + ") && !document.querySelector('#animate').disabled");
    const again = Date.now();
    await v.inner().click("#animate");
    await v.until("document.querySelector('#film').classList.contains('ready')");
    assert(Date.now() - again < 1500, `${Date.now() - again} ms`);
    return v;
  },
  slow: async () => {
    // the trip without flybys shows first, and says so
    const v = await visit("#planner-goal-3dleast-2dnow-26origin-3dpluto-26destination-3duranus-26date-3d2027-2d03-2d01", "/^No flybys yet/.test(document.querySelector('#answer .pending')?.textContent) && document.querySelector('#readout .pending')");
    await v.until("!document.querySelector('.pending') && /Flyby of Neptune/.test(document.querySelector('#answer').textContent)");
    return v;
  },
  tour: () => visit("#tour", "document.querySelector('.big') && " + big),
  race: () => visit("#race", "/\\d (days|years|hours)/.test(document.body.innerText)"),
  launch: () => visit("#launch", "/\\d (days|years)/.test(document.querySelector('aside')?.innerText)"),
  reach: () => visit("#reach", "/\\d (days|years)/.test(document.querySelector('aside')?.innerText)"),
  missions: () => visit("#missions-cassini", "/Cassini/.test(document.body.innerText) && document.querySelectorAll('canvas').length > 0 && !/olving/.test(document.body.innerText)"),
};
let failed = 0;
const left = Object.entries(tests);
async function run() {
  for (let next; next = left.shift();) {
    const [name, test] = next, start = Date.now();
    try {
      const v = await test();
      assert.deepEqual(v.wrong, []);
      if (shots) await v.page.screenshot({ path: `${shots}/${name}.png` });
      await v.page.close();
      console.log(`ok   ${name} ${((Date.now() - start) / 1000).toFixed(1)} s`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}: ${e.message.slice(0, 1500)}`);
    }
  }
}
await Promise.all([run(), run()]);
await browser.close();
files.close();
process.exit(failed ? 1 : 0);
