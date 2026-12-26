#!/bin/sh
# Rebuilds site/vendor/code-editor/: the code editor on /stroke-detector. CodeJar (a small
# editable <pre>) and Prism with only JavaScript highlighting, as plain ES modules so the
# site stays no-build. Run from the repo root; needs npm.
set -e
CJ=${1:-5.0.0}
PR=${2:-1.30.0}
T=$(mktemp -d)
(cd "$T" && npm pack -s "codejar@$CJ" "prismjs@$PR" >/dev/null && mkdir cj pr && tar xzf codejar-*.tgz -C cj && tar xzf prismjs-*.tgz -C pr)
OUT=site/vendor/code-editor
mkdir -p "$OUT"
{ echo "// CodeJar $CJ (MIT, (c) Anton Medvedev), from npm. Do not edit by hand: tools/vendor-code-editor.sh."
  cat "$T/cj/package/dist/codejar.js"; } > "$OUT/codejar.js"
{ echo "// Prism $PR (MIT, (c) Lea Verou), core + JavaScript only, from npm. Do not edit by hand: tools/vendor-code-editor.sh."
  echo "globalThis.Prism = { manual: true, disableWorkerMessageHandler: true };"
  for f in core clike javascript; do cat "$T/pr/package/components/prism-$f.min.js"; echo; done
  echo "export default Prism;"; } > "$OUT/prism.js"
cp "$T/cj/package/LICENSE" "$OUT/LICENSE-codejar"
cp "$T/pr/package/LICENSE" "$OUT/LICENSE-prism"
rm -rf "$T"
