#!/bin/sh
set -eu

repo=${1:-/repo}
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/backend/node_modules/@scan-design" "$scratch/shared/node_modules"
cp -r "$repo/backend/dist" "$repo/backend/package.json" "$scratch/backend/"
cp -r "$repo/shared/dist" "$repo/shared/package.json" "$scratch/shared/"
cp -r "$repo/shared/node_modules/zod" "$scratch/shared/node_modules/"
ln -s "$scratch/shared" "$scratch/backend/node_modules/@scan-design/shared"
cp "$repo/scripts/cad-qualify-worker.mjs" "$scratch/backend/"
python -m venv --system-site-packages --without-pip "$scratch/python"
site=$("$scratch/python/bin/python" -c 'import sysconfig; print(sysconfig.get_path("purelib"))')
printf '%s\n' "$repo/cad-engine/src" > "$site/cad_engine_checkout.pth"
SD_CAD_QUAL_REPO="$repo" SD_CAD_QUAL_SCRATCH="$scratch" node --test "$scratch/backend/cad-qualify-worker.mjs"
