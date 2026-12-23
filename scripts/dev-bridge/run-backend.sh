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
INFER_PY="${REPO_ROOT}/scripts/dev-bridge/inference.py"

# inference.py apply-host cần tomlkit: ưu tiên python của .venv (đã có).
# Exit khác 0 ở đây là lỗi có chủ đích (config.toml hỏng) -> dừng hẳn.
"$PY" "$INFER_PY" apply-host

# Lấy output rồi mới eval: nếu lệnh con chết giữa chừng, `eval "$(...)"` vẫn
# trả 0 và nuốt mất lỗi. Tách hai bước để lỗi thật làm dừng script.
load_exports() {
  local out
  out="$("$PY" "$INFER_PY" "$1")" || {
    echo "[dev.sh] inference.py $1 thất bại — dừng khởi động backend." >&2
    exit 1
  }
  # Chỉ eval các dòng `export ...` do script của mình sinh.
  if [ -n "$out" ]; then
    eval "$out"
  fi
}

# Nạp cloud-keys.env vào env của tiến trình con (giống app desktop truyền key
# vào env khi khởi động backend). Không có file -> không in gì.
load_exports env-keys

# in ra `export OPENJARVIS_SERVE_ARGS=...` (rỗng nếu không có lựa chọn nào)
load_exports env

args=()
if [ -n "${OPENJARVIS_SERVE_ARGS:-}" ]; then
  read -r -a args <<<"$OPENJARVIS_SERVE_ARGS"
fi

if [ "${#args[@]}" -gt 0 ]; then
  echo "[dev.sh] Backend theo inference.json: ${args[*]}" >&2
fi

# Vá health check của engine OpenAI-compatible (upstream timeout cứng 2s) qua
# sitecustomize, để gateway chậm (9router p50 ~1.9s) không làm engine bị coi là
# chết lúc khởi động / không chặn event loop mỗi lần /health.
PYPATCH_DIR="${REPO_ROOT}/scripts/dev-bridge/pypatch"
if [ -f "${PYPATCH_DIR}/sitecustomize.py" ]; then
  export OPENJARVIS_ENGINE_HEALTH_PATCH=1
  export OPENJARVIS_ENGINE_HEALTH_TIMEOUT="${OPENJARVIS_ENGINE_HEALTH_TIMEOUT:-10}"
  export OPENJARVIS_ENGINE_HEALTH_TTL="${OPENJARVIS_ENGINE_HEALTH_TTL:-5}"
  export PYTHONPATH="${PYPATCH_DIR}${PYTHONPATH:+:${PYTHONPATH}}"
fi

exec uv run jarvis serve --port 8000 ${args[@]+"${args[@]}"}
