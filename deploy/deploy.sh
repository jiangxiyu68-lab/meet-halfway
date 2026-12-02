#!/usr/bin/env bash
# 在服务器上从 git 发布新版本；健康检查失败会自动回滚。
# 用法：HEALTH_HOST=your.domain APP_DIR=/srv/meet-halfway ./deploy.sh main
set -euo pipefail

APP_DIR="${APP_DIR:-/srv/meet-halfway}"
SRC_DIR="$APP_DIR/src"
BRANCH="${1:-main}"
KEEP="${KEEP:-5}"
STAMP="$(date +%Y%m%d-%H%M%S)"
RELEASE="$APP_DIR/releases/$STAMP"
: "${HEALTH_HOST:?请设置 HEALTH_HOST，例如 HEALTH_HOST=meethalfway.cn}"

git -C "$SRC_DIR" fetch --quiet origin
git -C "$SRC_DIR" checkout --quiet "$BRANCH"
git -C "$SRC_DIR" pull --ff-only --quiet

mkdir -p "$RELEASE"
git -C "$SRC_DIR" archive HEAD | tar -x -C "$RELEASE"
ln -sfn "$RELEASE" "$APP_DIR/current"

healthy() {
  curl -fsS -H "Host: $HEALTH_HOST" http://127.0.0.1:4173/api/health >/dev/null
}

if ! sudo systemctl restart meet-halfway; then
  echo "重启失败，回滚"
  APP_DIR="$APP_DIR" HEALTH_HOST="$HEALTH_HOST" "$SRC_DIR/deploy/rollback.sh" || true
  exit 1
fi

for _ in $(seq 1 20); do
  if healthy; then
    echo "已发布 $STAMP"
    break
  fi
  sleep 1
done

if ! healthy; then
  echo "健康检查失败，回滚"
  APP_DIR="$APP_DIR" HEALTH_HOST="$HEALTH_HOST" "$SRC_DIR/deploy/rollback.sh" || true
  exit 1
fi

# 只保留最近 KEEP 个 release
ls -1dt "$APP_DIR"/releases/* | tail -n +$((KEEP + 1)) | xargs -r rm -rf
