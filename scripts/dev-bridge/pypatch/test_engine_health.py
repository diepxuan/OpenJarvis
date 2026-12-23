"""Test cho bản vá health check của engine OpenAI-compatible.

Chạy:
  PYTHONPATH=scripts/dev-bridge/pypatch .venv/bin/python -m unittest \\
    scripts/dev-bridge/pypatch/test_engine_health.py
"""

from __future__ import annotations

import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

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


def _patched_class():
    class Engine(_FakeEngine):
        _api_prefix = "/v1"

    install(Engine, timeout=0.5, ttl=0.4)
    return Engine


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

    def _engine(self, Engine):
        import httpx

        engine = Engine()
        engine._client = httpx.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=5.0
        )
        return engine

    def test_probe_thanh_cong_va_cache(self):
        _SlowModelsHandler.delay = 0.05
        Engine = _patched_class()
        engine = self._engine(Engine)
        self.assertTrue(engine.health())
        # Trong TTL: không gọi mạng lại.
        self.assertTrue(engine.health())
        self.assertEqual(_SlowModelsHandler.hits, 1)

    def test_het_ttl_tra_ngay_va_lam_moi_nen(self):
        _SlowModelsHandler.delay = 0.05
        Engine = _patched_class()
        engine = self._engine(Engine)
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
        Engine = _patched_class()
        install(Engine, timeout=1.2, ttl=0.4)
        engine = self._engine(Engine)
        self.assertTrue(engine.health())

    def test_timeout_qua_nho_thi_false(self):
        _SlowModelsHandler.delay = 0.7
        Engine = _patched_class()
        engine = self._engine(Engine)
        self.assertFalse(engine.health())

    def test_nhieu_thread_goi_lan_dau_chi_probe_mot_lan(self):
        _SlowModelsHandler.delay = 0.2
        Engine = _patched_class()
        engine = self._engine(Engine)
        results = []
        barrier = threading.Barrier(8)

        def worker():
            barrier.wait()
            results.append(engine.health())

        threads = [threading.Thread(target=worker) for _ in range(8)]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        self.assertEqual(results, [True] * 8)
        # Race khởi tạo: chỉ được 1 lần gọi /v1/models.
        self.assertEqual(_SlowModelsHandler.hits, 1)

    def test_thread_start_loi_khong_raise_va_van_refresh_lan_sau(self):
        _SlowModelsHandler.delay = 0.05
        Engine = _patched_class()
        engine = self._engine(Engine)
        self.assertTrue(engine.health())  # lần đầu, tạo state
        time.sleep(0.5)  # hết TTL -> sẽ mở thread refresh
        with mock.patch.object(
            threading.Thread, "start", side_effect=RuntimeError("can't start new thread")
        ):
            # Không được raise; trả giá trị cũ.
            self.assertTrue(engine.health())
        # Sau lỗi, cờ running phải được nhả để lần sau còn refresh.
        state = engine.__dict__["_openjarvis_health_state"]
        self.assertFalse(state["running"])
        hits_before = _SlowModelsHandler.hits
        self.assertTrue(engine.health())
        deadline = time.monotonic() + 2.0
        while _SlowModelsHandler.hits == hits_before and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertGreater(_SlowModelsHandler.hits, hits_before)

    def test_gia_tri_inf_khong_lam_treo(self):
        import os

        old = os.environ.get("OPENJARVIS_ENGINE_HEALTH_TIMEOUT")
        try:
            _SlowModelsHandler.delay = 0.05
            for raw in ("inf", "nan", "-5", "0", "abc"):
                os.environ["OPENJARVIS_ENGINE_HEALTH_TIMEOUT"] = raw

                class E(_FakeEngine):
                    _api_prefix = "/v1"

                install(E)
                engine = self._engine(E)
                started = time.monotonic()
                self.assertTrue(engine.health())
                # inf/nan/... phải fallback về timeout hữu hạn (10s), không treo.
                self.assertLess(time.monotonic() - started, 3.0)
        finally:
            if old is None:
                os.environ.pop("OPENJARVIS_ENGINE_HEALTH_TIMEOUT", None)
            else:
                os.environ["OPENJARVIS_ENGINE_HEALTH_TIMEOUT"] = old

    def test_class_khong_co_dict_khong_raise(self):
        class Slotted(_FakeEngine):
            __slots__ = ("_client",)
            _api_prefix = "/v1"

        install(Slotted, timeout=0.5, ttl=0.4)
        engine = Slotted()
        import httpx

        engine._client = httpx.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=5.0
        )
        # Không cache được thì probe đồng bộ, không AttributeError.
        self.assertTrue(engine.health())
        self.assertEqual(_SlowModelsHandler.hits, 1)


if __name__ == "__main__":
    unittest.main()
