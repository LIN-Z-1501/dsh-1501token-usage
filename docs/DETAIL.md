# 1501 Token Usage (`dsh-1501token-usage`)

零外部依赖的 DeepSeek Harness 跨工具 AI Token 与成本遥测插件（支持中英文双语 & 深色/浅色双主题）。

## 核心功能

- **本机只读解析**：使用 Node 24 内置 `node:sqlite` 与 `node:zlib`（原生 Zstd）直接解析各工具本机日志中的 Token 计数、模型名与耗时字段。
- **跨工具覆盖**：
  - **核心直读**：DeepSeek Harness（`.dsh/sessions/*.jsonl.zstd`）、Antigravity（脑区日志 + `conversations/*.db` 模型指纹与速度）、Codex（含缓存口径自动校准）、Claude Code（按 `message.id` 流式去重）、Grok Build（只读会话探测）。
  - **16 工具自动探测雷达**：跨 Windows / macOS / Linux 自动识别 Claude Desktop、OpenCode、Cursor、WorkBuddy、ZCode、Gemini CLI、Cline / Roo Code、GitHub Copilot、Windsurf、Aider、OpenClaw。
- **模型指纹、速度与缓存命中**：追踪服务端真实返回的后端模型指纹与 A/B 灰度变体，统计实时解码速率（`tok/s`）、首字耗时（TTFT）与缓存命中率可视化进度条。
- **成本与计价库**：内置 286+ 主流模型单价表、支持自定义单价编辑、USD / CNY 汇率切换、快速成本测算器、Prompt Cache 累计省钱计算、一键导出 CSV。
- **快捷键与主题联动**：点击左侧栏 `Token Usage` 图标或按 `Alt+U` 随时呼出；自动跟随 DSH 深浅主题与中英文语言，也支持在面板内一键手动切换。
- **AI 只读查询工具**：同时向 DSH 对话助手提供 `token_usage_overview` 与 `token_usage_fingerprints` 两个只读工具，可在对话里直接提问“今天各工具一共花了多少钱 / 哪个模型掉速了”。

## 数据存放与隐私

- 本插件的汇总数据库独立存放在 `$DSH_HOME/storages/dsh-1501token-usage/usage.db`（默认 `~/.dsh/storages/dsh-1501token-usage/usage.db`）。
- 日志在本地只读解析，含聊天正文的记录可能进入内存。统计库保存用量、模型和会话标识、耗时、费用及文件元数据，不保存聊天正文。插件不主动上传日志。Grok 探测仅统计会话文件数量和最近修改时间。

## 统计与升级

- 缺少可靠模型或单价的请求仍统计 Token。概览单独列出未计入费用的请求数。缓存命中率以缓存读取量除以新输入、缓存读取和缓存创建量之和。
- 导出 CSV 会保留明细页的筛选与排序，包含所有匹配的分页记录。未定价的费用和节省金额留空。
- 升级后首次同步会重新扫描可用日志，校正 Codex 重复快照和 Claude 未完成的流式统计。原日志已删除的历史记录会保留，无法自动核实。
