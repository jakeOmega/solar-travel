# Web version

The whole app without a server, to share as a claude.ai artifact or host as plain files. The solver in `backend/src`
is compiled to WebAssembly and runs in Web Workers on the visitor's own device. The pages are the ones in
`app/static`, unchanged except for two messages that mention the server.

Live copy: https://claude.ai/artifact/3K89Lsp2jVcYfMZtbWETyk (private until Jake shares it).

    rustup target add wasm32-unknown-unknown    # once
    python3 web/build.py                        # writes web/dist
    python3 -m http.server -d web/dist 8001     # to try it at http://localhost:8001

The artifact is a copy, so a change to the solver or the pages reaches it only when `web/dist` is built and
published to it again.

| File | What it does |
|---|---|
| `solver/` | The solver's WebAssembly interface, and stand-ins for the clock and the file reading |
| `pack.py` | Packs the position tables, rounded to a metre, from 20 MB into 10 MB of text |
| `shell/shell.js` | The outer page. It loads the solver once and shows each page in a frame |
| `shell/solver.js`, `shell/worker.js` | Answers requests with up to five solves at once |
| `shell/page.js` | Runs first in each page and passes its requests, links and address to the outer page |
| `shell/address.js` | Writes a page's address in the few characters claude.ai allows in a link |

A solve can't be interrupted, so giving up on one ends its worker and starts another.

## Checking it

After a build, with `./run.sh` going for the first one:

    node web/compare.mjs http://localhost:8000 150    # random trips against the server
    node web/test_pages.mjs                           # every page in Chromium, needs Playwright
