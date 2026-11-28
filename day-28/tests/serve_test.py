"""Day 28 test server: serves the MapChallenge site folder on 127.0.0.1 and accepts the page's self-test posts.

POST /__result  -> writes <out>/result.json
POST /__shot    -> writes <out>/shot_<n>.png from a data URL
Usage: python3 -I serve_test.py <site dir> <port> <out dir>
"""
import base64
import http.server
import json
import sys
from functools import partial
from pathlib import Path

SITE, PORT, OUT = Path(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3])
OUT.mkdir(parents=True, exist_ok=True)


class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n)
        if self.path.startswith("/__result"):
            (OUT / "result.json").write_bytes(body)
        elif self.path.startswith("/__shot"):
            d = json.loads(body)
            (OUT / f"shot_{Path(str(d['name'])).name}.png").write_bytes(base64.b64decode(d["png"].split(",", 1)[1]))
        self.send_response(204)
        self.end_headers()


http.server.ThreadingHTTPServer(("127.0.0.1", PORT), partial(H, directory=str(SITE))).serve_forever()
