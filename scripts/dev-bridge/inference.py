#!/usr/bin/env python3
"""Đọc `inference.json` (lựa chọn nguồn suy luận của WebUI desktop-bridge)
và chuyển thành các tham số dòng lệnh cho `jarvis serve`.

Cách dùng:
  python inference.py env         # in các dòng `export ...` cho shell
  python inference.py env-keys    # in `export` cho các key trong cloud-keys.env
  python inference.py apply-host  # chỉ khi kind=custom: ghi host vào config.toml

Nguyên tắc:
  - Không có inference.json -> không in gì, không sửa config.toml
    (hành vi server giữ nguyên như trước).
  - File state hỏng (JSON/TOML/UTF-8) -> cảnh báo ra stderr; riêng config.toml
    hỏng thì dừng hẳn vì server sẽ không đọc được cấu hình.
  - Lệnh nào cũng in đúng 1 dòng trạng thái ra stderr nếu có lỗi; mã thoát 0
    cho "bỏ qua" (file thiếu/hỏng) — trừ khi gọi thẳng vào lỗi lập trình.
  - Chỉ dùng cho dev.sh / bridge; không sửa code upstream.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import sys
from pathlib import Path

ALLOWED_ENGINES = {"lmstudio", "vllm", "sglang", "llamacpp", "mlx"}
DEFAULT_CUSTOM_ENGINE = "lmstudio"
ALLOWED_KINDS = {"ollama", "custom"}
KEY_NAME_RE = re.compile(r"^[A-Z0-9_]+_API_KEY$")


def _warn(message: str) -> None:
    print(f"[inference] {message}", file=sys.stderr)


def config_dir() -> Path:
    """Giống openjarvis.core.paths: OPENJARVIS_HOME > XDG_DATA_HOME > ~/.openjarvis."""
    home = os.environ.get("OPENJARVIS_HOME")
    if home:
        return Path(home).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return Path(xdg).expanduser() / "openjarvis"
    return Path.home() / ".openjarvis"


def config_path() -> Path:
    """Giống openjarvis.core.config.load_config(): OPENJARVIS_CONFIG thắng."""
    override = os.environ.get("OPENJARVIS_CONFIG")
    if override:
        return Path(override).expanduser()
    return config_dir() / "config.toml"


def read_inference() -> dict | None:
    path = config_dir() / "inference.json"
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError) as exc:
        # File tồn tại nhưng không đọc được (quyền/byte lạ) — cảnh báo, chạy
        # mặc định; không làm chết bước khởi động backend.
        _warn(f"Bỏ qua inference.json không đọc được ({path}): {exc}")
        return None
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        _warn(f"Bỏ qua inference.json không hợp lệ ({path}): {exc}")
        return None
    if not isinstance(data, dict):
        return None
    if data.get("kind") not in ALLOWED_KINDS:
        _warn(f"kind không hợp lệ: {data.get('kind')!r} — bỏ qua.")
        return None
    # Chỉ áp dụng lựa chọn đã xác nhận; bản đang chờ (confirmed=false) chưa
    # phải lựa chọn cuối cùng nên không đổi hành vi khởi động.
    if data.get("confirmed") is False:
        return None
    return data


def _clean(value: object) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


def serve_args(cfg: dict) -> list[str]:
    if cfg.get("kind") == "ollama":
        args = ["--engine", "ollama"]
        model = _clean(cfg.get("model"))
        if model:
            args += ["--model", model]
        return args
    engine = _clean(cfg.get("engine")) or DEFAULT_CUSTOM_ENGINE
    if engine not in ALLOWED_ENGINES:
        _warn(f"engine không hợp lệ: {engine!r} — bỏ qua custom, dùng mặc định.")
        return []
    model = _clean(cfg.get("model"))
    if not model:
        _warn("custom thiếu model — bỏ qua, dùng mặc định.")
        return []
    return ["--engine", engine, "--model", model]


def emit_env(cfg: dict | None) -> None:
    if cfg is None:
        return
    args = serve_args(cfg)
    if not args:
        return
    print(f"export OPENJARVIS_SERVE_ARGS={shlex.quote(' '.join(args))}")
    if cfg.get("kind") == "ollama":
        model = _clean(cfg.get("model"))
        if model:
            # quickstart.sh dùng OPENJARVIS_MODEL khi pull starter model.
            print(f"export OPENJARVIS_MODEL={shlex.quote(model)}")


def read_cloud_keys() -> dict[str, str]:
    """Đọc `cloud-keys.env` (cùng định dạng cloud_router._load_keys đọc).

    Chỉ nhận key có tên hợp lệ (`*_API_KEY`, chữ in HOA/số/underscore) — giống
    validate_cloud_key_name của desktop. Key rỗng bị bỏ qua.
    """
    path = config_dir() / "cloud-keys.env"
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except (OSError, UnicodeDecodeError) as exc:
        _warn(f"Bỏ qua cloud-keys.env không đọc được ({path}): {exc}")
        return {}
    keys: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name = name.strip()
        value = value.strip()
        if len(value) >= 2 and (
            (value.startswith('"') and value.endswith('"'))
            or (value.startswith("'") and value.endswith("'"))
        ):
            value = value[1:-1]
        if not KEY_NAME_RE.match(name) or not value:
            continue
        keys[name] = value
    return keys


def emit_env_keys(cfg: dict | None) -> None:
    """Nạp `cloud-keys.env` vào môi trường tiến trình `jarvis serve`.

    App desktop truyền toàn bộ cloud key (và `<ENGINE>_API_KEY` của custom
    endpoint) vào env của tiến trình con (`cloud_keys_for_inference`). Server
    Python chỉ tự nạp `credentials.toml` (`inject_credentials`); `cloud-keys.env`
    chỉ được đọc lúc chat cloud, nên nếu không nạp ở đây thì key đã lưu sẽ mất
    sau lần restart. Chỉ xuất khi tên key hợp lệ; giá trị đi qua shlex.quote.
    """
    del cfg  # key không phụ thuộc lựa chọn nguồn
    for name, value in read_cloud_keys().items():
        print(f"export {name}={shlex.quote(value)}")


def _host_ok(host: str) -> bool:
    """Chỉ nhận http/https; so khớp không phân biệt hoa/thường (giống URL của
    trình duyệt: `HTTP://host` là hợp lệ)."""
    lower = host.lower()
    return lower.startswith(("http://", "https://"))


def apply_host(cfg: dict | None) -> None:
    """Bản desktop ghi `[engine.<key>] host` vào config.toml khi chọn custom.

    `jarvis serve` không có cờ dòng lệnh cho host nên phải qua config.toml.
    Chỉ ghi nhánh `engine.<key>.host`, giữ nguyên phần còn lại (tomlkit) và
    ghi atomic, quyền 0600.
    """
    if cfg is None or cfg.get("kind") != "custom":
        return
    engine = _clean(cfg.get("engine")) or DEFAULT_CUSTOM_ENGINE
    host = _clean(cfg.get("host"))
    if engine not in ALLOWED_ENGINES or not host:
        return
    if not _host_ok(host):
        _warn(f"host không hợp lệ: {host!r} — bỏ qua custom.")
        return

    import tomlkit

    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        try:
            doc = tomlkit.parse(path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise SystemExit(
                f"[inference] config.toml không đọc được ({exc}); "
                "sửa hoặc xoá file trước khi khởi động."
            )
    else:
        doc = tomlkit.document()

    # Chấp nhận [engine] là table (thường) hoặc chưa có. Các dạng khác
    # (engine = "ollama", inline table) không thể thêm bảng con — báo rõ thay
    # vì để tomlkit ném traceback giữa chừng.
    from tomlkit.items import InlineTable, Table

    def _is_regular_table(value: object) -> bool:
        return isinstance(value, Table) and not isinstance(value, InlineTable)

    engine_section = doc.get("engine")
    if engine_section is None:
        engine_section = tomlkit.table()
        doc["engine"] = engine_section
    elif not _is_regular_table(engine_section):
        raise SystemExit(
            "[inference] `[engine]` trong config.toml không phải table; "
            "sửa file trước khi khởi động."
        )

    existing = engine_section.get(engine)
    if existing is None:
        engine_section[engine] = tomlkit.table()
    elif not _is_regular_table(existing):
        raise SystemExit(
            f"[inference] `[engine.{engine}]` trong config.toml không phải table; "
            "sửa file trước khi khởi động."
        )
    # Giống set_engine_host_in_config của desktop: chỉ ghi host, không đổi
    # engine.default (engine được ép bằng --engine khi khởi động).
    engine_section[engine]["host"] = host

    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}")
    tmp.write_text(tomlkit.dumps(doc), encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[1] not in {"env", "env-keys", "apply-host"}:
        print(__doc__, file=sys.stderr)
        return 2
    cfg = read_inference()
    if argv[1] == "env":
        emit_env(cfg)
    elif argv[1] == "env-keys":
        emit_env_keys(cfg)
    else:
        apply_host(cfg)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
