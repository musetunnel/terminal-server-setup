# terminal-server-setup

SiuTeam terminal + tunnel stack: a command-mode web terminal and a test page,
exposed as `https://<uid>musetunnel.site` through the TunnelServer already
running on the VPS (IIS, `musetunnel.site`, no token). Linux-only.

## Contents

- `terminal-server/` — Node app: `POST /api/run`, `POST /api/cancel`,
  `GET /healthz`. Browser types a command, Enter sends one POST, output
  comes back. No Socket.IO, no polling. (`auth-token` is NOT in this repo —
  see step 2.)
- `tunnel-apps/` — launcher: `config.json` + `start-apps.sh`.
- `hooks/` — `tunnel-apps-watch` hook (definition, script, poll schedule).
  Polls every 60s, wakes Muse once per down episode.
- `tunnel-client/linux-x64/TunnelClient` — 64 MB self-contained .NET binary
  that registers a UID and forwards public requests to the local app port.

## Install (fresh Linux VM)

```bash
# 0. Prerequisites: Node 24 (put it at ~/node24 so it survives VM resets).
#    No Python needed — the launcher is pure bash.
# 1. Clone (repo is public — no login needed):
git clone https://github.com/phuongnv196/terminal-server-setup.git ~/workspace/terminal-server-setup
cd ~/workspace/terminal-server-setup
# 2. Lay out the files where the launcher expects them:
cp -r terminal-server tunnel-apps ~/workspace/
cp -r hooks/* ~/hooks/ 2>/dev/null || (mkdir -p ~/hooks && cp -r hooks/* ~/hooks/)
mkdir -p ~/workspace/tunnel-dotnet/publish/linux-x64/client
cp tunnel-client/linux-x64/TunnelClient ~/workspace/tunnel-dotnet/publish/linux-x64/client/
chmod +x ~/workspace/tunnel-dotnet/publish/linux-x64/client/TunnelClient
chmod +x ~/workspace/tunnel-apps/start-apps.sh ~/hooks/scripts/tunnel-apps-watch.sh
# 3. Create a fresh token (never reuse one from another machine):
/home/hatch/node24/bin/node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > ~/workspace/terminal-server/auth-token
chmod 600 ~/workspace/terminal-server/auth-token
# 4. Install the only npm dependency:
cd ~/workspace/terminal-server && /home/hatch/node24/bin/npm install
# 5. Edit ~/workspace/tunnel-apps/config.json (uids, ports, commands).
# 6. Start everything:
bash ~/workspace/tunnel-apps/start-apps.sh
# 7. Register the hook files under ~/hooks/ and enable tunnel-apps-watch.
```

## Verify

```bash
curl http://127.0.0.1:3001/healthz            # {"ok":true}
curl https://termp9mzzvwxmusetunnel.site/healthz
curl https://livetestmusetunnel.site/   # 200
TOKEN=$(cat ~/workspace/terminal-server/auth-token)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"ls"}' https://termp9mzzvwxmusetunnel.site/api/run
```

## Notes

- Node must live at `~/node24` (home survives VM resets); config uses the
  absolute path `/home/hatch/node24/bin/node`. `/usr/local` is wiped by resets.
- The launcher is pure bash since 2026-12-04 — a wiped Python stdlib after
  a VM reset no longer breaks recovery.
- `POST /api/cancel` needs a JSON body (`{}`) — IIS returns 411 otherwise.
- WebSocket does NOT work through the tunnel; plain HTTP only.
- TunnelClient has no auto-reconnect; the launcher/hook restarts it.
- Full playbook: skill `terminal-server-setup`.
