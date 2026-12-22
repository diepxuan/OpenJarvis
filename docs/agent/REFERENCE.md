# REFERENCE.md — Bản đồ tra cứu nhanh (OpenJarvis)

Bản đồ tra cứu cho agent khi làm việc trên OpenJarvis tại `/data/OpenJarvis`.
Tài liệu này chỉ mô tả hiện trạng đã khảo sát, không phải hướng dẫn upstream.

---

## 1. Thư mục & thành phần

| Cần gì | Đường dẫn |
|---|---|
| Vận hành service | `dev.sh`, `docs/agent/OPERATIONS.md` |
| Desktop Bridge | `scripts/dev-bridge/` (`bridge.mjs`, `vite.mjs`, `shim.js`, `inference.py`, `run-backend.sh`) |
| Quickstart gốc | `scripts/quickstart.sh` (không sửa) |
| Bản quickstart đã inject | `.dev/quickstart.sh` (sinh bởi `dev.sh render`, ignore `.git/info/exclude`) |
| Unit systemd | `/etc/systemd/system/openjarvis.service` (sinh bởi `dev.sh start`) |
| State runtime | `/root/.openjarvis/` (DB, server.pid/json, credentials; `inference.json`/`config.toml`/`cloud-keys.env` khi có) |
| API server | `src/openjarvis/cli/serve.py`, `src/openjarvis/server/*` |
| Engine | `src/openjarvis/engine/*` (ollama, vllm, nim, ...) |
| Agent | `src/openjarvis/agents/*` |
| Tools | `src/openjarvis/tools/*` |
| Frontend | `frontend/` (React 19, Vite 8, Tauri) |
| Frontend build | `frontend/vite.config.ts` (`outDir: ../src/openjarvis/server/static`) |
| Rust extension | `rust/` (workspace, binding `openjarvis-python`) |
| Tài liệu upstream | `README.md`, `docs/deployment/*`, `docs/architecture/*`, `docs/getting-started/*` |
| Cấu hình mẫu | `configs/openjarvis/config.toml`, `configs/openjarvis/examples/*` |
| Unit mẫu | `deploy/systemd/openjarvis.service` (không dùng trực tiếp trên host này) |

---

## 2. Cổng & URL

| Thành phần | Bind | URL |
|---|---|---|
| OpenJarvis API | `127.0.0.1:8000` | http://127.0.0.1:8000 |
| WebUI (Vite dev) | `0.0.0.0:5173` | http://127.0.0.1:5173 · http://10.0.0.111:5173 |
| Public (Cloudflare tunnel) | cloudflared → 5173 | https://jarvis.diepxuan.io.vn |
| Ollama | `127.0.0.1:11434` | http://127.0.0.1:11434 |
| cloudflared metrics | `127.0.0.1:20241` | — |

---

## 3. API chính (OpenAI-compatible)

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/health` | `{"status":"ok"}` (503 nếu engine lỗi) |
| GET | `/v1/models` | danh sách model của các engine đã phát hiện |
| GET | `/v1/info` | model / agent / engine hiện tại |
| POST | `/v1/chat/completions` | OpenAI-compatible, hỗ trợ `stream: true` |
| GET | `/v1/savings` | thống kê tiết kiệm |
| WS | `/v1/chat/stream`, `/v1/agents/events` | auth qua subprotocol khi có API key |
| GET | `/dashboard` | dashboard HTML |
| GET | `/docs` | OpenAPI UI (bị gate nếu có API key) |

Khi đặt `OPENJARVIS_API_KEY`, mọi `/v1/*`, `/api/*`, `/metrics`, `/docs` cần
`Authorization: Bearer <key>`; `/health` và webhook không cần.

---

## 4. Engine & model

- Mặc định hiện tại: `engine.default = llamacpp` (không có binary) → fallback `ollama`.
- Model duy nhất của Ollama: `qwen3:0.6b` (522 MB).
- Engine `nim` luôn đăng ký, host mặc định `https://integrate.api.nvidia.com`;
  endpoint `/v1/models` không auth trả 200 → đang liệt kê model NVIDIA cloud.
- `[engine.vllm].host` mặc định `http://localhost:8000` trùng cổng API.
- `MultiEngine` định tuyến theo tên model; không fallback cross local/cloud.

---

## 5. Lệnh hay dùng

```bash
./dev.sh status
./dev.sh logs -f
./dev.sh render
bash -n dev.sh
curl -s http://127.0.0.1:8000/health
curl -s -H 'Host: jarvis.diepxuan.io.vn' http://127.0.0.1:5173/ | head
journalctl -u openjarvis -n 100 --no-pager
ss -ltnp | grep -E ':(8000|5173|11434)\b'
```

---

## 6. Tra cứu sự cố nhanh

| Hiện tượng | Xem |
|---|---|
| WebUI 403 `Host ... not allowed` | `docs/agent/OPERATIONS.md` §Vite host |
| Service không lên | `./dev.sh logs`, `journalctl -u openjarvis` |
| Cổng 8000/5173 đã bị chiếm | `ss -ltnp`, tiến trình `quickstart.sh` chạy tay |
| `/health` 503 | Ollama `curl 127.0.0.1:11434/api/tags` |
| Public 503 | `cloudflared` ingress, `journalctl -u cloudflared` |
| RAM căng | `free -h`, `ollama ps` |
| WebUI báo lỗi `desktop app only` | chạy qua `dev.sh`, không phải `npm run dev` trực tiếp |
| Đổi inference source chưa có tác dụng | `./dev.sh restart` |
