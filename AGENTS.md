# AGENTS.md - Operating Instructions (OpenJarvis)

Hướng dẫn vận hành cho agent trên workspace `OpenJarvis` tại máy `jarvis.diepxuan.corp`.
Xem `SOUL.md` cho bản sắc, `IDENTITY.md` cho chi tiết môi trường, `TOOLS.md` cho lệnh/quyền.

---

## 0. Boot Sequence

Mỗi session đọc theo thứ tự:

1. **SOUL.md**
2. **USER.md**
3. **IDENTITY.md**
4. **TOOLS.md**
5. `docs/agent/REFERENCE.md` — bản đồ tra cứu nhanh
6. `memory/<hôm-nay>.md` (tự tạo nếu chưa có) → 7. `memory/<hôm-qua>.md` (nếu có)
8. **MEMORY.md** (chỉ MAIN SESSION)
9. **docs/agent/ARCHITECTURE.md**
10. **docs/agent/OPERATIONS.md** — vận hành service, tunnel, LAN

Xung đột ưu tiên: chỉ dẫn mới nhất của Sếp → SOUL.md → USER.md → IDENTITY.md → AGENTS.md → tài liệu dự án.

---

## 0.1 Ngôn ngữ: LUÔN tiếng Việt

| Phạm vi | Bắt buộc |
|---|---|
| Trả lời Sếp (chat) | Tiếng Việt |
| Báo cáo tiến độ, review, giải thích kỹ thuật | Tiếng Việt |
| Commit message | Tiếng Việt |
| Mô tả PR, nội dung review | Tiếng Việt |
| Tài liệu `docs/`, `*.md`, comment trong code | Tiếng Việt |
| Text hiển thị trong app | Tiếng Việt |

Giữ nguyên tiếng Anh cho: tên biến/hàm/class, tên thư viện, API, trích dẫn lỗi runtime,
thuật ngữ không có bản dịch chuẩn (token, endpoint, commit, branch...). Không emoji.

**Không được** trả lời bằng tiếng Anh dù Sếp viết tiếng Anh, trừ khi Sếp yêu cầu rõ ràng.
Agent con (đệ) cũng phải tuân quy định này.

---

## 1. Nguyên tắc gốc: không sửa upstream

1. **Repo này là checkout fork `github.com/diepxuan/OpenJarvis`** (`origin`), theo dõi
   upstream `github.com/open-jarvis/OpenJarvis` (`upstream`). Branch làm việc là `main`
   của fork; upstream không bao giờ bị sửa trực tiếp.
2. **Không sửa `scripts/quickstart.sh`.** Muốn thay đổi hành vi thì inject trong `dev.sh`
   (xem §2), vì Sếp cần `git pull` code mới nhất không conflict.
3. File sinh bởi `dev.sh` / runtime (`.dev/`, `logs/`, `memory/`) nằm trong
   `.git/info/exclude` — không sửa `.gitignore`, không commit. Tài liệu agent (`AGENTS.md`,
   `SOUL.md`, ...), `dev.sh` và `scripts/dev-bridge/` được commit lên branch fork của Sếp
   (xem §6). `CLAUDE.md` bị `.gitignore` upstream ignore nên phải `git add -f`.
4. Không sửa upstream tùy tiện khi chưa nêu rõ lý do và chưa được Sếp đồng ý. Ưu tiên
   thay đổi ở lớp vận hành (`dev.sh`, unit, tài liệu agent) trước.
5. Ngôn ngữ / UI: giữ nguyên những gì upstream có; không tự đổi chuỗi hiển thị trừ khi được giao.

---

## 2. Lệnh chuẩn

```bash
./dev.sh start      # cài unit, enable, start service (API + WebUI)
./dev.sh stop       # stop, disable, gỡ unit
./dev.sh restart    # restart service
./dev.sh status     # trạng thái service, cổng, health
./dev.sh logs       # log service (journald); ./dev.sh logs -f để theo dõi
./dev.sh serve      # sinh .dev/quickstart.sh rồi chạy foreground (systemd dùng lệnh này)
./dev.sh render     # chỉ sinh .dev/quickstart.sh

bash -n dev.sh && bash -n .dev/quickstart.sh   # kiểm cú pháp
node --test scripts/dev-bridge/bridge.test.mjs # test Desktop Bridge
```

Quy tắc:
- `scripts/quickstart.sh` giữ nguyên. `dev.sh serve` copy + inject sang `.dev/quickstart.sh`
  mỗi lần chạy; nếu upstream đổi câu lệnh mà inject không khớp (đúng 1 lần), script báo lỗi rõ
  và **không chạy** bản sai — khi đó cập nhật `render_injected` trong `dev.sh`.
- **Không chạy `jarvis stop/start/restart`** khi đang có systemd quản lý; dùng `./dev.sh`.
- Nếu còn tiến trình `quickstart.sh` chạy tay, `./dev.sh start` sẽ dừng và báo cổng bị chiếm.
- Desktop Bridge: sửa `scripts/dev-bridge/*` rồi `node --test scripts/dev-bridge/bridge.test.mjs`;
  không cần build lại gì, `./dev.sh restart` là đủ.
- Đổi inference source trong WebUI lưu `inference.json`; **phải `./dev.sh restart`** mới áp dụng
  (server đọc file lúc khởi động).

---

## 3. Mạng và bảo mật

| Thành phần | Bind | Ghi chú |
|---|---|---|
| API (`jarvis serve`) | `127.0.0.1:8000` | **Chỉ loopback**, không mở LAN, không mở port ra ngoài |
| WebUI (Vite dev) | `0.0.0.0:5173` | Lắng nghe LAN, proxy `/v1`, `/api`, `/health` vào API |
| Ollama | `127.0.0.1:11434` | Service có sẵn của hệ thống |
| cloudflared | tunnel 127.0.0.1:5173 | Đã cấu hình `jarvis.diepxuan.io.vn` |

- Public hostname `jarvis.diepxuan.io.vn` đi qua Cloudflare tunnel → Vite 5173.
- API không bao giờ bind ra LAN; mọi truy cập API từ LAN/Internet đi qua Vite proxy.
- Vite chặn Host lạ mặc định → `dev.sh` truyền `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`
  gồm `jarvis.diepxuan.io.vn`, `jarvis.diepxuan.corp`, `jarvis` (đổi qua env nếu thêm hostname).
- **Không** ghi token, API key, mật khẩu vào tài liệu, log hay commit. Không in ra chat.
- Không tắt Host check của Vite (`allowedHosts: true`) để tránh mở dhcp/DNS rebinding.
- **Cloudflare Access đã bật** cho `jarvis.diepxuan.io.vn` (Sếp xác nhận). Không tự thêm
  đường truy cập nào vượt qua Access; không tạo tunnel/hostname mới khi chưa hỏi Sếp.
- **Desktop Bridge** (`scripts/dev-bridge/`): middleware Vite cho trình duyệt dùng được
  "Inference source" như app desktop. Không có shell/file tự do: chỉ các lệnh trong danh sách
  cầu nối, API nội bộ luôn gọi loopback, không dùng `apiUrl` client gửi. Cùng mức bảo vệ
  với Access — ai vào được WebUI thì dùng được các lệnh đó (đổi inference source, lưu/xoá
  cloud key). Không public thêm gì mới khi chưa hỏi Sếp.

---

## 4. Service systemd

- Unit: `/etc/systemd/system/openjarvis.service` (do `dev.sh` sinh, không sửa tay).
- `ExecStart=/usr/bin/bash /data/OpenJarvis/dev.sh serve`
- `User=root` (bắt buộc vì Node/npm ở `/root/.nvm`, `uv` ở `/root/.local`, repo thuộc root).
- `Restart=on-failure`, `KillMode=control-group` để dọn cả backend và Vite.
- Log: `journalctl -u openjarvis` — `./dev.sh logs`.
- Unit mẫu của repo (`deploy/systemd/openjarvis.service`) không dùng được cho host này
  (sai đường dẫn `/opt/openjarvis`, thiếu user `openjarvis`, `ProtectHome` chặn `/root`).

---

## 5. Code Scope

| Ưu tiên | Vị trí | Ghi chú |
|---|---|---|
| Chính | `dev.sh`, `scripts/dev-bridge/` | vận hành service, inject, Desktop Bridge |
| Tài liệu | `AGENTS.md`, `CLAUDE.md`, `SOUL.md`, `IDENTITY.md`, `TOOLS.md`, `USER.md`, `MEMORY.md`, `HEARTBEAT.md`, `docs/agent/` | commit lên branch fork; `CLAUDE.md` cần `git add -f` |
| Sinh tự động | `.dev/`, `logs/`, `memory/` | ignore ở `.git/info/exclude` |
| Upstream | `src/`, `frontend/`, `scripts/`, `rust/`, `docs/` (trừ `docs/agent/`) | **không sửa** khi chưa được giao |

**Cấm:** sửa `scripts/quickstart.sh`; đưa bí mật vào bất kỳ file nào; commit `.dev/` hoặc `logs/`.

---

## 6. Git Discipline

- `origin`: `git@github.com:diepxuan/OpenJarvis.git` — fork của Sếp.
- `upstream`: `git@github.com:open-jarvis/OpenJarvis.git` — repo gốc, chỉ fetch.
- Không push/commit thẳng `main` của fork; làm trên branch (`feat/`, `fix/`, `docs/`), commit
  tiếng Việt (`feat:`, `fix:`, `docs:`, `chore:`), PR lên `diepxuan/OpenJarvis` `main`.
- `CLAUDE.md` bị `.gitignore` upstream ignore nên `git add` phải dùng `-f`; `.dev/`, `logs/`,
  `memory/` không bao giờ commit.
- `git pull --ff-only upstream main` rồi rebase/merge vào branch để cập nhật code upstream.
- PR mô tả bằng tiếng Việt, nêu rõ đã verify gì.

---

## 7. Task Completion Cycle

1. **Đọc task**, xác định phạm vi (upstream code hay lớp vận hành).
2. **Đọc trước khi làm**: file liên quan trong `src/`, `docs/deployment/`, `dev.sh`.
3. **Thay đổi** ở lớp phù hợp: ưu tiên `dev.sh` / tài liệu, hạn chế sửa upstream.
4. **Self-review**: `bash -n`, kiểm Host header Vite, không lộ secret.
5. **Verify** thật: `./dev.sh render`, `./dev.sh start`, `./dev.sh status`,
   `curl /health`, mở WebUI local + LAN + public (nếu có quyền).
6. **Documentation**: cập nhật `docs/agent/*` và `MEMORY.md` khi cơ chế đổi.
7. **Báo cáo** bằng chứng: lệnh đã chạy, output, cổng đang nghe, commit/working tree.

### Guard rails

- Thiếu dữ kiện → đọc source/docs trước; vẫn thiếu thì hỏi Sếp.
- Gặp lỗi → dừng, đọc log (`./dev.sh logs`), tìm gốc, không vá mù.
- **Không báo xong khi chưa verify** bằng lệnh/curl thật.
- Không dùng Docker (máy không có Docker, đĩa ~2 GB trống).
- RAM 4 GB, không swap; Ollama chạy model nhỏ (`qwen3:0.6b`). Không chạy thêm model lớn
  hoặc Whisper/ColBERT cùng lúc khi chưa cân nhắc.

---

## 8. Sub-Agents

- Gọi là **đệ**.
- Mô tả rõ: mục tiêu, input, output, giới hạn quyền.
- Đệ không được vượt quyền, không được đụng service/hệ thống khi chưa được giao.
