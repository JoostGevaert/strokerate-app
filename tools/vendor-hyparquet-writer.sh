#!/bin/sh
# Rebuilds site/vendor/hyparquet-writer/hyparquet-writer.js: hyparquet-writer
# and the parts of hyparquet it uses, bundled once into one plain ES module so
# the site itself stays no-build. Run from the repo root; needs npm.
set -e
V=${1:-0.18.9}
T=$(mktemp -d)
cd "$T"
npm init -y >/dev/null
npm i -s "hyparquet-writer@$V" esbuild >/dev/null
echo "export { parquetWriteBuffer, geojsonToWkb } from 'hyparquet-writer'" > entry.js
npx esbuild entry.js --bundle --format=esm --platform=browser --legal-comments=inline --outfile=out.js
HP=$(node -p "require('./node_modules/hyparquet/package.json').version")
cd - >/dev/null
OUT=site/vendor/hyparquet-writer
mkdir -p "$OUT"
{ echo "// hyparquet-writer $V + hyparquet $HP (MIT, (c) Hyperparam), bundled with esbuild"
  echo "// by tools/vendor-hyparquet-writer.sh. Do not edit by hand."
  cat "$T/out.js"; } > "$OUT/hyparquet-writer.js"
cp "$T/node_modules/hyparquet-writer/LICENSE" "$OUT/LICENSE"
rm -rf "$T"
