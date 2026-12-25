#!/bin/bash
# build-toolchain.sh REPO STEP: builds Rattle's compiler from a clone of github.com/anthropics/rattle.
# STEP is 0, 1 or 2, run in that order. These are the steps of Rattle's own bootstrap.sh, cut so that
# each can be resumed, and stopping at the first compiler that has the optimizer (its stage 2).
set -euo pipefail
cd "$1/rattle"
source bootstrap/steps.sh
export ANTT_CACHE_DIR=$PWD/build/stage1/antt-cache
mkdir -p build/stage1/bootstrap.work build/stage2
case $2 in
0) (cd ../antt && rustup target add x86_64-unknown-linux-musl)
   build_antt; generate_sources; bootstrap/mounts/generate.sh ;;
1) compile_with_antt build/stage1/bootstrap ;;
2) compile_with_prover build/stage1/bootstrap build/stage2; build_image
   link build/stage1/bootstrap build/stage2 rattle --image $image ;;
*) echo "error: STEP is 0, 1 or 2" >&2; exit 2 ;;
esac
