"""Test cho bản vá health check của engine OpenAI-compatible.

Chạy: .venv/bin/python -m unittest scripts/dev-bridge/pypatch/test_engine_health.py
"""

from __future__ import annotations

import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

from engine_health import install


class _SlowModelsHandler(BaseHTTPRequestHandler):
    delay = 0.0
    hits = 0

    def do_GET(self):  # noqa: N802 — chuẩn của BaseHTTPRequestHandler
        type(self).hits += 1
        if self.delay:
            time.sleep(self.delay)
        payload = json.dumps({"data": [{"id": "jarvis"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass  # client đã timeout và đóng kết nối (test timeout)

    def log_message(self, *args):  # giữ log test sạch
        return


class _FakeEngine:
    """Đủ thuộc tính để hàm health của bản vá dùng được."""

    _api_prefix = "/v1"


def _make_engine(port: int):
    import httpx

    engine = _FakeEngine()
    engine._client = httpx.Client(
        base_url=f"http://127.0.0.1:{port}", timeout=30.0
    )
    return engine


class EngineHealthPatchTest(unittest.TestCase):
    def setUp(self) -> None:
        _SlowModelsHandler.hits = 0
        _SlowModelsHandler.delay = 0.0
        self.server = HTTPServer(("127.0.0.1", 0), _SlowModelsHandler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def _patched_class(self):
        class Engine(_FakeEngine):
            _api_prefix = "/v1"

        install(Engine, timeout=0.5, ttl=0.4)
        return Engine

    def test_probe_thanh_cong_va_cache(self):
        _SlowModelsHandler.delay = 0.05
        Engine = self._patched_class()
        engine = Engine()
        import httpx

        engine._client = httpx.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=5.0
        )
        self.assertTrue(engine.health())
        # Trong TTL: không gọi mạng lại.
        self.assertTrue(engine.health())
        self.assertEqual(_SlowModelsHandler.hits, 1)

    def test_het_ttl_tra_ngay_va_lam_moi_nen(self):
        _SlowModelsHandler.delay = 0.05
        Engine = self._patched_class()
        engine = Engine()
        import httpx

        engine._client = httpx.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=5.0
        )
        self.assertTrue(engine.health())
        time.sleep(0.5)  # hết TTL
        started = time.monotonic()
        # Lần gọi khi stale phải trả ngay (không chờ probe), rồi làm mới nền.
        self.assertTrue(engine.health())
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 0.05)
        deadline = time.monotonic() + 2.0
        while _SlowModelsHandler.hits < 2 and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertGreaterEqual(_SlowModelsHandler.hits, 2)
        # Sau khi nền xong, vẫn healthy.
        time.sleep(0.1)
        self.assertTrue(engine.health())

    def test_timeout_rong_hon_khong_lam_engine_chet(self):
        # Server chậm 0.7s, timeout bản vá 0.5s -> dùng timeout 1.2s thì OK.
        _SlowModelsHandler.delay = 0.7
        Engine = self._patched_class()
        install(Engine, timeout=1.2, ttl=0.4)
        engine = Engine()
        import httpx

        engine._client = httpx.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=5.0
        )
        self.assertTrue(engine.health())

    def test_timeout_qua_nho_thi_false(self):
        _SlowModelsHandler.delay = 0.7
        Engine = self._patched_class()
        engine = Engine()
        import httpx

        engine._client = httpx.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=5.0
        )
        self.assertFalse(engine.health())


if __name__ == "__main__":
    unittest.main()
