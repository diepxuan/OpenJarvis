# TOOLS.md - Local Notes (OpenJarvis)

File này ghi chú các chi tiết riêng của môi trường `OpenJarvis`.

## Nguyên tắc

- Không lưu bí mật, token, mật khẩu hoặc dữ liệu nhạy cảm.
- Không ghi lại hướng dẫn chung có thể sống trong skill/plugin.
- Khi thêm tool mới, ghi rõ phạm vi và cách nhận diện.

## Môi trường

| Thành phần | Giá trị |
|---|---|
| OS | Debian 13 (trixie), systemd 257 |
| Hostname / LAN | `jarvis.diepxuan.corp` / `10.0.0.111` |
| Repo | `/data/OpenJarvis` |
| Python | `/data/OpenJarvis/.venv/bin/python` (3.13.5) |
| uv | `/root/.local/bin/uv` (0.14.0) |
| Node / npm | `/root/.nvm/versions/node/v26.15.1/bin/node` / npm 11.21.3 |
| Rust | `/root/.cargo/bin` (maturin build extension) |
| Ollama | `/usr/local/bin/ollama`, service `ollama.service` |
| Tunnel | `/usr/bin/cloudflared`, service `cloudflared.service`, token `/etc/cloudflared/token` |

## Lệnh theo nhóm quyền

**Read-only (chạy luôn):**

- `cat`, `head`, `tail`, `grep`, `rg`, `diff`, `ls`, `stat`, `ss -ltnp`
- `bash -n dev.sh`, `bash -n .dev/quickstart.sh`
- `git status/log/diff/show`
- `journalctl -u openjarvis`, `systemctl status openjarvis`
- `curl` health/local (không gửi dữ liệu nhạy cảm ra ngoài)

**Ghi local (chạy luôn):**

- Sửa `dev.sh`, tài liệu agent (`*.md` ignore ở `.git/info/exclude`)
- `./dev.sh render` — sinh `.dev/quickstart.sh`
- `git pull --ff-only upstream main` để cập nhật upstream (rồi rebase/merge vào branch)

**Cần Sếp duyệt:**

- `./dev.sh start/stop/restart` (đụng systemd + service chạy thật)
- Sửa bất kỳ file upstream nào (`scripts/quickstart.sh`, `src/`, `frontend/`, ...)
- Đổi tunnel/hostname/Cloudflare, mở port, thêm domain
- Cài package toàn hệ thống, `apt`, đổi cấu hình Ollama
- Push/merge lên `main` của fork hoặc repo upstream

## Lưu ý môi trường

- Không có Docker; đĩa `/` ~2 GB trống → không build image.
- RAM 4 GB, không swap; Ollama nạp `qwen3:0.6b` ~2.5 GB → tránh chạy thêm model lớn.
- `scripts/quickstart.sh` không sửa; mọi thay đổi ở `dev.sh` (inject bằng python3, kiểm đúng 1 lần khớp).
- Vite chặn Host lạ: phải truyền `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`.
- Desktop Bridge: `node --test scripts/dev-bridge/bridge.test.mjs`; không có shell/file tự do, API luôn gọi loopback.
- API bind `127.0.0.1:8000`; WebUI bind `0.0.0.0:5173`; cloudflared trỏ `http://localhost:5173`.
- `dev.sh start` kiểm cổng đang chiếm (quickstart chạy tay) trước khi enable service.
- Log service qua journald (`./dev.sh logs`), không dùng file log trong repo.

## Đường dẫn tra cứu

| Cần gì | Đường dẫn |
|---|---|
| Hướng dẫn agent | `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, `USER.md`, `MEMORY.md` |
| Bản đồ tra cứu | `docs/agent/REFERENCE.md` |
| Kiến trúc + mạng | `docs/agent/ARCHITECTURE.md` |
| Vận hành + sự cố | `docs/agent/OPERATIONS.md` |
| Quy trình | `docs/agent/WORKFLOW.md` |
| Deploy upstream | `docs/deployment/systemd.md`, `docs/deployment/api-server.md`, `docs/deployment/docker.md` |
| Kiến trúc upstream | `docs/architecture/*` |
| Cấu hình mẫu | `configs/openjarvis/config.toml`, `configs/openjarvis/examples/*` |
| Unit mẫu | `deploy/systemd/openjarvis.service` (không dùng trực tiếp trên host này) |
