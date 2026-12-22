#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
dest="$HOME/codex-manager"
if ! mkdir "$dest"; then
  echo "无法创建 ${dest}，已有安装不会被覆盖。" >&2
  exit 1
fi
mkdir "$dest/accounts" "$dest/tasks"
cp server.mjs desktop.mjs mcp.mjs usage.mjs ui.js index.html 管理账号.command LICENSE LICENSE-lucide "$dest/"
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" > "$dest/key"
echo "已安装。启动服务请执行 node ~/codex-manager/server.mjs"
