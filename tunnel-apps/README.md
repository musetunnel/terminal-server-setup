# tunnel-apps — start app theo config.json + TunnelClient

## config.json
```json
{
  "server": "wss://musetunnel.site",
  "apps": [
    { "name": "terminal-server", "uid": "<uid>", "port": 3001,
      "command": "PORT=3001 /home/hatch/node24/bin/node server.js", "cwd": "/home/hatch/workspace/terminal-server",
      "enabled": true },
    { "name": "media-generation-api", "uid": "<mediagen-uid>", "port": 4002,
      "command": "PORT=4002 /home/hatch/node24/bin/node server.js", "cwd": "/home/hatch/workspace/media-generation-api",
      "enabled": true }
  ]
}
```
- `name`: ten goi, dung cho ten log/pid. `uid`: UID tunnel, mo o
  `https://<uid>.musetunnel.site`. `port`: app nghe o port nay.
- `command`: lenh chay app (chay bang `bash -c` trong `cwd`).
- `enabled: false`: tam tat app do (launcher se stop process cua no).

## Chay tay
```bash
bash ~/workspace/tunnel-apps/start-apps.sh
```
Chay lai bao nhieu lan cung an toan: cai nao dang chay roi thi de yen.
App bi xoa khoi config / doi command, port, uid thi process cu bi stop
roi start lai theo config moi.

## Hook
Hook `tunnel-apps-watch` (~/hooks/) poll `config.json` moi 60 giay.
File doi thi wake Min, Min chay lai `start-apps.sh` de dong bo va kiem
tra tung URL `https://<uid>.musetunnel.site`.

## Trang thai
- Log: `logs/<name>.app.log`, `logs/<name>.tunnel.log`
- Pid: `state/<name>.app.pid`, `state/<name>.tunnel.pid`
- Cau hinh da ap dung lan cuoi: `state/applied.json`

## Luu y
- TunnelClient v1.2.0 co keep-alive (`{"type":"ping"}` moi 20s) va tu reconnect
  (backoff 2s -> 30s). Launcher + hook `tunnel-apps-watch` la lop bao ve thu 2
  khi process bi tat hoac stale.
- Khong co token: ai cung dang ky duoc bat ky UID nao, dung UID kho doan.
