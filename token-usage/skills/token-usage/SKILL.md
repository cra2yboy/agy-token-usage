---
name: token-usage
description: 打开本地 Token 消耗与参考费用估算仪表盘，或在对话中快速查看桌面端、CLI 与 IDE 的历史 Token 用量。
---

# Token 消耗统计

当用户想查看 Token 消耗、缓存命中率、历史会话用量或参考 API 费用时，调用 `open_token_usage` 工具即可在侧边栏打开交互式仪表盘并返回汇总结果。

- 可选参数：
  - `range`: `"today"` | `"7d"`（默认）| `"30d"` | `"all"`
  - `source`: `"all"`（默认）| `"antigravity"` | `"antigravity-cli"` | `"antigravity-ide"`
  - `search`: 按会话摘要、ID 或模型名筛选
- 用户也可以不经对话，直接从左侧导航栏的 **Token 消耗** 或右侧辅助面板的 **`+` 菜单**一键打开面板。
