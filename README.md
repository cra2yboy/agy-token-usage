# Antigravity Token 消耗

在 Antigravity 里查看桌面端、CLI 和 IDE 的本机 Token 用量。可以按天看趋势，按模型查费用，也可以展开一次对话，分开查看主会话和多级子代理各花了多少。

**[下载 ZIP](https://github.com/cra2yboy/agy-token-usage/archive/refs/heads/main.zip)** · 中文界面 · 本地统计 · 无需 API Key

## 直接交给 agy 安装

把下面这句话复制到**要安装插件的那台电脑**上的 Antigravity 对话里即可。

> 请帮我在当前电脑安装 https://github.com/cra2yboy/agy-token-usage 的「Token 消耗」插件。先下载仓库，按 GEMINI.md 检查环境并运行安装器，保留已有插件备份和单价设置。装好后用已安装的插件查看最近 7 天的汇总，告诉我从哪里打开面板。不要上传我的日志或修改 Antigravity 应用程序。

安装完成后请重启 Antigravity。如果 agy 请求文件写入或执行命令权限，可先核对目标目录和命令。

![使用虚构的校园图书馆项目数据演示每日用量、模型统计和主对话费用明细](docs/dashboard.png)

## 安装

需要 [Node.js](https://nodejs.org/) 20 或更新版本。压缩包已包含构建产物，使用时无需安装 npm 依赖。插件独立于 Antigravity 应用程序，安装脚本只操作当前用户的插件目录与旧版备份。

### macOS

1. 下载 ZIP 并解压，在解压后的文件夹中双击 **安装并验证.command**。也可以在该目录的终端里执行 `bash '安装并验证.command'`。
2. 脚本会安装插件并显示最近 7 天的本机汇总。已有同名插件时，旧版会先备份。
3. 完全退出并重新打开 Antigravity。点击左侧 **Token 消耗**，或从对话的辅助面板 **＋** 菜单打开。如果没有入口，先到 **插件 → 已安装** 确认启用状态。

### 其他系统或手动安装

在解压目录打开终端，执行下面的命令后重启 Antigravity。安装器会记录这台电脑上 Node 的路径。已在 macOS 测试，Windows 和 Linux 尚未实机验证。

```sh
node install.mjs
```

默认安装到 `~/.gemini/config/plugins/token-usage`。自定义配置目录可用 `node install.mjs --config-dir <目录>`。更换 Node 安装位置后可重新运行安装脚本。

### 只在终端查看

只要保留了本机日志，即使没启动 Antigravity 也可以在解压目录查看汇总。可选范围为 `today`、`7d`、`30d`、`all`。

```sh
node token-usage/bin/server.mjs --report all
```

## 怎么读这张表

- **用量**按电脑本地日期汇总。新输入、缓存读取、输出分别计数。一次带有非零用量的 `PLANNER_RESPONSE` 计为一次调用。
- **费用**按每百万 Token 的美元参考单价计算。将三项用量分别乘以各自单价，求和后除以一百万。内置的是模型名称匹配预设和固定示例汇率，可能与具体版本、套餐及实际收费不同。请在右上角 **单价设置** 中按需修改。
- **对话**默认沿日志里的 `sender` 关联到顶层对话。缺少父级记录时，部分子代理可能单列。切换到 **平铺子会话** 可逐条核对。列表默认显示前 100 条，汇总覆盖全部匹配记录，可用搜索缩小范围。
- **刷新**可点击右上角按钮。面板可见且没有编辑、搜索输入或展开详情时，每 30 秒自动刷新。

## 日志与隐私

插件扫描以下三个目录中的 `<会话 ID>/.system_generated/logs/transcript.jsonl`，也兼容会话目录下的 `transcript.jsonl`。

| 来源 | 日志根目录 |
| --- | --- |
| 桌面端 | `~/.gemini/antigravity/brain` |
| CLI | `~/.gemini/antigravity-cli/brain` |
| IDE | `~/.gemini/antigravity-ide/brain` |

仅统计这台电脑上留存且格式可识别的记录。程序不调用模型或 Antigravity 的内部服务，不上传日志。面板会从首条用户请求或子代理任务中截取短标题，分享截图前请检查这些内容。通过聊天调用工具时，汇总文字和计数会返回聊天，明细通过面板元数据和界面专用工具提供。仓库截图及测试使用虚构数据。

## 排错和移除

- 用量为零时，切换到 **全部**，确认本机存在上述日志。不同电脑的记录不会自动合并。
- 费用偏差较大时，核对模型 ID、缓存单价、币种和汇率。设置保存在插件数据目录的 `pricing.json`，默认位于 `~/.gemini/antigravity/plugin_data/token-usage`。
- 卸载时先退出 Antigravity，将 `~/.gemini/config/plugins/token-usage` 移出插件目录。恢复旧版时，从 `~/.gemini/config/token-usage-backups` 选取对应备份，放回插件目录并改名为 `token-usage`。无需删除任何会话日志。

## 开发

`src/` 保存 TypeScript、CSS 和图标源文件。`token-usage/` 是可安装插件，包含预构建的 MCP 服务端和内嵌面板。修改源码后请重新构建并提交相应产物。

```sh
npm ci
npm run verify
```

测试只使用临时目录和虚构日志，覆盖分组、逐步明细、缓存计价、单价保存与恢复、筛选、异常日志、工具可见性、安装与升级。依赖许可见 [第三方声明](token-usage/THIRD_PARTY_NOTICES.txt)。本项目为独立的社区插件，与 Google 无隶属关系。
