#!/bin/sh
# Rebuilds site/vendor/hyparquet/hyparquet.js: hyparquet-writer
# and hyparquet's reader (same version the writer uses), bundled once into one plain ES module so
# the site itself stays no-build. Run from the repo root; needs npm.
set -e
V=${1:-0.18.12}
T=$(mktemp -d)
cd "$T"
npm init -y >/dev/null
npm i -s "hyparquet-writer@$V" esbuild >/dev/null
HP=$(node -p "require('./node_modules/hyparquet/package.json').version")
npm i -s "hyparquet@$HP" >/dev/null
printf "export { parquetWriteBuffer, geojsonToWkb } from 'hyparquet-writer'\nexport { parquetReadObjects, parquetMetadata, parquetMetadataAsync, parquetRead } from 'hyparquet'\n" > entry.js
npx esbuild entry.js --bundle --format=esm --platform=browser --legal-comments=inline --outfile=out.js
cd - >/dev/null
OUT=site/vendor/hyparquet
mkdir -p "$OUT"
{ echo "// hyparquet-writer $V + hyparquet $HP (MIT, (c) Hyperparam), bundled with esbuild"
  echo "// by tools/vendor-hyparquet-writer.sh. Do not edit by hand."
  cat "$T/out.js"; } > "$OUT/hyparquet.js"
cp "$T/node_modules/hyparquet-writer/LICENSE" "$OUT/LICENSE"
rm -rf "$T"
