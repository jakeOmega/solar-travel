"""Build the web version, which needs no server, into web/dist: python3 web/build.py

It needs Rust with the WebAssembly target: rustup target add wasm32-unknown-unknown
"""
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOP, DIST, PAGES = HERE.parent, HERE / "dist", HERE.parent / "app/static"
# what the pages say when the server is gone, and what fits here
WORDING = [("Check that the server is still running, then", "Reload the page, or"),
           ("Start the server, then reload this page.", "Reload this page to try again.")]


def swap(text, old, new, where):
    if old not in text:
        sys.exit(f"{where} no longer has: {old}")
    return text.replace(old, new)


shutil.rmtree(DIST, ignore_errors=True)
DIST.mkdir()
# pages keep slow trips until the solver, or the positions it reads, change
sources = [*sorted((TOP / "backend/src").iterdir()), *sorted((HERE / "solver").iterdir()), TOP / "backend/data/planets.bin", TOP / "prototype/small-bodies.bin"]
build = hashlib.sha256(b"".join(p.read_bytes() for p in sources)).hexdigest()[:16]
subprocess.run(["rustc", "-O", "--edition", "2024", "--crate-type", "cdylib", "--target", "wasm32-unknown-unknown",
                "-C", "lto", "-C", "codegen-units=1", "-C", "strip=symbols", "-C", "link-arg=-zstack-size=4194304",
                HERE / "solver/lib.rs", "-o", DIST / "solver.wasm"], check=True, env=os.environ | {"SOLVER_BUILD": build})
subprocess.run([sys.executable, HERE / "pack.py", DIST / "sky.json",
                TOP / "backend/data/planets.bin", TOP / "prototype/small-bodies.bin"], check=True)

for path in PAGES.iterdir():
    text = path.read_text()
    if path.suffix == ".html":
        text = swap(text, "</head>", '<script src="page.js"></script>\n</head>', path.name)
    for old, new in WORDING:
        text = text.replace(old, new)
    if "server is" in text or "the server," in text:
        sys.exit(f"{path.name} mentions the server in words that WORDING lacks")
    (DIST / ("planner.html" if path.name == "index.html" else path.name)).write_text(text)
for path in (HERE / "shell").iterdir():
    shutil.copy(path, DIST / path.name)

shell = DIST / "shell.js"
shell.write_text(swap(shell.read_text(), "TABLES_SIZE", str((DIST / "sky.json").stat().st_size), "shell.js"))
total = sum(p.stat().st_size for p in DIST.iterdir())
print(f"{DIST}: {len(list(DIST.iterdir()))} files, {total / 1e6:.1f} MB")
