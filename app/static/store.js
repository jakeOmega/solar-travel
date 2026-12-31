// Keeps slow trips in this browser, so that a long animation can go on after a reload, a crash or a closed page.
// Browsers may refuse, or clear this whenever they like.  Everything still works then, only without the head start.
const DAYS = 30;

const settled = ask => new Promise((done, fail) => { ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });

/** build: a name for the solver, since another one may find other trips.  What is kept under other names is dropped. */
export class Store {
  #db; #build;

  constructor(build) {
    this.#build = build;
    this.#db = build ? this.#open().catch(() => null) : Promise.resolve(null);
  }

  async #open() {
    const ask = indexedDB.open("solar-travel", 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore("trips").createIndex("saved", "saved");
    const db = await settled(ask), trips = db.transaction("trips", "readwrite").objectStore("trips");
    trips.delete(IDBKeyRange.upperBound(this.#build, true));
    trips.delete(IDBKeyRange.lowerBound(this.#build + "\uffff"));
    const old = trips.index("saved").openKeyCursor(IDBKeyRange.upperBound(Date.now() - DAYS * 86400000));
    old.onsuccess = () => { if (old.result) { trips.delete(old.result.primaryKey); old.result.continue(); } };
    return db;
  }

  /** What was kept under each of these keys, or undefined. */
  async recall(keys) {
    try {
      const trips = (await this.#db).transaction("trips").objectStore("trips");
      return (await Promise.all(keys.map(key => settled(trips.get(this.#build + key))))).map(found => found?.value);
    } catch { return keys.map(() => undefined); }
  }

  async keep(key, value) {
    try { (await this.#db).transaction("trips", "readwrite").objectStore("trips").put({ value, saved: Date.now() }, this.#build + key); }
    catch { /* no room, or not allowed */ }
  }
}
