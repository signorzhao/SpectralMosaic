#!/usr/bin/env bash
# Assemble dist/ plus the no-install launchers into SpectralMosaic-preview.zip.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$root/SpectralMosaic-preview.zip}"
if [[ ! -f "$root/dist/index.html" ]]; then
  echo "dist/index.html missing. Run npm run build first." >&2
  exit 1
fi
stage="$(mktemp -d)"
cleanup() { rm -rf "$stage"; }
trap cleanup EXIT
cp -a "$root/dist/." "$stage/"
cp "$root/preview/start.bat" "$root/preview/serve.ps1" "$root/preview/start.sh" "$root/preview/使用说明.txt" "$stage/"
chmod +x "$stage/start.sh"
python3 - <<PY
from pathlib import Path
stage = Path(${stage@Q})
def crlf(name: str, bom: bool) -> None:
    path = stage / name
    text = path.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    if bom and not text.startswith(b"\xef\xbb\xbf"):
        text = b"\xef\xbb\xbf" + text
    path.write_bytes(text)
crlf("start.bat", False)
crlf("serve.ps1", True)
crlf("使用说明.txt", True)
PY
rm -f "$out"
(cd "$stage" && zip -r -q "$out" .)
echo "Wrote $out"
ls -lh "$out"
