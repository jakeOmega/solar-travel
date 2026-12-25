#!/bin/sh
# Starts the trip planner's Rattle server.  Options are passed on, such as --host 0.0.0.0 or --port 8001.
here=$(cd "$(dirname "$0")" && pwd) || exit 1
server=$here/backend/bin/solar-travel

if [ "$(uname -s) $(uname -m)" = "Linux x86_64" ] && grep -qw avx2 /proc/cpuinfo; then
    exec "$server" "$@"
fi

# Rattle only targets 64-bit Intel and AMD Linux with AVX2.  The same source also builds as Rust.
echo "The ready-made server needs 64-bit Linux on an Intel or AMD processor with AVX2."
if command -v rustc >/dev/null; then
    echo "Building it with Rust for this computer instead."
    server=$here/backend/bin/solar-travel-rust
    rustc -O --edition 2024 "$here/backend/src/main.rs" -o "$server" && exec "$server" "$@"
else
    echo "Use the Python version, app/server.py, or install Rust from https://rustup.rs and run this again."
fi
exit 1
