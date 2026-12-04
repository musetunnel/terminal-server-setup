#!/usr/bin/env bash
# restart-terminal.sh — kill node server.js trong thu muc terminal-server
# roi chay lai launcher. (Viet lai bang bash 2026-12-04 de bo phu thuoc
# Python; ban cu restart-terminal.py da xoa.)
set -u
TS_DIR=/home/hatch/workspace/terminal-server
for d in /proc/[0-9]*; do
  pid="${d#/proc/}"
  [ "$pid" = "$$" ] && continue
  [ -r "$d/cmdline" ] || continue
  cmd="$(tr '\0' ' ' < "$d/cmdline" 2>/dev/null)" || continue
  cwd="$(readlink "$d/cwd" 2>/dev/null)" || continue
  if [ "$cwd" = "$TS_DIR" ] && [[ "$cmd" == *server.js* ]]; then
    kill -9 "$pid" 2>/dev/null || true
  fi
done
exec bash /home/hatch/workspace/tunnel-apps/start-apps.sh
