#!/bin/bash
# ============================================================
# DeepShaft — Cloudflare Pages build script
# ============================================================
# This script copies all static files to dist/ EXCEPT:
#   - functions/  (Cloudflare picks this up from project root)
#   - *.md        (documentation — not needed in build output)
#   - dist/       (avoid recursion)
#
# Cloudflare Pages settings:
#   Build command:         bash build.sh
#   Build output dir:      dist
# ============================================================

set -e
mkdir -p dist

for f in *; do
  case "$f" in
    functions|*.md|dist) ;;
    *) cp -r "$f" dist/ ;;
  esac
done

echo "Build complete — dist/ contains:"
ls -la dist/
