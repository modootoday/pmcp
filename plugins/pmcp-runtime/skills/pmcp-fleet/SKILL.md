---
name: pmcp-fleet
description: Configure and verify cross-agent pmcp-pty runtime telemetry hooks across Claude Code, Codex CLI, Gemini CLI, Antigravity, Grok CLI, and OpenCode.
---

# PMCP Runtime Telemetry

This plugin connects hosted agent CLIs (Claude Code, Codex CLI, Gemini CLI, Antigravity, Grok CLI, and OpenCode) to `pmcp-pty` and `pmcp-tui` through deterministic lifecycle and tool hooks instead of terminal text scraping.

## Commands

- Install telemetry hooks into detected global harness directories:
  ```bash
  pmcp host install-plugins --dry-run
  pmcp host install-plugins
  ```
- Verify installed runtime telemetry plugins alongside host configuration:
  ```bash
  pmcp doctor
  ```

## How It Works

Each harness emits normalized lifecycle events (`session_start`, `turn_start`, `tool_start`, `tool_end`, `waiting`, `permission`, `turn_end`, `subagent_start`, `subagent_stop`, `session_end`) via `pmcp-pty emit --harness <id>` over the hosted `PMCP_PTY_SOCKET`. Outside a `pmcp-pty` session, `pmcp-pty emit` exits immediately as a zero-overhead no-op returning `{}`.
