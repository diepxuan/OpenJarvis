"""Tự nạp bản vá engine health khi chạy `jarvis serve` (không sửa upstream).

Python tự import module này một lần lúc khởi động nếu thư mục này có trong
`sys.path` (qua `PYTHONPATH`). Chỉ kích hoạt khi environment có
`OPENJARVIS_ENGINE_HEALTH_PATCH=1` và tiến trình là lệnh `jarvis serve` —
các lệnh CLI khác và tiến trình Python con không bị ảnh hưởng.
"""

import os
import sys


def _is_jarvis_serve() -> bool:
    if os.environ.get("OPENJARVIS_ENGINE_HEALTH_PATCH") != "1":
        return False
    argv0 = os.path.basename(sys.argv[0] or "")
    if argv0 not in ("jarvis", "jarvis.exe"):
        return False
    args = list(sys.argv[1:])
    # Qua `uv run jarvis serve ...`: sys.argv[0] là đường dẫn đầy đủ tới
    # entrypoint; bỏ các global flag trước subcommand nếu có.
    while args and args[0] in ("--verbose", "--quiet", "--pick-model"):
        args = args[1:]
    return bool(args) and args[0] == "serve"


if _is_jarvis_serve():
    try:
        from engine_health import install
        from openjarvis.engine._openai_compat import _OpenAICompatibleEngine

        install(_OpenAICompatibleEngine)
        sys.stderr.write(
            "[dev.sh] Đã nạp engine health patch "
            f"(timeout={os.environ.get('OPENJARVIS_ENGINE_HEALTH_TIMEOUT', '10')}s, "
            f"ttl={os.environ.get('OPENJARVIS_ENGINE_HEALTH_TTL', '5')}s)\n"
        )
    except Exception as exc:  # bản vá không được làm chết khởi động
        sys.stderr.write(f"[dev.sh] engine health patch thất bại: {exc!r}\n")
