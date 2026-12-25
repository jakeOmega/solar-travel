# Can the backend be written in Rattle?

Yes. Everything the trip planner's backend needs was compiled and run in
[Anthropic's Rattle](https://github.com/anthropics/rattle) at commit `3237c14`, on 25 December 2026.
This folder has the test programs.

## Recommendation

Write the whole backend in Rattle, as ordinary Rust in `.rs` files (Rattle's "Rust dialect"). It would
serve the four endpoints of the trip planner's `app/API.md` and its static files, with no other
language in between. The pages stay in JavaScript. Preparing the planet position tables stays in Python,
because the JPL files come from Python packages and the tables rarely change.

The same source also builds with `rustc`. That gives a second compiler to check results against, and
a way out if Rattle becomes a problem, so Rust is the language to switch to if we ever need one.

## What was run

| Need | Result in Rattle |
|---|---|
| 64-bit floats, square root, trig, logs, powers | Works. 93 of 96 results equal Rust's bit for bit, and 3 differ in the last bit. |
| Orbit integration (RK4 with thrust), Kepler's equation | Bit-identical to Rust after 2 million steps |
| JPL positions (Chebyshev series of DE421, read from a file) | Same as Rust in every printed digit, and as NumPy to about 15 digits |
| Matrix solves, sorting, hash maps, threads, channels | Output identical to Rust |
| HTTP server with JSON, streamed line by line | Works, on the standard library's sockets |
| Called from C | Works, so Python or Node could load it too (not tried) |

Speed, on a 4-core 2.3 GHz Xeon, median of five runs:

| | Rattle, optimized | Rust, `-O` | Rust, tuned to this CPU | Rattle, unoptimized |
|---|---|---|---|---|
| One RK4 step | 60 ns | 75 ns | 77 ns | 688 ns |
| One Kepler solve | 158 ns | 259 ns | 245 ns | 1,858 ns |

These are two small loops, so they show that speed is not an obstacle, not that Rattle is faster in general.

## Costs and limits

- **The compiler has to be built from source.** That took about 5 hours on 4 cores and 15 GB of memory. The
  result is saved in the project's files as `rattle/rattle-toolchain-3237c14.tar.xz` (37 MB), so nobody
  needs to repeat it. Rebuilding a program with it takes about 6 seconds.
- **It runs only on x86-64 Linux** with AVX2. That includes WSL. A built program is one static file.
- **Rattle is an unmaintained research preview** that its authors say not to use in production. That is
  fine for a server on your own machine, but not for a public one.
- **There are no packages.** HTTP parsing and JSON have to be written by hand, and there is no TLS.
- **Nothing here was proved.** These builds skip Rattle's proof checker, so they show that Rattle works as a
  language, not that the solver is correct. Without proofs, Rattle makes no safety promises.
  Proving a small part, such as the flight-time bounds, would be a separate experiment.

## Running it

```sh
tar xJf rattle-toolchain-3237c14.tar.xz
rattle-toolchain/rattle-build features/src/main.rs features-demo && ./features-demo
rattle-toolchain/rattle-build probe/src/main.rs probe-demo && ./probe-demo integrate 2000000
```

`probe-demo ephemeris FILE JD` and `probe-demo serve FILE` need a table from `probe/make-positions.py`, which
reads the PyPI package `de421`. `c-call/` is the program that calls Rattle from C; Rattle's
`compiler/backend/abi/ffi/README.md` has the link steps.

`build-toolchain.sh` has the steps that built the compiler. On a machine with under 32 GB of memory, add
swap first. Rattle's stage 0 can also compile a program directly, but don't use that: its small backend has
no square root or sockets, so the program links and then crashes.
