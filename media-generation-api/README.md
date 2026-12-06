# media-generation-api

Node.js API wrapper quanh CLI `media-generation` (Meta media generation), kèm Swagger UI.

## Chạy

```bash
export PATH=/home/hatch/node24/bin:$PATH   # Node 24 ở ~/node24, đừng dùng /usr/local (VM reset là mất)
cd ~/workspace/media-generation-api
npm install
PORT=4002 node server.js
# Docs: http://localhost:4002/api/docs
# Health: curl http://localhost:4002/healthz
```

Biến môi trường:
- `PORT` — mặc định `4002` (3000/3001 là terminal/test-page, 4000/4001 là youtube-music/video nên tránh).
- `MEDIA_GENERATION_BIN` — mặc định `media-generation` (tìm trong PATH, `/opt/hatch/bin/media-generation`).
- `API_KEY` — nếu đặt, mọi `/api/*` (trừ docs) yêu cầu header `x-api-key: <key>`. Mặc định không đặt = mở, chỉ chạy local, đừng expose ra internet.

## Public URL (musetunnel.site)

`https://mediagen.musetunnel.site` — Swagger: `https://mediagen.musetunnel.site/api/docs`

Swagger UI được serve bằng HTML tự viết với asset URL tuyệt đối (`/api/docs/swagger-ui.css`, ...) từ gói `swagger-ui-dist`, không dùng `swagger-ui-express` nữa. Lý do: bản mặc định của nó dùng đường dẫn tương đối `./swagger-ui.css` và dựa vào redirect 301 `/api/docs` → `/api/docs/` — qua tunnel musetunnel redirect này bị nuốt (trả HTML 200 ngay tại `/api/docs`), nên asset rớt về `/api/swagger-ui.css` → 404 + lỗi strict MIME. Bản tuyệt đối chạy được cả `/api/docs` lẫn `/api/docs/`, local lẫn qua tunnel.

App được quản lý bởi `tunnel-apps` (`~/workspace/tunnel-apps/config.json`, uid `mediagen`, server `wss://musetunnel.site`, port 4002); chạy lại bằng `bash ~/workspace/tunnel-apps/start-apps.sh`. Hook `tunnel-apps-watch` poll 60s và wake khi tunnel down.

**POST JSON body đã chạy lại qua public URL (v1.2.0, 2026-12-05):** nguyên nhân gốc là TunnelClient làm mất header `Content-Type` (không phải TunnelServer làm mất body) — đã sửa client, bản Linux mới đã deploy trên VM này. Giờ POST JSON/multipart qua `https://mediagen.musetunnel.site` chạy bình thường; GET với query string vẫn giữ để gọi nhanh từ trình duyệt. Ví dụ POST public:

```bash
curl -X POST -H 'Content-Type: application/json' \
  -d '{"prompt":"a red lantern hanging in front of a wooden house by a lotus pond, Vietnam","orientation":"landscape","timeoutSecs":120}' \
  https://mediagen.musetunnel.site/api/image
```

Lưu ý: bản TunnelServer 1.2.0 mới (health endpoint, URL đăng ký đúng, `web.config` PassThrough) đã đóng gói ở `~/workspace/your_files/tunnel-fix-1.2.0.zip` — kiểm tra `https://musetunnel.site/__tunnel/health` phải trả `version: "1.2.0"` thì mới là bản mới đang chạy.

Muốn sửa ảnh có sẵn: upload file qua multipart, field `images` (tối đa 10 file, 20 MB/file) — đã test qua public URL, chạy. `imagePaths` (đường dẫn file có sẵn trên server) chỉ dùng khi gọi local, không hiện trong Swagger nữa.

### POST /api/avatar-animate — làm video từ ảnh (v1.3.0)

Gọi `media-generation --avatar-animate-image`: ảnh đầu tiên trong field `images` là start frame, `lastFrame` là end frame (hoặc `lastFrameSource: true` để dùng lại ảnh đầu làm end frame). Thêm `prompt`, `durationSeconds` (5–8 giây), `animationMode`, `modelOverride`, `timeoutSecs` tùy ý.

Endpoint này **bất đồng bộ**: làm video mất ~2 phút mà tunnel chỉ chờ tối đa 30 giây nên POST trả ngay `202 {ok, jobId, status: "pending", pollUrl}` — rồi poll `GET /api/jobs/{jobId}` để lấy kết quả. Lưu ý (test 2026-12-06): dịch vụ avatar phía trên hiện trả 502 `upstream_failure` nên chưa tạo được video thật; endpoint vẫn nhận request đúng và báo lỗi thật, thử lại sau khi phía trên hồi phục. Video thường (`POST /api/video`) thì bị chặn riêng với 403 `video_not_available`.

**Chỉ dùng orientation HOẶC aspectRatio, không dùng cả hai:** CLI cấm `--orientation` đi kèm `--aspect-ratio` (lỗi clap, exit 2). API trả 400 với thông báo rõ ràng nếu gửi cả hai. Ngoài ra, qua tunnel, body của response 502 bị thay bằng chữ `error code: 502` trơn (IIS/Cloudflare), nên lỗi CLI giờ map sang 500 để JSON lỗi còn đọc được.

## Endpoints

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/healthz` | `{"ok":true}` |
| GET | `/` | Liệt kê endpoints |
| GET | `/api/docs` | Swagger UI |
| GET | `/api/docs.json` | OpenAPI JSON |
| POST | `/api/image` | Tạo ảnh. JSON hoặc multipart (field `images`, tối đa 10 file) |
| POST | `/api/video` | Tạo video — xem lưu ý dưới |
| POST | `/api/media` | Chung: body thêm `type: "image" \| "video"` |
| POST | `/api/avatar-animate` | Làm video ngắn từ ảnh (start frame `images`, end frame `lastFrame`) — trả 202 + jobId, poll `GET /api/jobs/:jobId` (xem dưới) |
| GET | `/api/jobs/:jobId` | Đọc lại kết quả đã lưu |
| GET | `/outputs/:jobId/:filename` | Tải file ảnh/video đã tạo |

### POST /api/image — ví dụ

```bash
# JSON, chỉ prompt
curl -X POST http://localhost:4002/api/image \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"a cute orange cat sitting in a garden, photorealistic","orientation":"landscape","timeoutSecs":120}'

# Multipart, kèm ảnh gốc để sửa ảnh (image-to-image)
curl -X POST http://localhost:4002/api/image \
  -F 'prompt=make this cat wear a red scarf, keep the same cat and garden' \
  -F 'images=@/path/to/cat.webp'

# Trả về
# {"ok":true,"jobId":"...","mediaType":"image",
#  "files":[{"filename":"media-generation-....webp","url":"/outputs/<jobId>/media-generation-....webp","sizeBytes":656000,"width":1920,"height":1280}],
#  "mediaUrls":["https://scontent.xx.fbcdn.net/..."],"snapshotId":"...","durationMs":8000}
```

Body JSON nhận thêm: `orientation` (`square|vertical|landscape`), `aspectRatio` (`4:5|7:12|9:16`), `format` (`png|jpg|jpeg|webp`), `timeoutSecs` (10–300, mặc định 120), `imagePaths` (mảng đường dẫn file đã có sẵn trên server).

### POST /api/video — ví dụ

```bash
curl -X POST http://localhost:4002/api/video \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"a cute orange cat walking in a garden","timeoutSecs":120}'
# -> HTTP 403 {"ok":false,"error_code":"video_not_available",
#    "error_message":"Video generation isn't available in your country or region."}
```

## Kết quả test thật (2026-12-05, trên VM này)

- `--image-gen` **BỊ TẮT**: trả `{"error_code":"image_gen_disabled","ok":false}`. API này **không dùng** flag đó.
- Ảnh qua `--media-subagent-output-type image`: **chạy được**, 1920×1280 `.webp` ~8s, stdout là 1 JSON với `media_paths` / `media_urls` / `media_dimensions` / `snapshot_id`.
- Sửa ảnh qua conversation-json `[{"text":"..."},{"image":"/abs/path.webp"}]`: **chạy được**.
- Video qua `--media-subagent-output-type video`: **403 `video_not_available`** — giới hạn cố định của tài khoản/khu vực, không phải lỗi tạm thời, thử lại cũng vậy. Endpoint `/api/video` vẫn giữ để lỗi này hiện rõ trong Swagger thay vì giấu đi.

## Cách API gọi CLI (không dùng shell, chống injection)

Dùng `child_process.execFile` với mảng args, không nối chuỗi lệnh:

```
media-generation --media-subagent-output-type image \
  --conversation-json '[{"text":"<prompt>"},{"image":"/abs/path.webp"}]' \
  --output-dir outputs/<jobId> \
  --timeout-secs 120 \
  [--orientation landscape] [--aspect-ratio 9:16] [--image-output-format webp]
```

CLI in 1 JSON ra stdout; API parse JSON đó, map `error_code` sang HTTP status (`video_not_available` → 403, còn lại → 502), lưu `result.json` vào `outputs/<jobId>/` và serve file qua `/outputs/`.

## Cấu trúc

```
media-generation-api/
├── server.js        # Express + Swagger + gọi CLI, toàn bộ logic ở đây
├── package.json
├── README.md
├── outputs/         # file tạo ra, theo từng jobId (gitignore)
└── uploads/         # ảnh upload tạm, theo từng jobId (gitignore)
```

## Lưu ý

- Request đồng bộ: API chờ CLI chạy xong mới trả (ảnh ~8–15s, video fail nhanh ~0.5s). Đừng đặt timeout HTTP client dưới 120s.
- Upload tối đa 10 ảnh, mỗi ảnh tối đa 20 MiB (giới hạn của CLI).
- Không có `--size` trong API: flag đó chỉ dùng cho `--image-gen` (đã bị tắt). Muốn đổi tỉ lệ thì dùng `orientation` / `aspectRatio`.
- `--avatar-animate-image` chưa nối vào API vì cách gọi của nó chưa được test — cần test riêng trước khi thêm endpoint.
