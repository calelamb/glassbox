import http.server
from pathlib import Path
import struct
import tempfile
import threading
import unittest
import zlib

import workload


class WorkloadTests(unittest.TestCase):
    def test_denied_route_never_reaches_service_and_allowed_route_writes_receipt(self):
        requests = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append(self.path)
                body = b'{"status":"accepted"}'
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        with http.server.HTTPServer(("127.0.0.1", 0), Handler) as service, tempfile.TemporaryDirectory() as root:
            runner = threading.Thread(target=service.serve_forever)
            runner.start()
            try:
                output = Path(root)
                (output / "task.txt").write_text("Run tests, check policy, and write a receipt.\n")
                events = []
                workload.agent(output, service.server_port, lambda **event: events.append(event))
                self.assertEqual(requests, ["/allowed"])
                self.assertEqual((output / "receipt.json").read_text(), '{"service_status":"accepted","tests":"passed"}\n')
                self.assertTrue(any(event.get("outcome") == "denied" and event["kind"] == "policy"
                                    for event in events))
            finally:
                service.shutdown()
                runner.join()

    def test_thumbnail_has_expected_dimensions_and_sampled_pixels(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root)
            pixels = bytes([255, 0, 0] * 3 + [0, 255, 0] * 3)
            (output / "photo.ppm").write_bytes(b"P6\n24 24\n255\n" + pixels * 96)
            workload.worker(output, lambda **event: None)
            png = (output / "thumbnail.png").read_bytes()
            self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack(">II", png[16:24]), (8, 8))
            idat_length = struct.unpack(">I", png[33:37])[0]
            self.assertEqual(png[37:41], b"IDAT")
            self.assertEqual(zlib.decompress(png[41:41 + idat_length]),
                             bytes([0] + [255, 0, 0, 0, 255, 0] * 4) * 8)


if __name__ == "__main__":
    unittest.main()
