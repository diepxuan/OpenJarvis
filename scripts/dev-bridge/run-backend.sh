#!/usr/bin/env bash
#
# Khởi động backend API (cổng 8000) theo lựa chọn trong
# ~/.openjarvis/inference.json, nếu có.
#
#   - Không có inference.json      -> `jarvis serve --port 8000` đúng như cũ
#   - kind = ollama                -> --engine ollama [--model <model>]
#   - kind = custom                -> --engine <engine> --model <model>
#                                     + ghi [engine.<engine>] host vào
#                                       config.toml trước khi chạy
#   - confirmed = false (bản chờ)  -> bỏ qua, giữ mặc định
#
# Được quickstart.sh (bản inject) gọi thay cho dòng `uv run jarvis serve`.
# Không sửa code upstream.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

PY="${REPO_ROOT}/.venv/bin/python"
if [ ! -x "$PY" ]; then
  PY="$(command -v python3 || command -v python)"
fi

# inference.py apply-host cần tomlkit: ưu tiên python của .venv (đã có).
"$PY" "${REPO_ROOT}/scripts/dev-bridge/inference.py" apply-host

# Nạp cloud-keys.env vào env của tiến trình con (giống app desktop truyền key
# vào env khi khởi động backend). Không có file -> không in gì.
# in ra `export KEY='value'`
# shellcheck disable=SC2046
eval "$("$PY" "${REPO_ROOT}/scripts/dev-bridge/inference.py" env-keys)"

# in ra `export OPENJARVIS_SERVE_ARGS=...` (rỗng nếu không có lựa chọn nào)
# shellcheck disable=SC2046
eval "$("$PY" "${REPO_ROOT}/scripts/dev-bridge/inference.py" env)"

args=()
if [ -n "${OPENJARVIS_SERVE_ARGS:-}" ]; then
  read -r -a args <<<"$OPENJARVIS_SERVE_ARGS"
fi

if [ "${#args[@]}" -gt 0 ]; then
  echo "[dev.sh] Backend theo inference.json: ${args[*]}" >&2
fi

exec uv run jarvis serve --port 8000 ${args[@]+"${args[@]}"}
