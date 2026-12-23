# OpenJarvis — Long-term Memory

Memory dài hạn cho Bột trên dự án `OpenJarvis` (máy `jarvis.diepxuan.corp`).
Ghi lại quyết định, bài học, trạng thái thật. Đọc trước mọi task lớn để không lặp lại lỗi cũ.

Cập nhật lần cuối: 2026-12-22 — Desktop Bridge (Inference source trên WebUI) hoàn tất;
Cloudflare Access đã bật; chuyển sang fork `diepxuan/OpenJarvis`; tài liệu agent được commit
lên branch `feat/webui-desktop-bridge` (PR #1 đã merge `8a4bd15d`); review và sửa lỗi ở PR #2
(đã merge `663d79e3`); vá engine health + wait_ready ở PR #4 (đã merge `ca05e90f`).

---

## 0. Quy tắc cố định

- **Luôn tiếng Việt.** Chat, báo cáo, commit message, tài liệu, comment — không cần Sếp nhắc lại.
- **Không sửa `scripts/quickstart.sh`.** `dev.sh serve` copy rồi inject sang `.dev/quickstart.sh`.
  Nhờ vậy `git pull` upstream không conflict.
- **`.dev/`, `logs/`, `memory/` ignore ở `.git/info/exclude`** — không sửa `.gitignore` upstream;
  các file này không bao giờ commit. Tài liệu agent, `dev.sh`, `scripts/dev-bridge/` được
  commit trên branch fork của Sếp (PR #1 `8a4bd15d`, PR #2 `663d79e3`, PR #4 `ca05e90f` đã merge).
- **API chỉ loopback `127.0.0.1:8000`**; WebUI Vite nghe LAN `0.0.0.0:5173`; tunnel trỏ 5173.
- **Không dùng Docker** (không có Docker, đĩa ~2 GB trống, RAM 4 GB không swap).
- **Engine/provider giữ mặc định hiện tại** trừ khi Sếp đổi trong WebUI (lưu `inference.json`).
- **Không lưu bí mật** trong tài liệu/log/commit/chat.
- **Verify thật** trước khi báo xong: `./dev.sh render`, `start`, `status`, curl health + Host tunnel.
- **Cloudflare Access đã bật** cho `jarvis.diepxuan.io.vn` (Sếp xác nhận). Không tạo đường vào
  nào vượt Access.

---

## 1. Trạng thái vận hành (2026-12-22)

| Thành phần | Trạng thái |
|---|---|
| `ollama.service` | enabled, active; model `qwen3:0.6b`; `127.0.0.1:11434` |
| `cloudflared.service` | enabled, active; ingress `jarvis.diepxuan.io.vn` → `http://localhost:5173` |
| Cloudflare Access | đã bật cho hostname public |
| `openjarvis.service` | do `dev.sh` quản lý; `ExecStart=/usr/bin/bash /data/OpenJarvis/dev.sh serve` |
| API | `127.0.0.1:8000` (không mở LAN/public) |
| WebUI | `0.0.0.0:5173` (LAN `http://10.0.0.111:5173`, public `https://jarvis.diepxuan.io.vn`) |
| State | `/root/.openjarvis` — chưa có `config.toml`/`inference.json` sau khi test (đã dọn) |
| Quickstart chạy tay | không còn chạy; chỉ systemd quản lý |
| Git | fork `diepxuan/OpenJarvis` (`origin`), upstream `open-jarvis/OpenJarvis` (`upstream`) |

### Rủi ro còn lại

1. **WebUI không có auth riêng** — bảo vệ bằng Cloudflare Access. Ai vào được WebUI (qua Access)
   cũng dùng được Desktop Bridge: đổi inference source, lưu/xoá cloud key. Không có shell/file
   tự do trong bridge, nhưng đây là bề mặt cần nhớ khi thêm đường truy cập mới.
2. **NIM cloud tự xuất hiện**: engine `nim` luôn đăng ký, host mặc định
   `https://integrate.api.nvidia.com`; `/v1/models` không auth trả 200 → 26 model NVIDIA
   đang được liệt kê. Chưa chặn ở phiên bản đầu (Sếp muốn giữ mặc định).
3. **Self-reference engine**: `[engine.vllm].host` mặc định `http://localhost:8000` trùng cổng API;
   khi server đang chạy, probe vLLM đọc chính `/v1/models` của mình.
4. **RAM 4 GB**: Ollama `qwen3:0.6b` chiếm ~2.5 GB khi nạp; tránh chạy thêm model lớn/Whisper/ColBERT.
5. `scripts/quickstart.sh` luôn redirect log backend/frontend vào `/dev/null` → `dev.sh` inject
   bỏ redirect để log vào journald. Nếu upstream đổi dòng này, inject báo lỗi rõ và dừng.
6. Unit mẫu `deploy/systemd/openjarvis.service` **không dùng được** trên host này
   (sai đường dẫn `/opt/openjarvis`, thiếu user `openjarvis`, `ProtectHome` chặn `/root`).
7. **Vite `preloadModel`** vẫn gọi `127.0.0.1:11434` trực tiếp từ browser (lỗi có sẵn của bản
   web, không phải do bridge).

---

## 2. Quyết định kiến trúc

| Quyết định | Lý do |
|---|---|
| Dùng `dev.sh` render + inject `quickstart.sh` | Giữ upstream không conflict; Sếp chỉ pull code mới nhất |
| Service chạy bằng `root` | Node/npm ở `/root/.nvm`, `uv` ở `/root/.local`, repo thuộc root |
| WebUI bind `0.0.0.0:5173` | Sếp cần WebUI nghe LAN + tunnel; API vẫn loopback |
| Vite proxy `/v1`, `/api`, `/health` | Người ngoài chỉ chạm Vite; API không mở port |
| Không dùng static build (`npm run build`) ở phiên bản đầu | Giữ đúng luồng quickstart hiện tại |
| Không bật API key ở phiên bản đầu | Cloudflare Access bảo vệ; key sẽ cần nhập trong Settings WebUI |
| Desktop Bridge trong `scripts/dev-bridge/` | WebUI cần `isTauri()` true để hiện "Inference source"; không sửa upstream |
| Lưu lựa chọn nguồn ở `~/.openjarvis/inference.json` | Cùng file app desktop dùng; backend đọc lúc khởi động |
| Custom endpoint: `[engine.<key>] host` vào `config.toml` | `jarvis serve` không có cờ host; desktop cũng ghi config.toml |
| Bridge luôn lưu `confirmed: true` | Server do dev.sh quản lý, không có bước chờ managed-backend |
| `get_api_base` = `window.location.origin` (shim) | LAN/public phải gọi cùng origin, không gọi 127.0.0.1 của máy người dùng |

---

## 3. Cơ chế `dev.sh`

- `render`: python3 thay 4 điểm trong `scripts/quickstart.sh`, **đúng 1 lần khớp**, ghi `.dev/quickstart.sh`
  1. backend: `bash "${REPO_ROOT}/scripts/dev-bridge/run-backend.sh" &` (bỏ `&>/dev/null`)
  2. frontend thêm `--config ../scripts/dev-bridge/vite.config.mjs --host ${OPENJARVIS_WEB_HOST:-0.0.0.0}
     --port ${OPENJARVIS_WEB_PORT:-5173} --strictPort`, lưu `FRONTEND_PID=$!`
  3. `xdg-open` → `true` (không mở browser khi chạy service)
  4. `wait` cuối → vòng giám sát `BACKEND_PID`/`FRONTEND_PID`; chết một cái → exit 1 → systemd restart
- `serve`: `render` rồi exec bash `.dev/quickstart.sh` với
  `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=jarvis.diepxuan.io.vn,jarvis.diepxuan.corp,jarvis`.
- `start`: kiểm cổng đang chiếm (quickstart chạy tay) → ghi unit → enable/start → chờ health (300s).
- `stop`: stop, disable, xoá unit, daemon-reload; giữ `.dev/` cho lần sau.
- Unit sinh tại `/etc/systemd/system/openjarvis.service`; `Restart=on-failure`, `KillMode=control-group`.

---

## 4. Desktop Bridge (Inference source trên WebUI)

Lỗi gốc: `Inference source is configurable in the desktop app only.` — frontend chỉ cho đổi
nguồn khi `isTauri()` true (`window.__TAURI_INTERNALS__`), server Python không có khái niệm
"desktop" và không có API đổi engine lúc chạy.

Giải pháp: `dev.sh` gắn bridge vào Vite (không sửa `frontend/`):

| File | Vai trò |
|---|---|
| `scripts/dev-bridge/shim.js` | `window.__TAURI_INTERNALS__` tối thiểu; chèn trước module chính (script cổng, không phải module) |
| `scripts/dev-bridge/vite.mjs` | Plugin Vite: chèn shim, mở `POST /__desktop/invoke` + `GET /__desktop/shim.js` |
| `scripts/dev-bridge/vite.config.mjs` | Bọc `frontend/vite.config.ts` (import trực tiếp, không chép) + thêm plugin |
| `scripts/dev-bridge/bridge.mjs` | Danh sách lệnh cố định; gọi API loopback; đọc/ghi file trạng thái |
| `scripts/dev-bridge/inference.py` | Đọc `inference.json` → `OPENJARVIS_SERVE_ARGS`; `env-keys` nạp `cloud-keys.env`; ghi host vào `config.toml` |
| `scripts/dev-bridge/run-backend.sh` | Nạp cloud key vào env, chạy `jarvis serve` + args từ `inference.json` |
| `scripts/dev-bridge/bridge.test.mjs` | 26 test (node --test), thư mục tạm + API giả |

Hành vi:
- Chọn **Ollama**: `inference.json` = `{kind:'ollama',confirmed:true}`; model trống → `qwen3:0.6b`
  (Sếp chốt giữ mặc định này, không lấy default theo RAM của desktop).
- Chọn **Custom**: bắt buộc Server URL + Model; host chuẩn hoá (bỏ `/v1`, `/`); ghi
  `[engine.<engine>] host` vào `/root/.openjarvis/config.toml`; API key (nếu có) ghi
  `<ENGINE>_API_KEY` vào `/root/.openjarvis/cloud-keys.env` (0600).
- **Phải `./dev.sh restart`** sau khi đổi nguồn mới áp dụng.
- Bridge chỉ gọi `127.0.0.1:8000`, bỏ qua `apiUrl` client gửi; yêu cầu `Content-Type: application/json`;
  chặn `Sec-Fetch-Site: cross-site`; từ chối `plugin:*`, `run_jarvis_command`, lệnh lạ.
- Lệnh đọc API ánh xạ sang endpoint nội bộ: `/health`, `/v1/telemetry/*`, `/v1/traces`,
  `/v1/learning/*`, `/v1/memory/*`, `/v1/agents`, `/v1/models`, `/v1/savings`, `/v1/speech/*`;
  `search_memory` → `POST /v1/memory/search`; pull/delete → `/v1/models/*`; transcribe → multipart
  `/v1/speech/transcribe`.
- Trong UI: Save trong Settings hiện `Saved — restart the app to apply.` — đúng nghĩa là
  `./dev.sh restart`.
- Test thật đã chạy: lưu custom `lmstudio` trỏ endpoint giả `127.0.0.1:9999` → `./dev.sh restart`
  → `/v1/info` = `{"model":"fake-lmstudio-model","engine":"multi"}`; trả về Ollama → `/v1/info`
  = `qwen3:0.6b`. Đã dọn `inference.json`/`config.toml`/`cloud-keys.env` sau test.

---

## 5. Lỗi đã gặp / bài học

- **Vite chặn Host tunnel**: `https://jarvis.diepxuan.io.vn` trả 403 `This host is not allowed`.
  Sửa bằng `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` (đúng cơ chế Vite 8). Không dùng `allowedHosts: true`.
- **Vite mặc định không nghe LAN**: phải truyền `--host 0.0.0.0` (đã đưa vào inject).
- **Thứ tự shim**: phải chèn `<script src="/__desktop/shim.js">` (không phải module) vào
  `head-prepend`; module chính bị hoãn nên shim chạy trước. `index.html` bị inject sau
  `@vite/client` nhưng trước `src/main.tsx`.
- **`get_api_base` trong shim** phải trả `window.location.origin`; nếu để bridge trả
  `127.0.0.1:8000` thì trình duyệt từ xa gọi máy người dùng → hỏng.
- **Rust `set_inference_source` lưu `model` cho cả kind ollama** — bridge bản đầu bỏ model
  ollama, test bắt được, đã sửa.
- **`set_engine_host_in_config` của desktop chỉ ghi host, không đổi `engine.default`** —
  `inference.py` làm giống vậy; engine ép bằng `--engine`.
- **`tomlkit` không có ở python3 hệ thống** (chỉ `.venv`); `inference.py apply-host` được
  `run-backend.sh` gọi bằng `.venv/bin/python`.
- **Bash `set -u` + mảng rỗng**: dùng `${args[@]+"${args[@]}"}` khi `args` rỗng.
- **`docs/agent` không có trong upstream** (`git ls-files docs/agent` rỗng) nên an toàn để file
  tài liệu local mà không đụng code upstream.
- **File rác `__main__?`** (81 byte) đã xoá; nếu thấy lại, kiểm tra vì không thuộc repo.
- **`jarvis auth generate-key` trong docs là sai**: lệnh thật là `jarvis auth create-key`.
- **Git identity**: repo không có `user.name/user.email` cấu hình riêng; đã đặt cục bộ
  `caothu159 <caothu159@users.noreply.github.com>`.
- **`CLAUDE.md` bị upstream `.gitignore` dòng 91 ignore** — khi thêm vào commit phải
  `git add -f CLAUDE.md`.
- **Bridge sau review (M1-M6/L1-L5)**: gửi Bearer khi `OPENJARVIS_API_KEY` bật; reload cloud key
  chỉ khi loopback server chứng minh chủ sở hữu (`server.json` + `/proc/<pid>/cmdline`);
  `/health` 503 -> `phase:'error'`; non-2xx thành lỗi; reset -> `requires_source:true`;
  `normalizeHost` hạ scheme; `inference.py` chặn config.toml sai shape, chịu UTF-8 hỏng,
  tôn trọng `OPENJARVIS_CONFIG`.
- **Key đã lưu trong `cloud-keys.env` phải được nạp vào env của `jarvis serve`**
  (`inference.py env-keys` trong `run-backend.sh`), vì server chỉ tự nạp `credentials.toml`
  (`inject_credentials`); `cloud-keys.env` chỉ đọc lúc chat cloud. App desktop cũng truyền key
  vào env của tiến trình con (`cloud_keys_for_inference`). Không nạp thì key mất sau restart.
- **`OPENJARVIS_MODEL` phải export trong `dev.sh serve`** (trước khi quickstart chạy), vì
  quickstart pull model ở bước 6 trước khi start backend; `run-backend.sh` export chỉ có tác
  dụng cho `jarvis serve`.
- **Inference source hiện tại (Sếp đặt 2026-12-23)**: custom `lmstudio` →
  `http://9router.diepxuan.corp:3000`, model `jarvis` (combo 9router tên `jarvis`, trỏ combo
  `default`), key `LMSTUDIO_API_KEY` trong `/root/.openjarvis/cloud-keys.env`, host ghi vào
  `config.toml`. `./dev.sh restart` mới áp dụng.
- **Health check engine OpenAI-compat của upstream timeout cứng 2s**: 9router `/v1/models`
  p50 ~1.9s (9/20 lần >2s) → engine bị coi là chết lúc khởi động và `/health` chặn event loop
  ~2s mỗi request. Bản vá ở `scripts/dev-bridge/pypatch/` (nạp qua `sitecustomize` +
  `PYTHONPATH` khi `run-backend.sh` chạy `jarvis serve`), timeout 10s + cache 5s + refresh nền.
  `/health` sau vá: ~0.002s (10 request đồng thời ~0.06s; trước: 2.4s/18.6s).
  Đánh đổi: khi gateway chết, phát hiện trễ tối đa ~TTL+timeout (~15s); `health()` có
  lock chống race, lỗi Thread.start không raise và nhả cờ running, inf/nan fallback 10s.
- **`wait_ready` của `dev.sh` không dùng `systemctl is-active`**: trả false trong lúc
  `activating/auto-restart` → báo sai "Service đã dừng"; dùng `systemctl show -p ActiveState`
  và chấp nhận `active|activating`.
- **`gh` CLI đã cài và đăng nhập sẵn** (`/usr/bin/gh`, `~/.config/gh/hosts.yml`, tài khoản
  `caothu159`, quyền ADMIN trên `diepxuan/OpenJarvis`). Tạo PR bằng
  `gh pr create --repo diepxuan/OpenJarvis --base main --head <branch>`. Không in token ra output.
  PR #1: https://github.com/diepxuan/OpenJarvis/pull/1 (đã merge `8a4bd15d`),
  PR #2: https://github.com/diepxuan/OpenJarvis/pull/2 (đã merge `663d79e3`),
  PR #4: https://github.com/diepxuan/OpenJarvis/pull/4 (đã merge `ca05e90f`; branch đã xoá,
  local `main` theo `origin/main`).

---

## 6. Backlog

- Cân nhắc build frontend tĩnh (`npm run build` → `src/openjarvis/server/static`) để phục vụ
  WebUI từ API 8000, bỏ Vite dev khi vận hành dài hạn. (Khi đó bridge phải chuyển sang API.)
- Rà soát NIM cloud (có muốn chặn hoàn toàn không) và self-reference vLLM.
- Quy trình update: `git fetch upstream && git merge upstream/main` → `./dev.sh restart`.
- Có thể thêm nút "Restart" hoặc tự restart trong bridge? Chưa làm — cần quyết định (bridge
  không được tự đụng systemd).
- Sửa `preloadModel` phía web (đang gọi `127.0.0.1:11434`) nếu Sếp muốn dùng WebUI public
  hoàn toàn không phụ thuộc Ollama trên máy người dùng.
