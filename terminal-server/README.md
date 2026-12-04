# terminal-server

A small, token-authenticated terminal server intended to run behind the Muse TunnelClient.

Live: https://termp9mzzvwxmusetunnel.site — port 3001, UID `termp9mzzvwx`
(config in `~/workspace/tunnel-apps/config.json`, started via `restart-terminal.sh`).

## Command mode (current, since 2026-12-03 10:40 UTC)

No Socket.IO, no polling, no interactive shell. `GET /` serves an xterm.js
page (`index.html` + `app.js`, served as `/assets/app.js`); the page is only a
local line editor. Typing shows immediately on screen (local echo, no network
traffic while typing). Pressing Enter sends the whole line as one
`POST /api/run`; output comes back in ~1.3 s over the public tunnel.

- Command history with ↑ / ↓, `cd` tracked client-side (any directory accessible to the VM user), Ctrl-C cancels a running command (or clears the line),
  Ctrl-L clears the screen.
- `POST /api/cancel` (JSON body `{}` required) stops the running command.
- NOT possible in this mode: vim / nano / less / top / ssh, Tab completion,
  Ctrl-R. Those need an interactive pty, which was removed with Socket.IO
  because polling through the tunnel made typing lag ~2 s per keystroke.
- `app.js` is served fresh on each page load (`cache-control: no-store`), so UI
  changes apply after F5 without restarting the server.
- `terminal-ui.js` now only serves static files and auth (Bearer header once,
  then a 1-hour `terminal_session` cookie). `pty-bridge.py` from the old
  interactive mode was deleted 2026-12-03 (trash, recoverable to 2027-01-02).

## API

- `GET /healthz` — liveness only, no auth.
- `POST /api/run` with `Authorization: Bearer <token>` (or the
  `terminal_session` cookie in the browser) and JSON
  `{ "command": "pwd", "cwd": "optional/subfolder", "timeoutMs": 30000 }`.
  Returns `{ stdout, stderr, exitCode, signal, timedOut, durationMs }`.

Commands run with Bash from the workspace root. `cwd` must resolve within
that root. One command at a time (a second one gets 409), default timeout
30 s, max 120 s, bounded request (16 KB) and output (64 KB, tail-kept) sizes.

## Security

The tunnel URL is reachable from the Internet. The bearer token is read from
`auth-token` (or `TERMINAL_SERVER_TOKEN`) and compared by SHA256 hash; it is
never passed to child processes. The server binds only to loopback and
exposes no browser CORS access. It rate-limits requests (30/min per IP) and
auth failures (8/min per IP) — note the limit is weak behind the tunnel
because every request arrives from localhost.

Anyone with the token can execute shell commands as `root` on this VM, so
the token is the only barrier — keep `auth-token` private (chmod 600, directory
chmod 700) and rotate it if exposed. The old `.token` file was removed on
2026-12-03: it was superseded by `auth-token` and no code read it.
