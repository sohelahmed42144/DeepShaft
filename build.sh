#!/bin/bash
# ============================================================
# DeepShaft — Cloudflare Pages build script
# ============================================================
# Copies ONLY static web files to dist/.
# Everything else (functions/, node_modules, config files, docs)
# stays at project root — Cloudflare handles them separately.
# ============================================================

set -e
mkdir -p dist

# Copy ONLY the web-facing files
cp index.html dist/
cp control.html dist/
cp tonconnect-manifest.json dist/
cp firebase-rules.json dist/

echo "Build complete — dist/ contains:"
ls -la dist/
