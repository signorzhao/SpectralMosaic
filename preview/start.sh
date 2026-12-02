#!/bin/sh
# macOS / Linux preview. Uses the Python stdlib HTTP server and registers WASM MIME.
cd "$(dirname "$0")" || exit 1
echo "SpectralMosaic  http://127.0.0.1:4173/"
echo "不要用 file:// 打开 index.html。"
if ! command -v python3 >/dev/null 2>&1; then
  echo "需要 python3。"
  exit 1
fi
(sleep 0.4 && (command -v open >/dev/null 2>&1 && open "http://127.0.0.1:4173/") || (command -v xdg-open >/dev/null 2>&1 && xdg-open "http://127.0.0.1:4173/")) >/dev/null 2>&1 &
exec python3 -c '
import http.server
import mimetypes
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")
handler = lambda *args, **kwargs: http.server.SimpleHTTPRequestHandler(*args, directory=".", **kwargs)
http.server.ThreadingHTTPServer(("127.0.0.1", 4173), handler).serve_forever()
'
