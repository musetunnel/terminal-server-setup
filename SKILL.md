---
name: terminal-server-setup
description: Set up, rebuild or repair the Muse terminal + tunnel stack on a Linux VM: terminal-server (command-mode web terminal, port 3001), tunnel-apps launcher (config.json + start-apps.sh, pure bash, no Python), TunnelClient (Linux self-contained, 64 MB), the tunnel-apps-watch hook, and the media-generation-api image service (port 4002, same launcher). Use when someone asks to "setup terminal-server", "cài terminal", "dựng lại tunnel Muse", "zip terminal tunnel", "terminal-server-setup", "media-generation-api", or when a VM reset wiped Node and the tunnels are down.
---

# terminal-server-setup

Updated 2026-12-06: tunnel fix 1.2.0 (Content-Type + keep-alive + `/__tunnel/health`) and media-generation-api as a third tunnel-apps app.

The stack that puts a web terminal and an image-generation API on the public internet as
`https://<uid>.musetunnel.site`, through the TunnelServer already running on
the VPS (IIS, `musetunnel.site`, no token). Three layers, all Linux-only:

1. **Apps** — `terminal-server` (Node, port 3001) and `media-generation-api` (Node, port 4002).
2. **Tunnel** — `TunnelClient` (Linux self-contained .NET, 64 MB) registers a UID
   with the TunnelServer and forwards public requests to the local app port.
3. **Launcher + watch** — `tunnel-apps/start-apps.sh` starts apps + clients from
   `config.json`; the `tunnel-apps-watch` hook polls every 60s and wakes Muse
   once per down episode.

## File tree (the minimal set)

```
terminal-server/               # 6.1 MB
├── server.js                  # POST /api/run, POST /api/cancel, GET /healthz
├── terminal-ui.js             # serves static files + terminal_session cookie
├── app.js                     # v5 command mode: POST on Enter, local echo
├── index.html
├── restart-terminal.sh        # kills node server.js in this cwd, runs start-apps.sh
├── package.json / package-lock.json   # only @xterm/* is used now
├── README.md
├── auth-token                 # Bearer token (NOT in the zip — recreate it, see below)
└── node_modules/
    └── @xterm/
        ├── xterm
        └── addon-fit

tunnel-apps/                   # 64 KB
├── config.json                # apps: terminal-server (<uid>:3001), media-generation-api (<mediagen-uid>:4002)
├── start-apps.sh              # launcher bang bash (khong can Python nua)
├── README.md
├── logs/                      # app.log + tunnel.log per app (runtime-generated)
└── state/                     # applied.json + pid files (runtime-generated)

hooks/                         # only the tunnel-apps-watch files
├── definitions/tunnel-apps-watch.json
├── scripts/tunnel-apps-watch.sh
├── state/tunnel-apps-watch.json
├── logs/tunnel-apps-watch.jsonl
└── runtime/poll-schedule/tunnel-apps-watch.json

tunnel-client/linux-x64/TunnelClient   # 64 MB self-contained binary

media-generation-api/          # image/video API (port 4002), see section below
├── server.js                  # Express + Swagger, POST /api/image|video|media|avatar-animate
├── package.json / package-lock.json / README.md
└── outputs/ uploads/          # runtime-generated, not in zips
```

## How it works (command mode, no Socket.IO)

Socket.IO was removed 2026-12-03 (v5). The browser types a command, shows it
instantly by local echo, and on Enter sends **one** `POST /api/run` with
`{command, cwd, timeoutMs}`. The server spawns `bash -c <command>` (one at a
time, 409 if busy, 30s default / 120s max, 64 KB output cap), `cwd` must stay
inside `/home/hatch/workspace`. `cd` is tracked client-side in `app.js`.
History is ↑/↓, Ctrl-C cancels the running command (`POST /api/cancel`),
Ctrl-L clears. Auth is `Authorization: Bearer <auth-token>` or the
`terminal_session` cookie (1h) set when the page is first opened with Bearer.
What does NOT work anymore: vim/nano/less/top/ssh, Tab completion, Ctrl-R.

The tunnel is concurrent since 2026-12-03: TunnelClient handles each request
on its own Task (WS sends locked), so a held long-poll no longer blocks input.
WebSocket through the tunnel does NOT work (15s timeout) — plain HTTP only.

## media-generation-api (third app, same launcher)

Image/video API on port 4002 (`~/workspace/media-generation-api/`, Express +
Swagger at `/api/docs`), public at `https://mediagen.musetunnel.site`.
It is NOT in the GitHub repo — it is distributed as a zip (with this SKILL.md).
Managed by the same `tunnel-apps` launcher: add to `config.json`
(app `media-generation-api`, uid `mediagen`, server `wss://musetunnel.site`,
port 4002) and run `start-apps.sh`. Install deps first:
`cd ~/workspace/media-generation-api && /home/hatch/node24/bin/npm install`.

- `POST /api/image` — JSON body `{prompt, orientation, aspectRatio, format,
  timeoutSecs}` (orientation OR aspectRatio, not both). Multipart `images`
  field for image-to-image. `GET /api/image` takes the same fields as query.
- `POST /api/video` — exists but returns 403 `video_not_available` for this
  account/region (lasting restriction). `POST /api/media` — same, with
  `type: "image" | "video"` in the body.
- `POST /api/avatar-animate` — animate an image: multipart `images` (first
  = start frame), `lastFrame` (end frame), `prompt`, `durationSeconds` 5–8.
  ASYNC: returns 202 `{jobId, status:"pending"}`, poll `GET /api/jobs/:jobId`
  (avatar takes ~2 min, over the tunnel's 30s limit). Upstream avatar
  service currently 502 `upstream_failure` (2026-12-06) — the endpoint is
  valid, the failure is reported honestly.
- The CLI's `--image-gen` is disabled; the API uses
  `--media-subagent-output-type`. No `imagePaths` in the public docs (a
  server-side path, localhost-only) — public image-to-image uploads files.

## Prerequisites

- **Node v24.22.1 at `~/node24`** (home survives VM resets). Config commands
  use the absolute path `/home/hatch/node24/bin/node`. Never rely on
  `/usr/local/bin/node` — `/usr/local` is wiped by VM resets.
- **`jq`** — the bash launcher parses `config.json` with it.
- **No Python needed anymore** (since 2026-12-04 the launcher and the
  restart script are pure bash; Python's stdlib used to get wiped by VM
  resets and break the old `start-apps.py`).
- **TunnelServer already live on the VPS** (`musetunnel.site`, IIS site with
  binding `*:80:*.musetunnel.site`, wildcard DNS `*.musetunnel.site` → VPS).
  (The old `*.Muse.com` here was a mistake — everything live runs on
  `musetunnel.site`; fixed 2026-12-06.)
- **TunnelClient binary** at `tunnel-dotnet/publish/linux-x64/client/TunnelClient`
  (built from `~/workspace/tunnel-dotnet/src/TunnelClient` with .NET SDK 8.0).

## Setup from GitHub (preferred)

Repo: `musetunnel/terminal-server-setup` (public) —
https://github.com/musetunnel/terminal-server-setup

```bash
# 0. Prerequisites: Node 24 at ~/node24, jq. No Python needed.
#    Repo is public — no login needed.
# 1. Clone and lay out the files where the launcher expects them:
git clone https://github.com/musetunnel/terminal-server-setup.git ~/workspace/terminal-server-setup
cd ~/workspace/terminal-server-setup
cp -r terminal-server tunnel-apps ~/workspace/
cp -r hooks/* ~/hooks/ 2>/dev/null || (mkdir -p ~/hooks && cp -r hooks/* ~/hooks/)
mkdir -p ~/workspace/tunnel-dotnet/publish/linux-x64/client
cp tunnel-client/linux-x64/TunnelClient ~/workspace/tunnel-dotnet/publish/linux-x64/client/
chmod +x ~/workspace/tunnel-dotnet/publish/linux-x64/client/TunnelClient
chmod +x ~/workspace/tunnel-apps/start-apps.sh ~/hooks/scripts/tunnel-apps-watch.sh
# 2. If the binary is ever missing from the repo again: GitHub's API refuses
#    blobs >~25 MB (both Data API and Contents API return 422), so it can
#    only be pushed via git from a local clone after `gh auth login --web`.
#    Fallback is building from the .NET source, which lives ONLY on this VM
#    at ~/workspace/tunnel-dotnet (removed from the repo 2026-12-04):
#    install .NET SDK 8 once (tarball to ~/dotnet, extract with
#    tar --no-same-owner), then:
~/dotnet/dotnet publish tunnel-dotnet/src/TunnelClient/TunnelClient.csproj \
  -c Release -r linux-x64 --self-contained \
  -o ~/workspace/tunnel-dotnet/publish/linux-x64/client
chmod +x ~/workspace/tunnel-dotnet/publish/linux-x64/client/TunnelClient
#    (Shortcut: the zip `~/workspace/your_files/terminal-server-setup.zip`
#    already contains the built binary — copy it instead of building.)
# 3. Create a fresh token (the repo deliberately has NO auth-token in it):
/home/hatch/node24/bin/node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > ~/workspace/terminal-server/auth-token
chmod 600 ~/workspace/terminal-server/auth-token
# 4. Install the only npm dependency:
cd ~/workspace/terminal-server && /home/hatch/node24/bin/npm install
# 5. Edit ~/workspace/tunnel-apps/config.json (uids, ports, commands).
# 6. Start everything:
bash ~/workspace/tunnel-apps/start-apps.sh
# 7. Register the hook files under ~/hooks/ and enable tunnel-apps-watch.
```

## Setup from the zip (offline fallback)

```bash
# 1. Unpack (keeps the layout above; terminal-server + tunnel-apps + hooks
#    go under ~/workspace/, TunnelClient under tunnel-dotnet/publish/linux-x64/client/)
# 2. Create a fresh token (the zip deliberately has NO auth-token in it):
/home/hatch/node24/bin/node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > ~/workspace/terminal-server/auth-token
chmod 600 ~/workspace/terminal-server/auth-token
# 3. Install the only npm dependency:
cd ~/workspace/terminal-server && /home/hatch/node24/bin/npm install
# 4. Edit ~/workspace/tunnel-apps/config.json (uids, ports, commands).
# 5. Start everything:
bash ~/workspace/tunnel-apps/start-apps.sh
# 6. Register the hook (definitions + scripts + state under ~/hooks/),
#    then enable tunnel-apps-watch.
```

## Verify

```bash
curl http://127.0.0.1:3001/healthz            # {"ok":true}
curl https://<uid>.musetunnel.site/healthz
TOKEN=$(cat ~/workspace/terminal-server/auth-token)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"ls"}' https://<uid>.musetunnel.site/api/run
```

## After a VM reset (recurring)

VM resets repeatedly wipe `/usr/local` (Node). The stack itself no longer
needs Python since 2026-12-04 (launcher + restart script are pure bash), so
a wiped Python stdlib no longer breaks recovery.

- **Node:** survives if it lives at `~/node24` and config uses the absolute
  path. If it is gone, reinstall: download the Node 24 tarball to
  home and extract with `tar --no-same-owner` (never extract to the 512 MB
  `/tmp` tmpfs).
- Then run `bash ~/workspace/tunnel-apps/start-apps.sh` and verify the public
  URLs. The `tunnel-apps-watch` hook does this recovery itself when it wakes.

## Gotchas

- `POST /api/cancel` needs a JSON body (`{}`) — IIS returns 411 for a
  bodyless POST.
- TunnelClient has keep-alive + auto-reconnect since 2026-12-05: it sends
  an app-level `{"type":"ping"}` every 20s (the server ignores it) and
  reconnects with backoff 2s → 30s when the remote closes the WebSocket,
  re-registering the UID each time. Protocol ping (`KeepAliveInterval`
  15s) is also set, but in a sandbox test .NET sent 0 protocol pings in
  33s idle — do not rely on it; the app heartbeat is the working layer.
  The launcher/hook is still the second line of defence if the client
  process itself dies.
- `start-apps.sh` only restarts an app when its command/port/uid changed in
  `config.json` (compared against `state/applied.json`); otherwise it leaves
  a running app alone.
- Never store a credential the user pastes in chat; `auth-token` is a file
  on disk only, never print its value.
- `restart-terminal.sh` matches processes by cwd
  (`/home/hatch/workspace/terminal-server`) and `server.js` in the cmdline.
- **Never start a daemon from inside `$(...)`:** a command-substitution
  subshell waits (`do_wait`) for its background jobs before it closes the
  pipe, and a daemon never exits — the launcher hung forever on 2026-12-04.
  Start it directly in the main shell and read `$!` into a variable.
- **Never check a tunnel with `pgrep -f "TunnelClient.*--uid ..."`:** the
  calling shell's own command line can contain that literal pattern and
  match itself (false "running", dead tunnel left down — caught 2026-12-04).
  Match by process name (`pgrep -x TunnelClient`) then verify the uid in
  `/proc/<pid>/cmdline`.
- **POST bodies through the tunnel need the 1.2.0 TunnelClient**: the old
  client put every header into `req.Headers`, dropping `Content-Type`
  (a content header), so Express `express.json()`/multer ignored the body
  ("prompt is required"). Fixed 2026-12-05: content headers go to
  `req.Content.Headers`. If a POST works locally but arrives empty through
  the tunnel, check the client binary is the 1.2.0 build.
- **TunnelServer 1.2.0** (deploy with `~/workspace/your_files/tunnel-fix-1.2.0.zip`,
  `deploy-fix.ps1` on the VPS): supports both `<uid>-tunnel.siuteam.com`
  and `<uid>.musetunnel.site`, correct `Registered:` URL, request/response
  logging, `GET /__tunnel/health` (`{"ok":true,"version":"1.2.0",...}`),
  and `web.config` `httpErrors PassThrough` (a 502 body is no longer
  replaced by IIS's plain "error code: 502"). Check the live version with
  `curl https://musetunnel.site/__tunnel/health` — if it 404s, the old
  server is still running.
- **The tunnel times out a request after 30s** (504 "Tunnel timeout").
  Anything slower (avatar video ~2 min) must be async: return a jobId
  immediately and poll for the result.
- **Copying a new TunnelClient over the live path fails with "Text file
  busy"** while old clients still run it — kill the managed clients
  first, copy, then run `start-apps.sh`. Same for `pkill`: never put the
  pkill pattern and the string it matches in the same `exec` command line
  (it kills your own shell — caught 2026-12-05); use the `[X]` bracket
  trick or kill by pid.
- **Push to `musetunnel/terminal-server-setup` is 403 for `phuongnv196`**
  (2026-12-05): the repo is public to clone but Siu's account has no push
  access. A ready commit sits at `~/workspace/musetunnel-repo-pending`
  (8078a6e) — Siu must grant access or push it himself. The zip
  (`~/workspace/your_files/terminal-server-setup.zip`) already carries
  the new binary, so installs are not blocked.
