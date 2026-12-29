# dsh-1501token-usage

> Zero-dependency multi-tool local AI token, cost, prompt-cache savings, decode speed (`tok/s`) & backend model fingerprint telemetry plugin for **DeepSeek Harness**.  
> 零外部依赖的 **DeepSeek Harness** 跨工具 AI Token、费用、缓存省钱、解码速度与后端模型指纹遥测插件。

## Features / 核心特性

- **Zero External Dependencies / 零第三方依赖**  
  Built purely on Node 24 built-ins (`node:sqlite` + `node:zlib` native Zstd). No Python, no native compilation, works out of the box on **Windows, macOS, and Linux**.
- **Privacy First & Clean Box / 纯本地只读 & 空盒交付**  
  Ships with zero pre-recorded user data. When installed, it initializes a fresh local database on your machine (`$DSH_HOME/storages/dsh-1501token-usage/usage.db`), reads only numeric telemetry fields (token counts, model IDs, timing) in read-only mode, never reads chat body content, and never uploads anything over the network.
- **Direct Readers + 16-Tool Radar / 跨工具直读 + 16 工具自动探测**

  | Category | Tools | Format |
  | --- | --- | --- |
  | **Direct Readers** | DeepSeek Harness | `$DSH_HOME/sessions/**/*.jsonl.zstd` (native Zstd) |
  | **Direct Readers** | Antigravity | `~/.gemini/antigravity/brain` JSONL + `conversations/*.db` Protobuf |
  | **Direct Readers** | Codex | `~/.codex/sessions` & `archived_sessions` JSONL (inclusive cache calibration) |
  | **Direct Readers** | Claude Code | `~/.claude/projects/**/*.jsonl` (`message.id` deduplication) |
  | **Session Probe** | Grok Build | `~/.grok/agent-host-daemon/sessions/*/session.sqlite` (read-only metadata) |
  | **Radar / Reserved** | Claude Desktop, OpenCode, Cursor, WorkBuddy, ZCode, Gemini CLI, Cline / Roo Code, GitHub Copilot, Windsurf, Aider, OpenClaw | Cross-platform path auto-detection |

- **Model Fingerprints & Speed / 模型指纹与解码速度**  
  Tracks server-returned backend model fingerprints, A/B canary variants, streaming decode speed (`tok/s`), TTFT, and visual prompt-cache hit bars.
- **Cost & Pricing Catalog / 成本与计价库**  
  Ships with 286+ built-in model prices, custom per-model price editor, USD / CNY FX switcher, interactive cost estimator, prompt-cache savings calculation, and one-click CSV export.
- **Bilingual & Dual Theme / 中英双语 + 浅深双主题**  
  Auto-syncs with DeepSeek Harness language (`ZH` / `EN`) and theme (`Dark` / `Light`), with instant manual toggles in the top bar.
- **Native DSH Agent Tools / 原生 AI 只读查询工具**  
  Exposes `token_usage_overview` and `token_usage_fingerprints` so you can ask your DSH assistant about spend, cache hit rate, and model speeds directly in chat.

## Requirements / 环境要求

- **DeepSeek Harness** `>= 0.2.0`
- **Node.js** `>= 24.0.0` (bundled automatically by DeepSeek Harness Desktop)

## Installation / 安装

### From GitHub (no build step required / 免编译直接装)

```bash
dsh plugin add github:LIN-Z-1501/dsh-1501token-usage
```

### From Local Directory / 本地安装

```bash
dsh plugin --profile desktop add ./dsh-1501token-usage
```

## Usage / 使用方法

- Click **Token Usage** in the DeepSeek Harness left sidebar footer, or press **`Alt+U`** to toggle the full-page dashboard (`Esc` to close).
- Toggle **中 / EN**, **USD / CNY**, and **Light / Dark** anytime from the top bar.

## Local Preview / 独立开发预览

You can inspect the dashboard directly in a browser without launching DeepSeek Harness:

```bash
npm run check
npm run preview
# Open http://127.0.0.1:1515
```

## Data & Privacy / 数据存储与隐私说明

- Local telemetry SQLite database: `$DSH_HOME/storages/dsh-1501token-usage/usage.db` (defaults to `~/.dsh/storages/dsh-1501token-usage/usage.db`).
- All host tool log files are opened **read-only**; this plugin never modifies host tool files and makes **zero** outbound network requests.

## License

[MIT](./LICENSE)
