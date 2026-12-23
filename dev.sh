#!/usr/bin/env bash
#
# dev.sh — vận hành OpenJarvis trên máy jarvis.diepxuan.corp.
#
#   ./dev.sh serve     sinh bản quickstart đã inject rồi chạy ở foreground
#                      (systemd dùng chính lệnh này làm ExecStart)
#   ./dev.sh start     cài unit, enable và start service
#   ./dev.sh stop      stop, disable và gỡ unit service
#   ./dev.sh restart   restart service
#   ./dev.sh status    trạng thái service, cổng, health
#   ./dev.sh logs      xem log service (journald)
#   ./dev.sh render    chỉ sinh .dev/quickstart.sh, không chạy
#
# Nguyên tắc:
#   - scripts/quickstart.sh KHÔNG bị sửa. Mỗi lần chạy, dev.sh copy nó sang
#     .dev/quickstart.sh rồi inject các thay đổi cần thiết. Nhờ vậy `git pull`
#     upstream không bao giờ conflict với quickstart.sh.
#   - File sinh tự động (.dev/, logs/, memory/) được ignore ở
#     .git/info/exclude, không sửa .gitignore của upstream. Tài liệu agent và
#     dev.sh được commit trên branch fork của Sếp.
#   - WebUI (Vite) lắng nghe LAN qua OPENJARVIS_WEB_HOST (mặc định 0.0.0.0:5173)
#     và chấp nhận Host của Cloudflare tunnel + hostname LAN.
#   - API vẫn chỉ bind 127.0.0.1:8000. Vite proxy /v1, /api, /health vào API,
#     nên LAN/Internet đi vào WebUI, không mở trực tiếp cổng API.
#   - Browser không có Tauri: dev.sh gắn Desktop Bridge (scripts/dev-bridge/) vào
#     Vite để WebUI dùng được "Inference source" như app desktop. Lựa chọn lưu ở
#     ~/.openjarvis/inference.json; backend đọc file này khi khởi động (áp dụng
#     sau khi restart). Khi chọn custom, host ghi vào config.toml, API key vào
#     cloud-keys.env — cùng nơi app desktop/WebUI dùng.
#
# Biến môi trường:
#   OPENJARVIS_WEB_HOST          mặc định 0.0.0.0
#   OPENJARVIS_WEB_PORT          mặc định 5173
#   OPENJARVIS_ALLOWED_HOSTS     danh sách Host (phẩy) Vite chấp nhận
#                                mặc định: jarvis.diepxuan.io.vn,jarvis.diepxuan.corp,jarvis
#   OPENJARVIS_SERVICE_NAME      mặc định openjarvis
#   OPENJARVIS_START_TIMEOUT     giây chờ service sẵn sàng (mặc định 300)
#
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

DEV_DIR="${REPO_DIR}/.dev"
INJECTED="${DEV_DIR}/quickstart.sh"
QUICKSTART_SRC="${REPO_DIR}/scripts/quickstart.sh"

SERVICE_NAME="${OPENJARVIS_SERVICE_NAME:-openjarvis}"
UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"

WEB_HOST="${OPENJARVIS_WEB_HOST:-0.0.0.0}"
WEB_PORT="${OPENJARVIS_WEB_PORT:-5173}"
API_PORT="${OPENJARVIS_API_PORT:-8000}"
ALLOWED_HOSTS="${OPENJARVIS_ALLOWED_HOSTS:-jarvis.diepxuan.io.vn,jarvis.diepxuan.corp,jarvis}"
START_TIMEOUT="${OPENJARVIS_START_TIMEOUT:-300}"

PUBLIC_URL="https://jarvis.diepxuan.io.vn"
LAN_URL="http://10.0.0.111:${WEB_PORT}"

# ─── Màu / tiện ích in ───────────────────────────────────────────────────────

if [ -t 1 ]; then
  C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'
  C_DIM=$'\033[2m'; C_END=$'\033[0m'
else
  C_OK=''; C_WARN=''; C_ERR=''; C_DIM=''; C_END=''
fi

info() { printf '%s\n' "$*"; }
ok()   { printf '%s%s%s\n' "$C_OK" "$*" "$C_END"; }
warn() { printf '%s%s%s\n' "$C_WARN" "$*" "$C_END"; }
err()  { printf '%s%s%s\n' "$C_ERR" "$*" "$C_END" >&2; }
dim()  { printf '%s%s%s\n' "$C_DIM" "$*" "$C_END"; }

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    err "Cần chạy bằng root (sudo) để đụng tới systemd."
    exit 1
  fi
}

port_listening() {
  ss -ltn 2>/dev/null | grep -qE "[:.]$1[[:space:]]"
}

service_active() {
  systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null
}

# Trạng thái thực của systemd: active | activating | failed | inactive ...
# `activating/auto-restart` (Restart=on-failure vừa kích hoạt lại) vẫn là
# "đang chạy", khác `systemctl is-active` (trả false trong lúc đó).
service_state() {
  systemctl show "$SERVICE_NAME" -p ActiveState --value 2>/dev/null || true
}

service_running() {
  case "$(service_state)" in
    active|activating) return 0 ;;
    *) return 1 ;;
  esac
}

service_enabled() {
  systemctl is-enabled --quiet "$SERVICE_NAME" 2>/dev/null
}

# ─── Inject quickstart.sh ────────────────────────────────────────────────────

# Sinh .dev/quickstart.sh từ scripts/quickstart.sh.
# Mọi thay đổi nằm ở đây; file gốc trong repo do upstream quản lý.
render_injected() {
  if [ ! -f "$QUICKSTART_SRC" ]; then
    err "Không tìm thấy ${QUICKSTART_SRC}"
    return 1
  fi

  mkdir -p "$DEV_DIR"

  # Ghi ra file tạm rồi mv để không bao giờ chạy phải bản dở dang.
  local tmp="${INJECTED}.tmp.$$"

  python3 - "$QUICKSTART_SRC" "$tmp" <<'PY'
import sys
from pathlib import Path

src_path = Path(sys.argv[1])
out_path = Path(sys.argv[2])
text = src_path.read_text(encoding="utf-8")

def replace_once(old: str, new: str, label: str) -> None:
    global text
    count = text.count(old)
    if count != 1:
        raise SystemExit(
            f"[inject] Không tìm đúng 1 lần cho {label} (tìm thấy {count}). "
            "Upstream có thể đã đổi quickstart.sh — cần cập nhật dev.sh."
        )
    text = text.replace(old, new)

# 1. Backend: khởi động qua scripts/dev-bridge/run-backend.sh (đọc
#    inference.json để thêm --engine/--model) và bỏ &>/dev/null để log đi vào
#    journald. Không có inference.json thì script chạy `jarvis serve` như cũ.
replace_once(
    "uv run jarvis serve --port 8000 &>/dev/null &",
    'bash "${REPO_ROOT}/scripts/dev-bridge/run-backend.sh" &',
    "dòng start backend",
)

# 2. Frontend: bỏ &>/dev/null, dùng config bọc ngoài (Desktop Bridge), bind LAN,
#    cố định cổng, ghi lại PID để giám sát.
replace_once(
    "(cd frontend && npm run dev) &>/dev/null &",
    "(cd frontend && npm run dev -- --config ../scripts/dev-bridge/vite.config.mjs "
    "--host \"${OPENJARVIS_WEB_HOST:-0.0.0.0}\" "
    "--port \"${OPENJARVIS_WEB_PORT:-5173}\" --strictPort) &\n"
    "FRONTEND_PID=$!",
    "dòng start frontend",
)

# 3. Không mở browser khi chạy như service.
replace_once(
    '  Linux)  xdg-open "$URL" 2>/dev/null || true ;;',
    "  Linux)  true ;;",
    "dòng xdg-open",
)

# 4. Thay `wait` cuối script bằng vòng giám sát hai tiến trình con.
#    Khi backend hoặc frontend chết, script thoát khác 0 để systemd restart
#    cả cụm (trap cleanup của quickstart sẽ dọn tiến trình còn lại).
replace_once(
    "\nwait\n",
    "\n"
    "# ── dev.sh: giám sát hai tiến trình con ─────────────────────────────\n"
    "while :; do\n"
    "  if ! kill -0 \"$BACKEND_PID\" 2>/dev/null; then\n"
    "    echo \"[dev.sh] Backend đã thoát — dừng toàn bộ để systemd restart.\" >&2\n"
    "    exit 1\n"
    "  fi\n"
    "  if [ -n \"${FRONTEND_PID:-}\" ] && ! kill -0 \"$FRONTEND_PID\" 2>/dev/null; then\n"
    "    echo \"[dev.sh] Frontend đã thoát — dừng toàn bộ để systemd restart.\" >&2\n"
    "    exit 1\n"
    "  fi\n"
    "  sleep 2\n"
    "done\n",
    "dòng wait cuối script",
)

out_path.write_text(text, encoding="utf-8")
PY

  chmod +x "$tmp"
  mv -f "$tmp" "$INJECTED"
  ok "Đã sinh ${INJECTED} từ scripts/quickstart.sh (file gốc giữ nguyên)."
}

# ─── Lệnh serve ──────────────────────────────────────────────────────────────

cmd_serve() {
  render_injected

  # WebUI lắng nghe LAN + chấp nhận Host của tunnel và hostname LAN.
  export OPENJARVIS_WEB_HOST="$WEB_HOST"
  export OPENJARVIS_WEB_PORT="$WEB_PORT"
  export __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="$ALLOWED_HOSTS"

  # Áp dụng mô hình đã chọn trong WebUI ngay từ bước pull của quickstart
  # (quickstart đọc OPENJARVIS_MODEL ở dòng 256, trước khi start backend).
  # inference.py env chỉ in OPENJARVIS_MODEL cho kind=ollama có model; custom
  # không đặt (không muốn quickstart gọi ollama pull model của endpoint ngoài).
  local infer_py="${REPO_DIR}/scripts/dev-bridge/inference.py"
  if [ -f "$infer_py" ]; then
    local py_bin py_env
    if [ -x "${REPO_DIR}/.venv/bin/python" ]; then
      py_bin="${REPO_DIR}/.venv/bin/python"
    else
      py_bin="$(command -v python3 || command -v python)"
    fi
    # Tách bước lấy output rồi mới eval để lỗi thật không bị `eval` nuốt.
    py_env="$("$py_bin" "$infer_py" env)" || {
      echo "[dev.sh] inference.py env thất bại — dừng khởi động." >&2
      exit 1
    }
    if [ -n "$py_env" ]; then
      eval "$py_env"
    fi
  fi

  exec /usr/bin/bash "$INJECTED"
}

# ─── systemd unit ────────────────────────────────────────────────────────────

write_unit() {
  local node_bin uv_bin cargo_bin venv_bin base_path
  node_bin="$(dirname "$(command -v node 2>/dev/null || echo /usr/bin/node)")"
  uv_bin="$(dirname "$(command -v uv 2>/dev/null || echo /usr/bin/uv)")"
  cargo_bin="$(dirname "$(command -v cargo 2>/dev/null || echo /usr/bin/cargo)")"
  venv_bin="${REPO_DIR}/.venv/bin"
  base_path="${venv_bin}:${node_bin}:${cargo_bin}:${uv_bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

  cat >"$UNIT_PATH" <<EOF
[Unit]
Description=OpenJarvis (dev.sh serve: quickstart đã inject, API + WebUI)
After=network-online.target ollama.service
Wants=network-online.target ollama.service
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
Type=simple
User=root
Group=root
WorkingDirectory=${REPO_DIR}
Environment=HOME=/root
Environment=LANG=C.UTF-8
Environment=OPENJARVIS_HOME=/root/.openjarvis
Environment=OPENJARVIS_WEB_HOST=${WEB_HOST}
Environment=OPENJARVIS_WEB_PORT=${WEB_PORT}
Environment=OPENJARVIS_ALLOWED_HOSTS=${ALLOWED_HOSTS}
Environment=__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${ALLOWED_HOSTS}
Environment=PATH=${base_path}
ExecStart=/usr/bin/bash ${REPO_DIR}/dev.sh serve
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
KillMode=control-group
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${SERVICE_NAME}

[Install]
WantedBy=multi-user.target
EOF

  chmod 0644 "$UNIT_PATH"
  systemctl daemon-reload
}

wait_ready() {
  local waited=0 state

  while [ "$waited" -lt "$START_TIMEOUT" ]; do
    # `systemctl is-active` trả false trong lúc `activating/auto-restart`, nên
    # không dùng nó ở đây: service đang tự khởi động lại vẫn là "đang chạy".
    # Chỉ báo lỗi khi systemd đã bỏ cuộc (failed/inactive).
    state="$(service_state)"
    if ! service_running; then
      err "Service đã dừng trong lúc khởi động (ActiveState=${state:-unknown})."
      journalctl -u "$SERVICE_NAME" -n 60 --no-pager >&2 || true
      return 1
    fi
    if curl -sf "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1 \
       && curl -sf "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1; then
      return 0
    fi
    sleep 3
    waited=$((waited + 3))
  done

  err "Hết ${START_TIMEOUT}s mà API/WebUI chưa sẵn sàng."
  journalctl -u "$SERVICE_NAME" -n 80 --no-pager >&2 || true
  return 1
}

print_endpoints() {
  echo
  ok "OpenJarvis đang chạy"
  info "  Public : ${PUBLIC_URL}"
  info "  LAN    : ${LAN_URL}"
  info "  Local  : http://127.0.0.1:${WEB_PORT}"
  info "  API    : http://127.0.0.1:${API_PORT} (chỉ loopback, WebUI proxy qua Vite)"
  info "  Logs   : ./dev.sh logs"
}

# ─── Lệnh start / stop / restart / status / logs ─────────────────────────────

cmd_start() {
  require_root
  render_injected

  if ! service_running; then
    if port_listening "$API_PORT" || port_listening "$WEB_PORT"; then
      err "Cổng ${API_PORT}/${WEB_PORT} đang do tiến trình khác chiếm (có thể quickstart chạy tay)."
      err "Dừng tiến trình đó trước khi chạy ./dev.sh start. Đang chiếm:"
      ss -ltnp 2>/dev/null | grep -E "[:.](${API_PORT}|${WEB_PORT})[[:space:]]" >&2 || true
      return 1
    fi
  fi

  write_unit

  if service_running; then
    info "Service đang chạy — restart để áp dụng cấu hình mới..."
    systemctl restart "$SERVICE_NAME"
  else
    systemctl enable "$SERVICE_NAME" >/dev/null
    systemctl start "$SERVICE_NAME"
  fi

  info "Chờ API + WebUI sẵn sàng (tối đa ${START_TIMEOUT}s)..."
  if ! wait_ready; then
    return 1
  fi

  print_endpoints
}

cmd_stop() {
  require_root

  # Luôn stop/disable trước khi gỡ unit. Không dùng `list-unit-files` làm
  # điều kiện: lệnh đó trả mã khác 0 khi unit đã bị gỡ, khiến stop/disable bị
  # bỏ qua dù tiến trình vẫn còn chạy.
  systemctl stop "$SERVICE_NAME" 2>/dev/null || true
  systemctl disable "$SERVICE_NAME" 2>/dev/null || true

  if [ -f "$UNIT_PATH" ]; then
    rm -f "$UNIT_PATH"
  fi

  systemctl daemon-reload
  systemctl reset-failed "$SERVICE_NAME" 2>/dev/null || true

  ok "Đã stop, disable và gỡ ${UNIT_PATH}."
  dim "File sinh bởi dev.sh vẫn còn ở ${DEV_DIR} (không ảnh hưởng git)."
}

cmd_restart() {
  require_root
  render_injected
  if [ ! -f "$UNIT_PATH" ]; then
    err "Chưa có ${UNIT_PATH}. Chạy ./dev.sh start trước."
    return 1
  fi
  write_unit
  systemctl restart "$SERVICE_NAME"
  info "Chờ API + WebUI sẵn sàng (tối đa ${START_TIMEOUT}s)..."
  wait_ready || return 1
  print_endpoints
}

cmd_status() {
  info "Service : ${SERVICE_NAME}"
  local state
  state="$(service_state)"
  case "$state" in
    active) ok "  active" ;;
    activating) ok "  activating (auto-restart)" ;;
    *) warn "  ${state:-inactive}" ;;
  esac
  if service_enabled; then
    ok "  enabled"
  else
    dim "  disabled"
  fi
  echo

  info "Cổng đang lắng nghe:"
  ss -ltnp 2>/dev/null | grep -E "[:.](${API_PORT}|${WEB_PORT}|11434)[[:space:]]" || dim "  (không có)"
  echo

  if curl -sf "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then
    ok "API /health: ok"
  else
    warn "API /health: chưa phản hồi"
  fi
  if curl -sf "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1; then
    ok "WebUI local: ok"
  else
    warn "WebUI local: chưa phản hồi"
  fi
  if curl -sf -H "Host: jarvis.diepxuan.io.vn" "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1; then
    ok "WebUI Host tunnel: ok"
  else
    warn "WebUI Host tunnel: bị chặn hoặc chưa phản hồi"
  fi
}

cmd_logs() {
  local follow="${1:-}"
  if [ "$follow" = "-f" ] || [ "$follow" = "--follow" ]; then
    exec journalctl -u "$SERVICE_NAME" -f
  fi
  exec journalctl -u "$SERVICE_NAME" -n 120 --no-pager
}

# ─── Điều hướng ──────────────────────────────────────────────────────────────

usage() {
  cat <<EOF
dev.sh — OpenJarvis (API + WebUI), quickstart.sh giữ nguyên

  ./dev.sh serve     sinh .dev/quickstart.sh (inject) rồi chạy foreground
  ./dev.sh start     cài unit, enable và start service
  ./dev.sh stop      stop, disable và gỡ unit
  ./dev.sh restart   restart service
  ./dev.sh status    trạng thái service, cổng, health
  ./dev.sh logs      log service (dùng: ./dev.sh logs -f để theo dõi)
  ./dev.sh render    chỉ sinh .dev/quickstart.sh

Biến môi trường:
  OPENJARVIS_WEB_HOST        mặc định 0.0.0.0 (WebUI nghe LAN)
  OPENJARVIS_WEB_PORT        mặc định 5173
  OPENJARVIS_ALLOWED_HOSTS   mặc định ${ALLOWED_HOSTS}
  OPENJARVIS_SERVICE_NAME    mặc định openjarvis
  OPENJARVIS_START_TIMEOUT   mặc định 300 giây

Quickstart gốc: scripts/quickstart.sh (không bị sửa)
Bản inject:     .dev/quickstart.sh (ignore ở .git/info/exclude)
Unit:           ${UNIT_PATH}
EOF
}

case "${1:-}" in
  serve)    shift; cmd_serve "$@" ;;
  start)    shift; cmd_start "$@" ;;
  stop)     shift; cmd_stop "$@" ;;
  restart)  shift; cmd_restart "$@" ;;
  status)   shift; cmd_status "$@" ;;
  logs)     shift; cmd_logs "$@" ;;
  render)   shift; render_injected ;;
  -h|--help|help) usage ;;
  *)
    usage
    exit 1
    ;;
esac
