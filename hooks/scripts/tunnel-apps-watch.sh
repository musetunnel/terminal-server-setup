#!/usr/bin/env bash
# Watcher cho tunnel-apps: poll moi 60 giay, wake Min khi:
#  (1) config.json doi (hash khac), hoac
#  (2) mot tunnel trong config tra ve "Tunnel not found or offline"
#      (HTTP 404 + body do, hoac curl loi / 502/503) — tuc la app hoac
#      TunnelClient cua no da tat, can chay lai cac server trong config.
# Chi wake 1 lan cho moi lan tunnel sup (chuyen up -> down); cac lan poll
# sau khi da down thi im lang, tranh spam. Khi tunnel len lai thi ghi
# nhan up, khong wake. First run: hash lam baseline, status mac dinh la
# up (neu dang down thi wake ngay lan dau). Fetch/parse loi: silent,
# giu nguyen state cu.
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

CONFIG_PATH="${CONFIG_PATH:-/home/hatch/workspace/tunnel-apps/config.json}"

if [[ ! -f "$CONFIG_PATH" ]]; then
  log "tunnel-apps config missing" '{"path":"config.json"}'
  silent "config.json missing, keeping last state"
fi

hash="$(sha256sum "$CONFIG_PATH" | awk '{print $1}')"

# Danh sach "name:uid", 1 dong/app, chi app enabled.
# Dung jq thay vi python3: python tren VM nay la ban minimal, thieu module json.
apps_list="$(jq -r '.apps[]? | select(.enabled != false) | "\(.name):\(.uid)"' "$CONFIG_PATH" 2>/dev/null)" || {
  log "tunnel-apps config parse failed" '{}'
  silent "unparsable config.json, keeping last state"
}
if ! jq -e '.apps | type == "array"' "$CONFIG_PATH" >/dev/null 2>&1; then
  log "tunnel-apps config parse failed" '{}'
  silent "unparsable config.json, keeping last state"
fi

if [[ -z "$apps_list" ]]; then
  log "tunnel-apps no enabled apps" '{}'
  silent "no enabled apps in config.json"
fi

apps_human="$(printf '%s' "$apps_list" | paste -sd ', ' -)"
state="$(hook_state_get)"
last_hash="$(printf '%s' "$state" | jq -r '.hash // empty')"

# Kiem tra tung tunnel: GET / — up neu khong phai offline.
# Up: 200 (test-page), 401 (terminal-server doi token, nghia la tunnel thong),
#     bat ky code nao khac tru 404-offline / 502 / 503 / curl loi.
# Down: code 000 (curl loi), 502, 503, hoac 404 + body "Tunnel not found or offline".
new_status_json="{}"
newly_down=""
while IFS=: read -r name uid; do
  [[ -z "$uid" ]] && continue
  tmp="$(mktemp)"
  code="$(curl -s -m 10 -o "$tmp" -w '%{http_code}' "https://${uid}.musetunnel.site/" 2>/dev/null || echo "000")"
  body="$(head -c 200 "$tmp" 2>/dev/null || true)"
  rm -f "$tmp"
  status="up"
  if [[ "$code" == "000" || "$code" == "502" || "$code" == "503" ]]; then
    status="down"
  elif [[ "$code" == "404" ]] && printf '%s' "$body" | grep -q "Tunnel not found or offline"; then
    status="down"
  fi
  new_status_json="$(printf '%s' "$new_status_json" | jq -c --arg u "$uid" --arg s "$status" '. + {($u): $s}')"
  last_status="$(printf '%s' "$state" | jq -r --arg u "$uid" '.status[$u] // "up"')"
  if [[ "$status" == "down" && "$last_status" != "down" ]]; then
    newly_down="${newly_down:+$newly_down, }${name}:${uid}"
  fi
done <<< "$apps_list"

new_state="$(jq -cn --arg h "$hash" --argjson st "$new_status_json" '{hash: $h, status: $st}')"

if [[ -z "$last_hash" ]]; then
  # First run: hash lam baseline, nhung van wake neu tunnel dang down
  # (status mac dinh la up nen down se nam trong newly_down).
  if [[ -n "$newly_down" ]]; then
    hook_state_set "$new_state"
    payload="$(jq -cn --arg o "$newly_down" --arg a "$apps_human" '{reason: "tunnel_offline", offline: $o, apps: $a}')"
    wake "tunnel offline: ${newly_down}" "$payload"
  fi
  hook_state_set "$new_state"
  silent "first run, baseline set (apps: ${apps_human})"
fi

if [[ "$hash" != "$last_hash" ]]; then
  hook_state_set "$new_state"
  payload="$(jq -cn --arg h "$hash" --arg a "$apps_human" --arg o "${newly_down:-}" '{hash: $h, apps: $a, offline: $o}')"
  wake "tunnel-apps config changed" "$payload"
fi

if [[ -n "$newly_down" ]]; then
  hook_state_set "$new_state"
  payload="$(jq -cn --arg o "$newly_down" --arg a "$apps_human" '{reason: "tunnel_offline", offline: $o, apps: $a}')"
  wake "tunnel offline: ${newly_down}" "$payload"
fi

hook_state_set "$new_state"
silent "tunnels up (apps: ${apps_human})"
