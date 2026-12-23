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
làm mới nền — trả lời ngay sau lần probe đầu. Thời gian phát hiện engine chết
tối đa xấp xỉ TTL + timeout (đánh đổi có chủ đích để `/health` không chặn).

Được nạp qua `sitecustomize.py` (cùng thư mục) khi `run-backend.sh` bật
`OPENJARVIS_ENGINE_HEALTH_PATCH=1` và thêm thư mục này vào `PYTHONPATH`.
"""

from __future__ import annotations

import logging
import math
import os
import threading
import time
import weakref

logger = logging.getLogger("openjarvis.engine._openai_compat")


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    # inf/nan không phải timeout hợp lệ: inf khiến request nền treo mãi.
    return value if math.isfinite(value) and value > 0 else default


def install(cls: type, *, timeout: float | None = None, ttl: float | None = None) -> None:
    """Thay ``cls.health`` bằng bản có timeout rộng + cache + refresh nền."""
    probe_timeout = timeout if timeout is not None else _env_float(
        "OPENJARVIS_ENGINE_HEALTH_TIMEOUT", 10.0
    )
    cache_ttl = ttl if ttl is not None else _env_float(
        "OPENJARVIS_ENGINE_HEALTH_TTL", 5.0
    )
    state_attr = "_openjarvis_health_state"
    # Lock cấp closure: chỉ một thread được probe + tạo state lần đầu.
    init_lock = threading.Lock()

    def probe(engine) -> bool:
        try:
            resp = engine._client.get(
                f"{engine._api_prefix}/models", timeout=probe_timeout
            )
            ok = resp.status_code == 200
            if not ok:
                logger.debug(
                    "%s health check returned HTTP %s at %s",
                    getattr(engine, "engine_id", cls.__name__),
                    resp.status_code,
                    getattr(engine, "_host", "?"),
                )
            return ok
        except Exception as exc:
            logger.debug(
                "%s health check failed at %s: %s",
                getattr(engine, "engine_id", cls.__name__),
                getattr(engine, "_host", "?"),
                exc,
            )
            return False

    def _get_state(engine):
        try:
            return engine.__dict__.get(state_attr)
        except AttributeError:
            return None  # class không có __dict__ (hiếm) -> không cache

    def health(self) -> bool:
        state = _get_state(self)
        if state is None:
            if not hasattr(self, "__dict__"):
                # Không lưu được state: probe đồng bộ như upstream (chỉ khác timeout).
                return probe(self)
            # Double-checked: nhiều thread cùng gọi lần đầu chỉ probe một lần.
            with init_lock:
                state = _get_state(self)
                if state is None:
                    state = {
                        "value": probe(self),
                        "expires": time.monotonic() + cache_ttl,
                        "lock": threading.Lock(),
                        "running": False,
                    }
                    self.__dict__[state_attr] = state
                    return state["value"]

        now = time.monotonic()
        with state["lock"]:
            value = state["value"]
            start = now >= state["expires"] and not state["running"]
            if start:
                state["running"] = True
                # Lấy tham chiếu yếu TRƯỚC khi start thread, trong lock.
                try:
                    ref = weakref.ref(self)
                except TypeError:
                    ref = None
                    state["running"] = False
                    state["value"] = probe(self)
                    state["expires"] = time.monotonic() + cache_ttl
                    return state["value"]

        if not start:
            # Còn trong TTL hoặc refresh nền đang chạy: trả giá trị đã biết ngay.
            return value

        def _refresh(state=state, ref=ref) -> None:
            try:
                engine = ref()
                if engine is None:
                    return
                fresh = probe(engine)
                with state["lock"]:
                    state["value"] = fresh
                    state["expires"] = time.monotonic() + cache_ttl
            except Exception:
                logger.debug("health refresh failed", exc_info=True)
            finally:
                with state["lock"]:
                    state["running"] = False

        try:
            threading.Thread(
                target=_refresh, name="openjarvis-health", daemon=True
            ).start()
        except Exception as exc:
            # Không khởi động được thread (vd. can't start new thread): không
            # để exception thoát khỏi health(), và phải nhả cờ running để lần
            # sau còn thử lại (nếu không sẽ kẹt vĩnh viễn).
            logger.debug("could not start health refresh thread: %s", exc)
            with state["lock"]:
                state["running"] = False
            return value

        # Luôn trả giá trị đã biết ngay; lần làm mới chạy nền.
        return value

    cls.health = health
