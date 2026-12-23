"""Cải thiện health check cho engine OpenAI-compatible (không sửa upstream).

Vì sao cần: `_OpenAICompatibleEngine.health()` của upstream gọi `GET /v1/models`
với timeout **cứng 2 giây**. Với gateway chậm hơn (9router: p50 ~1.9s, max
~2.6s), health fail ngẫu nhiên:

  - lúc khởi động: `get_engine()` tưởng engine chết ->
    "Requested engine 'lmstudio' is unavailable for model ...; no substitute"
    -> `jarvis serve` thoát, systemd restart liên tục;
  - lúc chạy: route `/health` gọi `engine.health()` **đồng bộ** trong async
    handler nên mỗi lần poll chặn event loop ~2s, nhiều request xếp hàng
    (10 request đồng thời mất ~18s).

Bản vá thay `health()` bằng bản có timeout rộng hơn, cache theo instance và
làm mới nền — trả lời ngay sau lần probe đầu.

Được nạp qua `sitecustomize.py` (cùng thư mục) khi `run-backend.sh` bật
`OPENJARVIS_ENGINE_HEALTH_PATCH=1` và thêm thư mục này vào `PYTHONPATH`.
"""

from __future__ import annotations

import os
import threading
import time
import weakref


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return value if value > 0 else default


def install(cls: type, *, timeout: float | None = None, ttl: float | None = None) -> None:
    """Thay ``cls.health`` bằng bản có timeout rộng + cache + refresh nền."""
    probe_timeout = timeout if timeout is not None else _env_float(
        "OPENJARVIS_ENGINE_HEALTH_TIMEOUT", 10.0
    )
    cache_ttl = ttl if ttl is not None else _env_float(
        "OPENJARVIS_ENGINE_HEALTH_TTL", 5.0
    )
    state_attr = "_openjarvis_health_state"

    def probe(engine) -> bool:
        try:
            resp = engine._client.get(
                f"{engine._api_prefix}/models", timeout=probe_timeout
            )
            return resp.status_code == 200
        except Exception:
            return False

    def health(self) -> bool:
        state = self.__dict__.get(state_attr)
        if state is None:
            # Lần đầu: probe đồng bộ (đúng như upstream, chỉ khác timeout).
            value = probe(self)
            self.__dict__[state_attr] = {
                "value": value,
                "expires": time.monotonic() + cache_ttl,
                "lock": threading.Lock(),
                "running": False,
            }
            return value

        now = time.monotonic()
        with state["lock"]:
            value = state["value"]
            stale = now >= state["expires"]
            start = stale and not state["running"]
            if start:
                state["running"] = True

        if start:
            try:
                ref = weakref.ref(self)
            except TypeError:
                ref = None
            if ref is None:
                # Instance không hỗ trợ weakref: probe đồng bộ, không cache.
                with state["lock"]:
                    state["running"] = False
                return probe(self)

            def _refresh(state=state, ref=ref, value=value) -> None:
                try:
                    engine = ref()
                    if engine is None:
                        return
                    fresh = probe(engine)
                    with state["lock"]:
                        state["value"] = fresh
                        state["expires"] = time.monotonic() + cache_ttl
                finally:
                    with state["lock"]:
                        state["running"] = False

            threading.Thread(
                target=_refresh, name="openjarvis-health", daemon=True
            ).start()

        # Luôn trả giá trị đã biết ngay; lần làm mới chạy nền.
        return value

    cls.health = health
