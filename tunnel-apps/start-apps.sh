#!/usr/bin/env bash
# start-apps.sh — doc config.json, start moi app + TunnelClient cua no.
# (Viet lai bang bash 2026-12-04 de bo phu thuoc Python: VM reset hay xoa
#  stdlib cua Python, con bash + jq thi khong bao gio mat.)
#
# Doc: ~/workspace/tunnel-apps/config.json
#   { "server": "wss://musetunnel.site",
#     "apps": [ { "name", "uid", "port", "command", "cwd", "enabled" } ] }
#
# - App nao chua nghe o port cua no thi chay `command` trong `cwd` (setsid,
#   log ra logs/<name>.app.log, pid luu state/<name>.app.pid).
# - TunnelClient nao chua chay voi --uid do thi chay ban Linux self-contained
#   (khong can .NET, khong can token): TunnelClient --server <server>
#   --uid <uid> --port <port>, log ra logs/<name>.tunnel.log.
# - App nao bi xoa khoi config, hoac doi command/port/uid, thi stop process cu
#   (theo state/applied.json) roi start lai theo config moi.
# - Chay lai bao nhieu lan cung an toan: cai nao dang chay roi thi de yen.
#
# Usage: start-apps.sh [--config PATH]
set -euo pipefail

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="$BASE/config.json"
LOGS="$BASE/logs"
STATE="$BASE/state"
APPLIED="$STATE/applied.json"
TUNNEL_CLIENT="/home/hatch/workspace/tunnel-dotnet/publish/linux-x64/client/TunnelClient"

while [ $# -gt 0 ]; do
  case "$1" in
    --config) CONFIG="${2:-}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if ! jq -e . "$CONFIG" >/dev/null 2>&1; then
  echo "config loi: $CONFIG doc khong duoc" >&2
  exit 2
fi
mkdir -p "$LOGS" "$STATE"

SERVER="$(jq -r '.server // "wss://musetunnel.site"' "$CONFIG")"

port_open() { # port_open <port> — 0 neu co gi do nghe o 127.0.0.1:<port>
  timeout 2 bash -c "exec 3<>/dev/tcp/127.0.0.1/$1" 2>/dev/null
}

read_pid() { # read_pid <pidfile> — in pid neu process con song, khong thi rong
  local pid=""
  [ -f "$1" ] && pid="$(cat "$1" 2>/dev/null | tr -d '[:space:]')"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then echo "$pid"; fi
}

stop_pid() { # stop_pid <pidfile> <ten> — SIGTERM, doi 5s, roi SIGKILL
  local pid
  pid="$(read_pid "$1")"
  if [ -n "$pid" ]; then
    echo "  stop $2 (pid $pid)"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 10); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.5
    done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$1"
}

tunnel_running() { # tunnel_running <uid> — 0 neu co TunnelClient --uid <uid>
  # Khong dung pgrep -f voi pattern "TunnelClient.*--uid ...": cmdline cua
  # chinh shell goi launcher (vd. lenh exec cua agent) co the chua nguyen
  # van chuoi pattern do va bi match nham. Tim theo ten process (comm)
  # roi moi doc /proc/<pid>/cmdline kiem uid.
  local uid="$1" pid cmdline
  for pid in $(pgrep -x TunnelClient 2>/dev/null); do
    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)"
    case "$cmdline" in
      *"--uid $uid"*) return 0 ;;
    esac
  done
  return 1
}

kill_tunnel_by_uid() { # kill_tunnel_by_uid <uid> — kill TunnelClient theo uid
  local uid="$1" pid cmdline
  for pid in $(pgrep -x TunnelClient 2>/dev/null); do
    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)"
    case "$cmdline" in
      *"--uid $uid"*) kill "$pid" 2>/dev/null || true ;;
    esac
  done
}

tunnel_stale() { # tunnel_stale <uid> — 0 neu client con chay nhung dang ky
  # tren TunnelServer da chet: public URL tra 404 "Tunnel not found or offline".
  # TUNNEL_PROBE_URL chi de test (tro toi server gia lap tra body 404 do).
  local uid="$1" url="${TUNNEL_PROBE_URL:-https://$uid.musetunnel.site/}" body
  body="$(curl -s -m 10 "$url" 2>/dev/null || true)"
  case "$body" in
    *"Tunnel not found or offline"*) return 0 ;;
  esac
  return 1
}

LAST_PID=""

start_detached() { # start_detached <command> <cwd> <logfile> — pid vao $LAST_PID
  # Chu y: KHONG goi ham nay trong $(...) — subshell cua command substitution
  # doi (do_wait) background job cua no thoat moi chiu dong pipe, ma daemon
  # thi khong bao gio thoat => treo vinh vien. Start thang o shell chinh.
  local cmd="$1" cwd="$2" log="$3"
  ( cd "$cwd" && exec env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY \
      -u ALL_PROXY -u all_proxy setsid nohup bash -c "$cmd" \
      >>"$log" 2>&1 < /dev/null ) &
  LAST_PID=$!
}

enabled_apps() { jq -c '.apps[] | select(.enabled != false)' "$CONFIG"; }

# Stop app bi xoa khoi config hoac doi command/port/uid
if [ -f "$APPLIED" ] && jq -e . "$APPLIED" >/dev/null 2>&1; then
  for name in $(jq -r 'keys[]' "$APPLIED"); do
    old_cmd="$(jq -r --arg n "$name" '.[$n].command // empty' "$APPLIED")"
    old_port="$(jq -r --arg n "$name" '.[$n].port // empty' "$APPLIED")"
    old_uid="$(jq -r --arg n "$name" '.[$n].uid // empty' "$APPLIED")"
    new_json="$(jq -c --arg n "$name" '.apps[] | select(.name == $n and (.enabled != false))' "$CONFIG")"
    if [ -z "$new_json" ]; then
      echo "[$name] bi xoa khoi config, stop process cu"
      stop_pid "$STATE/$name.app.pid" "$name app"
      stop_pid "$STATE/$name.tunnel.pid" "$name tunnel"
      kill_tunnel_by_uid "$old_uid"
    else
      new_cmd="$(echo "$new_json" | jq -r '.command')"
      new_port="$(echo "$new_json" | jq -r '.port')"
      new_uid="$(echo "$new_json" | jq -r '.uid')"
      if [ "$new_cmd" != "$old_cmd" ] || [ "$new_port" != "$old_port" ] || [ "$new_uid" != "$old_uid" ]; then
        echo "[$name] doi config, stop process cu"
        stop_pid "$STATE/$name.app.pid" "$name app"
        stop_pid "$STATE/$name.tunnel.pid" "$name tunnel"
        kill_tunnel_by_uid "$old_uid"
      fi
    fi
  done
fi

while IFS= read -r app; do
  name="$(echo "$app" | jq -r '.name')"
  uid="$(echo "$app" | jq -r '.uid')"
  port="$(echo "$app" | jq -r '.port')"
  cmd="$(echo "$app" | jq -r '.command')"
  cwd="$(echo "$app" | jq -r --arg base "$BASE" '.cwd // $base')"
  echo "[$name] uid=$uid port=$port -> https://$uid.musetunnel.site"
  if port_open "$port"; then
    echo "  app da chay o port $port, de yen"
  else
    start_detached "$cmd" "$cwd" "$LOGS/$name.app.log"
    pid="$LAST_PID"
    echo "$pid" > "$STATE/$name.app.pid"
    echo "  start app (pid $pid), log: logs/$name.app.log"
    for _ in $(seq 1 30); do
      port_open "$port" && break
      sleep 0.5
    done
    if port_open "$port"; then echo "  port $port da mo"; else echo "  port $port CHUA mo, xem log"; fi
  fi
  need_tunnel=0
  if tunnel_running "$uid"; then
    if tunnel_stale "$uid"; then
      echo "  tunnel $uid chay nhung stale (dang ky da chet), khoi dong lai"
      kill_tunnel_by_uid "$uid"
      sleep 1
      need_tunnel=1
    else
      echo "  tunnel $uid da chay, de yen"
    fi
  else
    need_tunnel=1
  fi
  if [ "$need_tunnel" = 1 ]; then
    start_detached "$TUNNEL_CLIENT --server $SERVER --uid $uid --port $port" "$BASE" "$LOGS/$name.tunnel.log"
    pid="$LAST_PID"
    echo "$pid" > "$STATE/$name.tunnel.pid"
    echo "  start tunnel (pid $pid), log: logs/$name.tunnel.log"
  fi
done < <(enabled_apps)

jq '.apps | map(select(.enabled != false)) | map({(.name): {command: .command, port: .port, uid: .uid}}) | add // {}' "$CONFIG" > "$APPLIED"
echo "OK"
