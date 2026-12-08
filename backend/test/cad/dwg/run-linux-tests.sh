#!/bin/sh
set -eu

# The Windows npm junction cannot be followed inside Linux. Build with npm
# on the host and stage the portable JS with a fresh Linux package symlink.
repo=${1:-/repo}
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/backend/node_modules/@scan-design" "$scratch/backend/test/cad/dwg" "$scratch/shared/node_modules"
cp -r "$repo/backend/dist" "$repo/backend/package.json" "$scratch/backend/"
cp "$repo/backend/test/cad/dwg/native.test.mjs" "$scratch/backend/test/cad/dwg/"
cp -r "$repo/shared/dist" "$repo/shared/package.json" "$scratch/shared/"
cp -r "$repo/shared/node_modules/zod" "$scratch/shared/node_modules/"
ln -s "$scratch/shared" "$scratch/backend/node_modules/@scan-design/shared"
node --test "$scratch/backend/test/cad/dwg/native.test.mjs"
