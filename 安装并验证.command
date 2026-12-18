#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0] < 20 ? 1 : 0)'; then
  echo "需要 Node.js 20 或更新版本。请从 https://nodejs.org/ 安装后重试。"
  exit 1
fi
node install.mjs
echo
echo "正在从已安装的插件读取最近 7 天的本机汇总…"
node "$HOME/.gemini/config/plugins/token-usage/bin/server.mjs" --report 7d
echo
echo "插件启动成功。如果用量为 0，请检查本机是否有近 7 天的 Antigravity 日志。"
echo "重启 Antigravity，点击侧栏的「Token 消耗」。"
