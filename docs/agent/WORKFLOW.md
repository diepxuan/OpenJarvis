# WORKFLOW.md — Quy trình làm việc

## 1. Vòng đời một task

```
1. Đọc task
2. Đọc AGENTS.md / SOUL.md / docs/agent/REFERENCE.md
3. Xác định phạm vi: upstream code hay lớp vận hành
4. Thay đổi ở lớp phù hợp (ưu tiên dev.sh / tài liệu)
5. Self-review: bash -n, Host header, secret
6. Verify thật: dev.sh render/start/status, curl
7. Cập nhật MEMORY.md / docs/agent
8. Báo cáo bằng chứng
```

## 2. Trước khi sửa gì

- `git status` phải cho thấy thay đổi dự kiến (`.dev/`, `logs/`, `memory/` ignore ở
  `.git/info/exclude` không hiện).
- Đọc `dev.sh` hiện tại và phần quickstart liên quan.
- Nếu task đụng engine/provider, tunnel, port, hostname → hỏi Sếp trước.

## 3. Thay đổi vận hành

- Sửa `dev.sh` (không sửa `scripts/quickstart.sh`).
- `./dev.sh render`, `bash -n dev.sh`, `bash -n .dev/quickstart.sh`.
- Kiểm Host header: `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: jarvis.diepxuan.io.vn' http://127.0.0.1:5173/` → 200.
- `./dev.sh start` hoặc `restart`, rồi `./dev.sh status`.
- Kiểm LAN: `curl -s -o /dev/null -w '%{http_code}\n' http://10.0.0.111:5173/` → 200.

## 4. Verify (không được bỏ)

```bash
bash -n dev.sh
./dev.sh render && bash -n .dev/quickstart.sh
./dev.sh status
curl -s http://127.0.0.1:8000/health
curl -s -H 'Host: jarvis.diepxuan.io.vn' http://127.0.0.1:5173/ | head -5
curl -s -o /dev/null -w '%{http_code}\n' https://jarvis.diepxuan.io.vn/
journalctl -u openjarvis -n 50 --no-pager
```

Báo cáo phải nêu: lệnh đã chạy, kết quả, cổng đang nghe, trạng thái service, git status.

## 5. Git flow

Repo này là fork `diepxuan/OpenJarvis` (`origin`), upstream là `open-jarvis/OpenJarvis` (`upstream`):
- Không push/commit thẳng `main` của fork.
- `.dev/`, `logs/`, `memory/` ignore ở `.git/info/exclude`, không bao giờ commit; tài liệu
  agent, `dev.sh`, `scripts/dev-bridge/` commit trên branch fork (`CLAUDE.md` dùng `git add -f`).
- Task code: tạo branch `feat/<mô tả>` hoặc `fix/<mô tả>`; commit tiếng Việt
  (`feat:`, `fix:`, `docs:`, `chore:`); PR lên `diepxuan/OpenJarvis` `main`.
- Cập nhật upstream: `git fetch upstream && git merge upstream/main`.

## 6. Định nghĩa "XONG"

| Mức | Nghĩa | Chấp nhận |
|---|---|---|
| Chạy được | service lên, health ok | ❌ |
| Dùng được | service active, LAN + Host tunnel 200, log rõ, cập nhật tài liệu | ✅ tối thiểu |
| Hoàn thiện | thêm Cloudflare Access/API key, build static, xử lý NIM/vLLM | ✅ mục tiêu sau |

## 7. Khi bị chặn

| Tình huống | Hành động |
|---|---|
| Cổng 8000/5173 bị chiếm | Báo Sếp, chỉ rõ tiến trình; không tự kill |
| Upstream đổi quickstart | Báo, sửa `render_injected` trong `dev.sh` |
| Tunnel đổi hostname | Sửa `OPENJARVIS_ALLOWED_HOSTS`, báo Sếp |
| Thiếu dữ kiện | Đọc source/docs; vẫn thiếu → hỏi Sếp |
| Lỗi sau 2-3 lần thử | Dừng, đọc log, không đoán mò |
