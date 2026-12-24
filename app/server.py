"""Trip planner server: python app/server.py, then open http://localhost:8000

Serves the page in static/ and the JSON interface in API.md.  Each solve runs in its own
process, so a request the browser gives up on can be stopped straight away.
"""
import argparse
import errno
import importlib.util
import json
import multiprocessing as mp
import pathlib
import platform
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from multiprocessing.connection import wait
from urllib.parse import parse_qs, urlsplit

missing = [name for name in ("numpy", "jplephem", "naif_de440") if not importlib.util.find_spec(name)]
if missing:
    reqs = pathlib.Path(__file__).resolve().parent / "requirements.txt"
    sys.exit(f"""Can't start: this Python is missing {", ".join(missing)}.
To install what it needs, run:

    {sys.executable} -m pip install -r {reqs}

If that says there is no pip, or that the environment is externally managed, follow
"Run the trip planner" in README.md, which sets up a separate environment.""")

import solver_python as solver  # noqa: E402

STATIC = pathlib.Path(__file__).resolve().parent / "static"
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}
SOLVE_LIMIT_S = 300
CACHE_SIZE = 720          # ten travel-time maps, about 20 MB

ctx = mp.get_context("forkserver" if "forkserver" in mp.get_all_start_methods() else "spawn")
cache, cache_lock = {}, threading.Lock()


def work(query, pipe):
    """Runs in the solver process: one message per trip, then None."""
    try:
        solver.trips(query, lambda trip: pipe.send(("trip", trip)))
        pipe.send(("done", None))
    except Exception as e:
        pipe.send(("error", f"the solver failed: {type(e).__name__}: {e}"))
        raise


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        q = {k: v[-1] for k, v in parse_qs(url.query).items()}
        try:
            if url.path == "/api/catalog":
                self.reply(200, solver.catalog())
            elif url.path == "/api/orbits":
                self.reply(200, solver.orbits(q.get("date")))
            elif url.path == "/api/ephemeris":
                try:
                    days = float(q.get("days", ""))
                except ValueError:
                    raise solver.BadRequest("days must be a number") from None
                self.reply(200, solver.ephemeris(q.get("date"), days))
            elif url.path.startswith("/api/"):
                self.reply(404, {"error": "no such endpoint"})
            else:
                self.static(url.path)
        except solver.BadRequest as e:
            self.reply(400, {"error": str(e)})

    def do_POST(self):
        if urlsplit(self.path).path != "/api/trips":
            return self.reply(404, {"error": "no such endpoint"})
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size < 10000:
                raise solver.BadRequest("the request body is missing or too long")
            query = solver.check(json.loads(self.rfile.read(size)))
        except solver.BadRequest as e:
            return self.reply(400, {"error": str(e)})
        except ValueError:
            return self.reply(400, {"error": "the request body is not valid JSON"})
        self.solve(query)

    def solve(self, query):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        key = json.dumps(query, sort_keys=True)
        with cache_lock:
            lines = cache.get(key)
        if lines:
            self.wfile.write(b"".join(lines))
            return
        lines, start = [], time.monotonic()

        def line(obj):
            lines.append(json.dumps(obj, allow_nan=False, separators=(",", ":")).encode() + b"\n")
            self.wfile.write(lines[-1])

        ours, theirs = ctx.Pipe(duplex=False)
        job = ctx.Process(target=work, args=(query, theirs), daemon=True)
        job.start()
        theirs.close()
        try:
            while True:
                left = SOLVE_LIMIT_S - (time.monotonic() - start)
                ready = wait([ours, self.connection], timeout=max(0, left))
                if ours in ready:
                    try:
                        kind, value = ours.recv()
                    except EOFError:
                        kind, value = "error", "the solver stopped unexpectedly"
                    if kind == "trip":
                        line({"trip": value})
                        continue
                    if kind == "error":
                        line({"error": value})
                        return
                    line({"done": True, "seconds": round(time.monotonic() - start, 2)})
                    with cache_lock:
                        cache[key] = lines
                        while len(cache) > CACHE_SIZE:
                            cache.pop(next(iter(cache)))
                    return
                if not ready:
                    line({"error": f"stopped after {SOLVE_LIMIT_S} seconds without finishing"})
                    return
                if not self.connection.recv(4096):      # the browser hung up
                    return
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            pass
        finally:
            job.terminate()
            job.join()
            ours.close()

    def static(self, path):
        f = (STATIC / (path.lstrip("/") or "index.html")).resolve()
        if f.parent != STATIC or f.suffix not in TYPES or not f.is_file():
            return self.reply(404, {"error": "not found"})
        self.reply(200, f.read_bytes(), TYPES[f.suffix])

    def reply(self, status, body, kind="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body, allow_nan=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def log_request(self, code="-", size="-"):
        if int(code) >= 400:
            super().log_request(code, size)


def make_server(host="127.0.0.1", port=8000):
    ctx.set_forkserver_preload(["solver_python"])
    ThreadingHTTPServer.daemon_threads = True
    return ThreadingHTTPServer((host, port), Handler)


def own_address():
    """This machine's address on its network.  Connecting a UDP socket sends nothing."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1", help="0.0.0.0 to reach it from other devices")
    p.add_argument("--port", type=int, default=8000)
    a = p.parse_args()
    try:
        server = make_server(a.host, a.port)
    except OSError as e:
        if e.errno != errno.EADDRINUSE:
            raise
        sys.exit(f"Port {a.port} is already in use, perhaps by another copy of this server. "
                 f"Stop that one, or add --port {a.port + 1}")
    everywhere = a.host == "0.0.0.0"
    local = everywhere or a.host == "127.0.0.1"
    print(f"Trip planner running. Open http://{'localhost' if local else a.host}:{a.port}")
    if everywhere:
        print(f"If that doesn't load, try http://{own_address()}:{a.port}")
    elif local and "microsoft" in platform.release().lower():
        print("If your Windows browser can't reach it, stop this with Ctrl+C and add --host 0.0.0.0")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
