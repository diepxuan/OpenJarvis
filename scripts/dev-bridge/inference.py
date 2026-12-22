#!/usr/bin/env python3
"""Đọc `inference.json` (lựa chọn nguồn suy luận của WebUI desktop-bridge)
và chuyển thành các tham số dòng lệnh cho `jarvis serve`.

Cách dùng:
  python inference.py env         # in các dòng `export ...` cho shell
  python inference.py apply-host  # chỉ khi kind=custom: ghi host vào config.toml

Nguyên tắc:
  - Không có inference.json -> không in gì, không sửa config.toml
    (hành vi server giữ nguyên như trước).
  - Chỉ dùng cho dev.sh / bridge; không sửa code upstream.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
from pathlib import Path

ALLOWED_ENGINES = {"lmstudio", "vllm", "sglang", "llamacpp", "mlx"}
DEFAULT_CUSTOM_ENGINE = "lmstudio"
ALLOWED_KINDS = {"ollama", "custom"}


def config_dir() -> Path:
    """Giống openjarvis.core.paths: OPENJARVIS_HOME > XDG_DATA_HOME > ~/.openjarvis."""
    home = os.environ.get("OPENJARVIS_HOME")
    if home:
        return Path(home).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return Path(xdg).expanduser() / "openjarvis"
    return Path.home() / ".openjarvis"


def read_inference() -> dict | None:
    path = config_dir() / "inference.json"
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[inference] Bỏ qua inference.json không đọc được: {exc}", file=sys.stderr)
        return None
    if not isinstance(data, dict):
        return None
    if data.get("kind") not in ALLOWED_KINDS:
        print(
            f"[inference] kind không hợp lệ: {data.get('kind')!r} — bỏ qua.",
            file=sys.stderr,
        )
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
        print(
            f"[inference] engine không hợp lệ: {engine!r} — bỏ qua custom, dùng mặc định.",
            file=sys.stderr,
        )
        return []
    model = _clean(cfg.get("model"))
    if not model:
        print(
            "[inference] custom thiếu model — bỏ qua, dùng mặc định.",
            file=sys.stderr,
        )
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


def apply_host(cfg: dict | None) -> None:
    """Bản desktop ghi `[engine.<key>] host` vào config.toml khi chọn custom.

    `jarvis serve` không có cờ dòng lệnh cho host nên phải qua config.toml.
    Chỉ sửa đúng hai nhánh engine.default + engine.<key>.host, giữ nguyên phần
    còn lại (tomlkit) và ghi atomic, quyền 0600.
    """
    if cfg is None or cfg.get("kind") != "custom":
        return
    engine = _clean(cfg.get("engine")) or DEFAULT_CUSTOM_ENGINE
    host = _clean(cfg.get("host"))
    if engine not in ALLOWED_ENGINES or not host:
        return

    import tomlkit

    path = config_dir() / "config.toml"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        doc = tomlkit.parse(path.read_text(encoding="utf-8"))
    else:
        doc = tomlkit.document()

    if "engine" not in doc:
        doc.add("engine", tomlkit.table())
    engine_doc = doc["engine"]
    if engine not in engine_doc or not isinstance(engine_doc[engine], dict):
        engine_doc.add(engine, tomlkit.table())
    # Giống set_engine_host_in_config của desktop: chỉ ghi host, không đổi
    # engine.default (engine được ép bằng --engine khi khởi động).
    engine_doc[engine]["host"] = host

    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}")
    tmp.write_text(tomlkit.dumps(doc), encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[1] not in {"env", "apply-host"}:
        print(__doc__, file=sys.stderr)
        return 2
    cfg = read_inference()
    if argv[1] == "env":
        emit_env(cfg)
    else:
        apply_host(cfg)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
