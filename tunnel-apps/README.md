# tunnel-apps — start app theo config.json + TunnelClient

## config.json
```json
{
  "server": "wss://musetunnel.site",
  "apps": [
    { "name": "test-page", "uid": "livetest", "port": 3000,
      "command": "node server.js", "cwd": "/home/hatch/workspace/cloudflare-tunnel-test",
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
- Client livetest hien chay tren may nay la process test, khong phai
  service: VM restart / mat ket noi thi no tat, khong tu noi lai.
  Muon chay lau dai thi chay client tren may anh / VPS, kem auto-restart.
- Khong co token: ai cung dang ky duoc bat ky UID nao, dung UID kho doan.
