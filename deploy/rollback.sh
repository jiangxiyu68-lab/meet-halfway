#!/usr/bin/env bash
# 回滚到上一个 release：切 current 软链并重启。
# 用法：HEALTH_HOST=your.domain APP_DIR=/srv/meet-halfway ./rollback.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/srv/meet-halfway}"
: "${HEALTH_HOST:?请设置 HEALTH_HOST}"

current="$(readlink -f "$APP_DIR/current" || true)"
previous="$(ls -1dt "$APP_DIR"/releases/* 2>/dev/null | grep -v "^${current}$" | head -n 1 || true)"

if [ -z "$previous" ]; then
  echo "没有可回滚的上一版本" >&2
  exit 1
fi

ln -sfn "$previous" "$APP_DIR/current"
sudo systemctl restart meet-halfway

for _ in $(seq 1 20); do
  if curl -fsS -H "Host: $HEALTH_HOST" http://127.0.0.1:4173/api/health >/dev/null; then
    echo "已回滚到 $previous"
    exit 0
  fi
  sleep 1
done

echo "回滚后健康检查仍未通过，请查看 journalctl -u meet-halfway" >&2
exit 1
