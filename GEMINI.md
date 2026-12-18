# 给 Antigravity 的安装说明

本仓库提供独立的「Token 消耗」插件。仅当用户要求安装或更新时，才执行以下步骤。阅读、审查和开发代码无需安装到用户目录。

1. 确认当前执行环境就是用户希望安装的电脑。如果正在远程主机、容器或云端运行，请先核对目标。不要把执行端和用户看屏幕的电脑混为一台。
2. 将仓库下载或克隆到独立工作目录，在包含 `install.mjs` 的仓库根目录操作。用 `node --version` 检查 Node.js 版本是否至少为 20。如果缺少运行环境，告诉用户需要的版本，按其授权处理。
3. 检查 `install.mjs` 和 `token-usage/plugin.json`，执行 `node install.mjs`。仓库已附构建产物，无需运行 npm、构建源码或使用管理员权限。安装器仅复制白名单中的文件，并将本机的 Node 路径写入安装副本。遇到同名的其他插件时请停止，不要强制覆盖。
4. 从安装目录验证。在 macOS 或 Linux 运行下方第一条命令，Windows PowerShell 使用第二条。若用户指定了自定义配置目录，请对应调整安装路径。

```sh
node "$HOME/.gemini/config/plugins/token-usage/bin/server.mjs" --report 7d
```

```powershell
node "$HOME\.gemini\config\plugins\token-usage\bin\server.mjs" --report 7d
```

5. 告知用户安装结果、已有版本的备份位置、汇总与参考费用。没有日志时可能显示 0。请用户在方便时完全退出并重新启动 Antigravity，前往「插件 → 已安装」确认已启用，再从左侧「Token 消耗」或者右侧面板「＋」打开。不要自行终止正在运行的客户端。

保留用户的单价文件和原有配置。不要修改应用二进制、身份验证、账号设置或项目代码。无需复制、上传或展示对话日志、会话标题或凭证。
