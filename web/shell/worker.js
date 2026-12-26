// One copy of the solver.  It gets {module, tables} once, then requests as text, one at a time.
// It answers with {part} for each piece of a reply and {status} at its end.

let solver;

/** Copies bytes to memory that the solver frees. */
function give(bytes) {
  const at = solver.room(bytes.length);
  new Uint8Array(solver.memory.buffer, at, bytes.length).set(bytes);
  return [at, bytes.length];
}

onmessage = async ({ data }) => {
  if (data.module) {
    const page = {
      now: () => performance.now(),
      emit: (at, length) => postMessage({ part: new TextDecoder().decode(new Uint8Array(solver.memory.buffer, at, length)) }),
    };
    solver = (await WebAssembly.instantiate(data.module, { page })).exports;
    if (!solver.load(...give(new Uint8Array(data.tables)))) throw new Error("the position tables are damaged");
    postMessage({ ready: true });
  } else {
    postMessage({ status: solver.answer(...give(new TextEncoder().encode(data))) });
  }
};
