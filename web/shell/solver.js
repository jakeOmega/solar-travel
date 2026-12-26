// Answers the requests in app/API.md with copies of the solver in Web Workers.

const LONGEST_CACHE = 1400;      // replies, as in the server

/** How many trips to solve at once.  Each copy holds about 30 MB, which phones have less of. */
function copies() {
  const cores = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(matchMedia("(pointer: coarse)").matches ? 3 : 5, cores - 1));
}

export class Solver {
  #module; #tables;
  #waiting = [];                 // trips no worker has started
  #cache = new Map();            // whole replies, oldest first
  #helpers = [];

  constructor(module, tables) {
    this.#module = module;
    this.#tables = tables;
    // the first helper only answers quick questions about positions, so that maps don't wait for solves
    for (let i = 0; i <= copies(); i++) this.#helpers.push({ quick: i === 0, worker: null, job: null });
    this.#start(this.#helpers[0]);
    this.#start(this.#helpers[1]);
  }

  /**
   * Asks `method path`, with a body for POST.  `job.part(text)` gets the reply as it comes, then `job.end(status)`.
   * Returns a function that gives up on it.
   */
  ask(method, path, body, { part, end }) {
    const text = `${method} ${path}${body ? "\n" + body : ""}`, kept = this.#cache.get(text);
    const job = { text, quick: method === "GET", part, end, reply: "" };
    if (kept) {
      let wanted = true;
      queueMicrotask(() => { if (wanted) { part(kept); end(200); } });
      return () => { wanted = false; };
    }
    this.#waiting.push(job);
    this.#assign();
    return () => this.#drop(job);
  }

  #start(helper) {
    const worker = helper.worker = new Worker("worker.js");
    worker.onmessage = ({ data }) => {
      const job = helper.job;
      if (!job) return;          // it says it is ready
      if (data.part) { job.reply += data.part; job.part(data.part); }
      if (data.status) this.#finish(helper, data.status);
    };
    worker.onerror = e => {      // a copy that crashed can't be used again
      e.preventDefault();
      worker.terminate();
      helper.worker = null;
      if (helper.job) {
        helper.job.part(JSON.stringify({ error: "the solver stopped unexpectedly" }) + "\n");
        this.#finish(helper, helper.job.reply ? 200 : 400);
      }
    };
    worker.postMessage({ module: this.#module, tables: this.#tables });
  }

  #assign() {
    for (const helper of this.#helpers) {
      if (helper.job) continue;
      const at = this.#waiting.findIndex(job => job.quick === helper.quick);
      if (at < 0) continue;
      if (!helper.worker) this.#start(helper);
      [helper.job] = this.#waiting.splice(at, 1);
      helper.worker.postMessage(helper.job.text);
    }
  }

  #finish(helper, status) {
    const { text, reply, end } = helper.job;
    helper.job = null;
    if (status === 200 && !reply.includes('{"error":')) {
      this.#cache.set(text, reply);
      if (this.#cache.size > LONGEST_CACHE) this.#cache.delete(this.#cache.keys().next().value);
    }
    end(status);
    this.#assign();
  }

  #drop(job) {
    this.#waiting = this.#waiting.filter(j => j !== job);
    const helper = this.#helpers.find(h => h.job === job);
    if (!helper) return;
    helper.job = null;
    // a solve can't be interrupted, only its worker ended.  Quick answers are left to finish.
    if (helper.quick) helper.job = { ...job, part() {}, end() {} };
    else {
      helper.worker.terminate();
      helper.worker = null;
      this.#assign();
    }
  }
}
