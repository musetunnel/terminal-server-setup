# terminal-server-setup

Muse terminal + media-generation API + tunnel stack: exposes a command-mode web terminal (`terminal-server`, port 3001) and an image/video generation API (`media-generation-api`, port 4002) as `https://<uid>.musetunnel.site` through the TunnelServer running on the VPS (IIS, `musetunnel.site`, no token). Linux-only.

Updated for **tunnel fix 1.2.0** (`Content-Type` forwarding, keep-alive + auto-reconnect, `/__tunnel/health`) and `media-generation-api` managed by the same launcher.

## Contents

- `terminal-server/` — Node command-mode web terminal (port 3001): `POST /api/run`, `POST /api/cancel`, `GET /healthz`. Browser shows input via local echo; Enter sends one POST and prints the result. No Socket.IO, no polling. Authenticated by `Authorization: Bearer <auth-token>` or a 1-hour `terminal_session` cookie (`auth-token` is NOT in this repo — create one during install).
- `media-generation-api/` — Node (Express + Swagger UI at `/api/docs`) wrapper around the `media-generation` CLI (port 4002): `POST`/`GET /api/image`, `POST /api/video`, `POST /api/media`, `POST /api/avatar-animate` (async `202` + `GET /api/jobs/:jobId`), `GET /healthz`. Managed by the same `tunnel-apps` launcher.
- `tunnel-apps/` — Pure bash launcher (`config.json` + `start-apps.sh`, requires `jq`, no Python). Starts apps and their `TunnelClient` processes, and restarts only when `command`/`port`/`uid` changes compared to `state/applied.json`.
- `hooks/` — `tunnel-apps-watch` hook (definition, script, poll schedule). Polls every 60s and wakes Muse once per down episode or when `config.json` changes.
- `tunnel-client/linux-x64/TunnelClient` — 64 MB self-contained .NET binary (v1.2.0) that registers a UID with TunnelServer and forwards public HTTP requests concurrently to the local app port.

## Prerequisites

- **Node v24** installed at `~/node24` (home survives VM resets; config uses `/home/hatch/node24/bin/node` — never rely on `/usr/local/bin/node`, which VM resets wipe).
- **`jq`** — used by the bash launcher and watch hook to parse `config.json`.
- **No Python required** — both the launcher and restart script are pure bash.
- **TunnelServer** already live on the VPS (`musetunnel.site`, wildcard DNS `*.musetunnel.site` → VPS, IIS binding `*:80:*.musetunnel.site`).

## Install (fresh Linux VM)

```bash
# 1. Clone (repo is public — no login needed):
git clone https://github.com/musetunnel/terminal-server-setup.git ~/workspace/terminal-server-setup
cd ~/workspace/terminal-server-setup

# 2. Lay out the files where the launcher expects them:
cp -r terminal-server tunnel-apps media-generation-api ~/workspace/
cp -r hooks/* ~/hooks/ 2>/dev/null || (mkdir -p ~/hooks && cp -r hooks/* ~/hooks/)
mkdir -p ~/workspace/tunnel-dotnet/publish/linux-x64/client
cp tunnel-client/linux-x64/TunnelClient ~/workspace/tunnel-dotnet/publish/linux-x64/client/
chmod +x ~/workspace/tunnel-dotnet/publish/linux-x64/client/TunnelClient
chmod +x ~/workspace/tunnel-apps/start-apps.sh ~/hooks/scripts/tunnel-apps-watch.sh

# 3. Create a fresh bearer token for terminal-server (never reuse one from another machine):
/home/hatch/node24/bin/node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > ~/workspace/terminal-server/auth-token
chmod 600 ~/workspace/terminal-server/auth-token

# 4. Install npm dependencies:
cd ~/workspace/terminal-server && /home/hatch/node24/bin/npm install
cd ~/workspace/media-generation-api && /home/hatch/node24/bin/npm install

# 5. Edit ~/workspace/tunnel-apps/config.json (set your uids, ports, commands).

# 6. Start all enabled apps and tunnels:
bash ~/workspace/tunnel-apps/start-apps.sh

# 7. Register the hook files under ~/hooks/ and enable tunnel-apps-watch.
```

## Verify

```bash
# TunnelServer version check (expect {"ok":true,"version":"1.2.0",...})
curl https://musetunnel.site/__tunnel/health

# terminal-server (local + public)
curl http://127.0.0.1:3001/healthz            # {"ok":true}
curl https://<uid>.musetunnel.site/healthz
TOKEN=$(cat ~/workspace/terminal-server/auth-token)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"ls"}' https://<uid>.musetunnel.site/api/run

# media-generation-api (local + public; Swagger UI at /api/docs)
curl http://127.0.0.1:4002/healthz            # {"ok":true}
curl https://<mediagen-uid>.musetunnel.site/healthz
```

## After a VM reset

VM resets wipe `/usr/local`, while home (`~/node24` and `~/workspace`) survives. Because the launcher is pure bash, a wiped Python stdlib no longer breaks recovery.

- If `~/node24` is ever missing, download the Node 24 Linux tarball to home and extract with `tar --no-same-owner` (never extract into the 512 MB `/tmp` tmpfs).
- Run `bash ~/workspace/tunnel-apps/start-apps.sh` and verify the public URLs (the `tunnel-apps-watch` hook also handles recovery when it wakes).

## Notes & Gotchas

- **Keep-alive & auto-reconnect (TunnelClient 1.2.0):** sends an app-level `{"type":"ping"}` every 20s and reconnects with 2s → 30s backoff, re-registering the UID each time. The launcher + `tunnel-apps-watch` hook serve as the second line of defence if the client process dies or becomes stale.
- **POST bodies through the tunnel:** TunnelClient 1.2.0 forwards content headers (`Content-Type`) properly so JSON and multipart POST bodies arrive intact. Stop running `TunnelClient` processes before overwriting the binary to avoid `Text file busy`.
- **Tunnel timeouts & protocol limits:** plain HTTP only (WebSocket through the tunnel times out after 15s). HTTP requests time out after 30s (`504 Tunnel timeout`), so slow tasks (such as `POST /api/avatar-animate`, ~2 min) run asynchronously (`202` + `jobId`, poll `GET /api/jobs/:jobId`).
- **`terminal-server` command mode:** `cwd` is restricted to `/home/hatch/workspace`, `cd` is tracked client-side, one command runs at a time (`409` if busy), 30s default / 120s max timeout, 64 KB output cap. Interactive TUIs (`vim`, `nano`, `less`, `top`, `ssh`), Tab completion, and Ctrl-R are not supported.
- **`POST /api/cancel`** requires a JSON body (`{}`) — IIS returns `411` for a bodyless POST.
- **`media-generation-api`:** pass `orientation` OR `aspectRatio` (not both). `POST /api/video` returns `403 video_not_available` (account/region restriction). Uses `--media-subagent-output-type` (CLI `--image-gen` is disabled).
- **Security:** keep `auth-token` on disk only (`chmod 600`), never commit it or print its value.
- Full playbook: [SKILL.md](SKILL.md) (skill `terminal-server-setup`).
