# Changelog

All notable changes to `dsh-1501token-usage` will be documented in this file.

## [1.0.0] - 2026-12-29

### Added
- Zero-dependency Node 24 ESM telemetry collector (`node:sqlite` + native `node:zlib` Zstd) with direct read-only readers for DeepSeek Harness, Antigravity (including Protobuf backend fingerprints and decode speeds), Codex (with inclusive cache calibration), Claude Code (`message.id` deduplication), and Grok Build session detection.
- Cross-platform (Windows, macOS, Linux) 16-tool discovery radar.
- Full telemetry dashboard mounted in DeepSeek Harness sidebar (`sidebar.footer.action` + `shell.overlay`, hotkey `Alt+U`, `Esc` to close) with live today-spend badge.
- Full bilingual **Chinese / English** switching (`中 / EN`) and crafted **Dark / Light** dual themes with automatic DeepSeek Harness host synchronization.
- Built-in 286+ model pricing catalog, custom price editor, USD/CNY FX converter, interactive cost estimator, prompt-cache savings tracker, and CSV export.
- Read-only DSH Agent tools: `token_usage_overview` and `token_usage_fingerprints`.
- Standalone local preview server (`scripts/dev-server.mjs`).
