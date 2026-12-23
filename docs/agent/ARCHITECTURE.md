# ARCHITECTURE.md — Kiến trúc OpenJarvis trên host này

## 1. Tổng quan

```
Sếp / trình duyệt
   │  HTTPS
   ▼
Cloudflare edge ── tunnel (cloudflared.service)
   │  http://localhost:5173
   ▼
Vite dev server (0.0.0.0:5173)  ← LAN http://10.0.0.111:5173
   │  proxy /v1, /api, /health (ws: true)
   ▼
OpenJarvis API (127.0.0.1:8000) — uvicorn/FastAPI
   │
   ├─ Ollama (127.0.0.1:11434) — qwen3:0.6b
   ├─ engine nim (cloud, host mặc định NVIDIA, không key)
   ├─ agent manager/scheduler (SQLite /root/.openjarvis)
   └─ tools, memory, traces, telemetry
```

Nguyên tắc mạng: **API không mở LAN/public**. Mọi truy cập từ LAN/Internet đi qua Vite
(dev server) hoặc tunnel → Vite → proxy → API loopback.

## 2. Thành phần

| Thành phần | Vai trò |
|---|---|
| `dev.sh` | Sinh `.dev/quickstart.sh` bằng inject, quản lý unit `openjarvis.service` |
| `scripts/quickstart.sh` | Luồng gốc: kiểm Python/uv/Rust/Node/Ollama, cài deps, build Rust, npm install, start backend + frontend, mở browser |
| `.dev/quickstart.sh` | Bản inject: backend qua `run-backend.sh` (đọc `inference.json`), frontend bind LAN + strict port + config Desktop Bridge, không mở browser, giám sát 2 tiến trình con |
| API server | FastAPI/uvicorn, OpenAI-compatible; static SPA nếu có `src/openjarvis/server/static/` (chưa build) |
| Frontend | React 19 + Vite 8; dev proxy; PWA (manifest standalone) |
| Rust | Extension PyO3 `openjarvis_rust` — bắt buộc cho storage/memory |
| State | `/root/.openjarvis`: SQLite (agents/memory/traces/telemetry/digest/audit), server.pid/json, `inference.json`, `config.toml`, `cloud-keys.env` (0600) |
| Systemd | `ollama.service`, `cloudflared.service`, `openjarvis.service` (do `dev.sh` sinh) |
| Desktop Bridge | `scripts/dev-bridge/`: shim `__TAURI_INTERNALS__`, Vite middleware `/__desktop/invoke`, cầu nối lệnh Tauri |

## 3. Luồng khởi động service

1. `systemd` chạy `ExecStart=/usr/bin/bash /data/OpenJarvis/dev.sh serve`.
2. `dev.sh serve` → `render_injected` → python3 thay 4 điểm trong `scripts/quickstart.sh`
   → `.dev/quickstart.sh`.
3. `exec bash .dev/quickstart.sh` với env:
   - `OPENJARVIS_WEB_HOST=0.0.0.0`, `OPENJARVIS_WEB_PORT=5173`
   - `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=jarvis.diepxuan.io.vn,jarvis.diepxuan.corp,jarvis`
   - `PATH` gồm `.venv/bin`, node, cargo, uv, hệ thống.
4. Quickstart chạy kiểm tra, setup, build, rồi:
   - `bash scripts/dev-bridge/run-backend.sh` → `uv run jarvis serve --port 8000` (+ `--engine`/`--model`
     nếu có `inference.json`); log ra journald
   - `(cd frontend && npm run dev -- --config ../scripts/dev-bridge/vite.config.mjs --host 0.0.0.0
     --port 5173 --strictPort)`
   - vòng giám sát: backend hoặc frontend chết → exit 1 → systemd restart.
5. `dev.sh start` chờ `127.0.0.1:8000/health` và `127.0.0.1:5173/` đều 200.

## 4. Vì sao inject thay vì sửa quickstart

- `scripts/quickstart.sh` là file upstream; sửa sẽ conflict khi `git pull`.
- `dev.sh render` kiểm **đúng 1 lần khớp** cho từng đoạn thay thế; nếu upstream đổi, script
  dừng và báo cần cập nhật `dev.sh` thay vì chạy bản sai.
- Mọi file sinh ra nằm trong `.dev/` (cùng `logs/`, `memory/`), đã ignore ở `.git/info/exclude`.

## 5. Ràng buộc kỹ thuật

| Ràng buộc | Hệ quả |
|---|---|
| RAM 4 GB, không swap | Chỉ model nhỏ; không chạy thêm model lớn |
| Không GPU | Không dùng vLLM/sglang thực tế |
| Không Docker, đĩa ~2 GB trống | Không build image |
| Node/uv nằm dưới `/root` | Service chạy bằng root |
| Vite 8 mặc định chặn Host lạ | Phải truyền `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` |
| `OPENJARVIS_HOME` ngoài source tree | State ở `/root/.openjarvis`, không nằm trong repo |
