"""Serve this folder on localhost for the MIDI probe and the lessons.

The plain `python3 -m http.server` lets the browser keep old copies of the
scripts, so a refresh can pair a new page with an old module and break it.
This one tells the browser to keep nothing.
"""

import functools
import http.server
import pathlib

PORT = 4173


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    here = pathlib.Path(__file__).resolve().parent
    handler = functools.partial(Handler, directory=str(here))
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler).serve_forever()
