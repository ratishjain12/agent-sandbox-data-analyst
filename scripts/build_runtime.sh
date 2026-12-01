#!/usr/bin/env bash
# Builds build/runtime.zip for AgentCore Runtime direct code deployment (arm64 Linux, Python 3.12).
set -euo pipefail
cd "$(dirname "$0")/.."

rm -rf build && mkdir -p build/package
uv export --frozen --no-dev --no-hashes --no-emit-project --quiet > build/requirements.txt
# AgentCore Runtime is arm64-only, so install Linux arm64 wheels regardless of the build machine.
uv pip install --quiet --python-platform aarch64-manylinux2014 --python-version 3.12 \
  --only-binary=:all: --target build/package -r build/requirements.txt
cp -r main.py analyst build/package/
find build/package -name '__pycache__' -type d -prune -exec rm -rf {} +
(cd build/package && zip -qr ../runtime.zip .)
echo "build/runtime.zip $(du -h build/runtime.zip | cut -f1)"
