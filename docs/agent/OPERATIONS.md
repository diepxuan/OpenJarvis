# OPERATIONS.md — Vận hành OpenJarvis trên host này

## 1. Lệnh vận hành

```bash
./dev.sh render      # sinh .dev/quickstart.sh (không chạy)
./dev.sh serve       # chạy foreground (systemd dùng lệnh này)
./dev.sh start       # cài unit, enable, start, chờ health
./dev.sh stop        # stop, disable, gỡ unit
./dev.sh restart     # restart + chờ health
./dev.sh status      # service, enabled, cổng, health
./dev.sh logs        # journald 120 dòng cuối; ./dev.sh logs -f để theo dõi
```

- `dev.sh start` kiểm tra cổng 8000/5173 trước khi enable; nếu còn quickstart chạy tay
  → dừng và in tiến trình đang chiếm.
- `dev.sh stop` xoá unit nhưng giữ `.dev/` (sinh lại khi start).
- Unit: `/etc/systemd/system/openjarvis.service`; `User=root`;
  `Restart=on-failure`; `KillMode=control-group`; log qua journald `SyslogIdentifier=openjarvis`.

## 2. Mạng & Cloudflare

| Mục | Giá trị |
|---|---|
| Public hostname | `jarvis.diepxuan.io.vn` |
| Tunnel | `cloudflared.service` (token `/etc/cloudflared/token`) |
| Ingress | `jarvis.diepxuan.io.vn` → `http://localhost:5173`; còn lại `http_status:404` |
| LAN | `http://10.0.0.111:5173` |
| API | chỉ `127.0.0.1:8000` |

Kiểm tra:

```bash
systemctl is-active cloudflared
journalctl -u cloudflared --no-pager | grep -E 'Updated to new configuration|ingress' | tail
curl -s -o /dev/null -w '%{http_code}\n' https://jarvis.diepxuan.io.vn/
curl -s -H 'Host: jarvis.diepxuan.io.vn' http://127.0.0.1:5173/ | head
```

### Vite host

Vite 8 chặn Host lạ mặc định. `dev.sh` truyền:
`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=jarvis.diepxuan.io.vn,jarvis.diepxuan.corp,jarvis`.
Muốn thêm hostname: đặt `OPENJARVIS_ALLOWED_HOSTS` (phẩy) khi `dev.sh start`.
Không bật `allowedHosts: true`.

## 3. Thay đổi hành vi (inject)

`dev.sh render` thay 4 điểm trong `scripts/quickstart.sh`:

| # | Điểm gốc | Bản inject | Mục đích |
|---|---|---|---|
| 1 | `uv run jarvis serve --port 8000 &>/dev/null &` | `bash "${REPO_ROOT}/scripts/dev-bridge/run-backend.sh" &` | đọc `inference.json` + log ra journald |
| 2 | `(cd frontend && npm run dev) &>/dev/null &` | `--config ../scripts/dev-bridge/vite.config.mjs --host ${...} --port ${...} --strictPort`, lưu `FRONTEND_PID` | LAN + cổng cố định + giám sát + Desktop Bridge |
| 3 | `Linux) xdg-open ...` | `true` | không mở browser khi chạy service |
| 4 | `wait` cuối | vòng giám sát 2 PID, chết → exit 1 | systemd restart cả cụm |

Nếu upstream đổi các dòng này, `render` báo:
`[inject] Không tìm đúng 1 lần cho ...` → cập nhật `render_injected` trong `dev.sh`.

## 3.1 Desktop Bridge (Inference source trên WebUI)

Trước đây WebUI báo `Inference source is configurable in the desktop app only.` vì `isTauri()`
false. `dev.sh` giờ gắn Desktop Bridge vào Vite để trình duyệt dùng được tính năng này:

| Thành phần | Vai trò |
|---|---|
| `scripts/dev-bridge/shim.js` | Chèn trước module chính: `window.__TAURI_INTERNALS__` tối thiểu (invoke + callback) |
| `scripts/dev-bridge/vite.mjs` | Plugin Vite: chèn shim, mở `POST /__desktop/invoke` |
| `scripts/dev-bridge/vite.config.mjs` | Bọc `frontend/vite.config.ts`, thêm plugin |
| `scripts/dev-bridge/bridge.mjs` | Danh sách lệnh cố định, gọi API loopback, đọc/ghi file trạng thái |
| `scripts/dev-bridge/inference.py` | Đọc `inference.json` → `--engine`/`--model` cho lần khởi động |
| `scripts/dev-bridge/run-backend.sh` | Chạy `jarvis serve` theo `inference.json` |

Hành vi:

- Chọn **Ollama**: `inference.json` = `{kind:'ollama',confirmed:true}`; model trống → `qwen3:0.6b`.
- Chọn **Custom**: cần Server URL + Model; host được chuẩn hoá (bỏ `/v1`, `/`), ghi
  `[engine.<engine>] host` vào `/root/.openjarvis/config.toml`; API key (nếu có) ghi
  `<ENGINE>_API_KEY` vào `/root/.openjarvis/cloud-keys.env` (0600).
- **Phải `./dev.sh restart`** sau khi đổi nguồn mới áp dụng (server đọc lúc khởi động).
- Save trong Settings WebUI ghi đè hai file trên; `reset` chỉ xoá `inference.json`.
- Khi khởi động, `run-backend.sh` nạp `cloud-keys.env` vào env của `jarvis serve`
  (`inference.py env-keys`) — cùng cách app desktop truyền key vào tiến trình con. Không nạp
  thì key mất sau lần restart vì server chỉ tự nạp `credentials.toml`.
- Bridge chỉ gọi `127.0.0.1:8000`, bỏ qua `apiUrl` client gửi; yêu cầu
  `Content-Type: application/json`, chặn `Sec-Fetch-Site: cross-site`, từ chối `plugin:*`,
  `run_jarvis_command` và lệnh lạ. Không có shell/file tự do.
- Bảo mật: cùng mức với WebUI (Cloudflare Access). Ai vào được WebUI thì đổi được inference
  source và lưu/xoá cloud key.
- Test: `node --test scripts/dev-bridge/bridge.test.mjs` (26 test, không chạm state thật;
  có test chạy trực tiếp `inference.py` bằng python của `.venv`).
- Bridge gửi `Authorization: Bearer` khi API loopback bật `OPENJARVIS_API_KEY` (đọc từ env
  hoặc `[server.auth]` trong `config.toml`); 401/5xx thành lỗi, không báo "Connected" giả.
- `save_cloud_key` chỉ POST key tới tiến trình loopback chứng minh được chủ sở hữu
  (`server.json` + `/proc/<pid>/cmdline` có `jarvis`); nếu không chắc thì chỉ ghi file.
- `get_setup_status`: API sống + `/health` 503 → `phase:'error'` (`Engine unhealthy`), API chưa
  lên → `phase:'starting'`. Bấm "Change inference source" (reset) → `requires_source:true`
  để chooser hiện lại; chọn nguồn xong trở về `requires_source:false`.

### Bản vá engine health (gateway chậm, vd. 9router)

- Upstream `_OpenAICompatibleEngine.health()` gọi `GET /v1/models` với timeout cứng 2s.
  Với gateway chậm (9router: p50 ~1.9s, max ~2.6s), engine bị coi là chết lúc khởi động
  ("engine 'lmstudio' is unavailable ... no substitute") và systemd restart vòng lặp.
- `/health` gọi `engine.health()` đồng bộ trong async handler nên mỗi poll chặn event loop
  ~2s; 10 request đồng thời mất ~18s.
- Bản vá ở lớp vận hành: `scripts/dev-bridge/pypatch/` (`engine_health.py` +
  `sitecustomize.py`). `run-backend.sh` bật `OPENJARVIS_ENGINE_HEALTH_PATCH=1`, đặt
  `OPENJARVIS_ENGINE_HEALTH_TIMEOUT` (mặc định 10s), `OPENJARVIS_ENGINE_HEALTH_TTL`
  (mặc định 5s) và thêm thư mục vào `PYTHONPATH`. `sitecustomize` chỉ áp dụng khi tiến trình
  là `jarvis serve` (bỏ qua các lệnh CLI khác); vì dùng tên `sitecustomize` nên nó thay
  `/usr/lib/python3.13/sitecustomize.py` của distro cho các tiến trình Python con — chấp
  nhận được (chỉ là hook apport vô hại) vì tiện nạp tự động.
- `health()` trả giá trị cache ngay và làm mới nền. Hệ quả: khi gateway vừa chết, phải chờ
  tối đa xấp xỉ **TTL + timeout** (~15s mặc định) mới thấy `False`; trong lúc đó `/health`
  vẫn 200. Đây là đánh đổi có chủ đích để `/health` không chặn event loop.
- Bản vá có lock để nhiều thread gọi lần đầu chỉ probe 1 lần; lỗi khởi tạo thread refresh
  không làm `health()` ném exception và nhả cờ `running` để lần sau thử lại; giá trị
  `inf/nan/<=0` của timeout bị bỏ qua (fallback 10s); probe fail được log debug.
- Không sửa code upstream; tắt bản vá bằng cách bỏ `scripts/dev-bridge/pypatch/`.
- Test: `PYTHONPATH=scripts/dev-bridge/pypatch .venv/bin/python -m unittest
  scripts/dev-bridge/pypatch/test_engine_health.py` (8 test: cache/TTL, timeout, race khởi
  tạo, lỗi Thread.start, inf/nan, class không có `__dict__`).
- `dev.sh`: `service_state`/`service_running` chấp nhận `active|activating` dùng cho cả
  `wait_ready`, `start`, `status` — `systemctl is-active` trả false trong lúc
  `activating/auto-restart` nên trước đây báo sai "Service đã dừng"/"inactive".

## 4. Sự cố thường gặp

| Triệu chứng | Nguyên nhân | Cách xử lý |
|---|---|---|
| `dev.sh start` báo cổng bị chiếm | quickstart chạy tay trong SSH | Dừng script quickstart (Ctrl-C / SIGTERM) rồi chạy lại |
| Public 403 `host is not allowed` | thiếu allowed host | `OPENJARVIS_ALLOWED_HOSTS=...,<host>` rồi `dev.sh start` |
| Public 503 | cloudflared chưa có ingress | kiểm `journalctl -u cloudflared` |
| Public 502 | Vite/API chết | `./dev.sh status`, `./dev.sh logs` |
| `/health` 503 | Ollama không phản hồi | `systemctl status ollama`, `curl 127.0.0.1:11434/api/tags` |
| Service chết lặp | quickstart fail (thiếu dep, cổng, model) | `./dev.sh logs`, `journalctl -u openjarvis -n 200` |
| RAM cao | Ollama nạp model | `free -h`, `ollama ps` |
| `__main__?` xuất hiện | file rác ngoài ý muốn | xoá; không thuộc repo |
| `Inference source is configurable in the desktop app only.` | chưa qua `dev.sh` (chạy `npm run dev` trực tiếp) | chạy `./dev.sh restart`; kiểm `/__desktop/shim.js` trả 200 |
| Đã Save nguồn nhưng `/v1/info` không đổi | server chưa restart | `./dev.sh restart` |
| Custom endpoint lỗi kết nối | thiếu `[engine.<key>] host` | kiểm `/root/.openjarvis/config.toml`; server log báo `Backend theo inference.json` |

## 5. Cập nhật upstream

```bash
git fetch upstream
git merge upstream/main   # trên branch làm việc
./dev.sh restart          # render lại + restart service
```

- `scripts/quickstart.sh` không bị sửa nên pull/merge không conflict.
- Tài liệu agent (`AGENTS.md`, `SOUL.md`, ...) commit trên branch fork, không merge vào
  upstream; `.dev/`, `logs/`, `memory/` ignore ở `.git/info/exclude`, không commit.
- Nếu upstream đổi câu lệnh inject → `dev.sh render` báo lỗi; sửa `dev.sh` trước khi start.

## 6. Rollback

```bash
./dev.sh stop
git status            # phải sạch
# chạy lại quickstart tay nếu cần: bash scripts/quickstart.sh
```
