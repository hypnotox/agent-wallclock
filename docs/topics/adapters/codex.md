---
type: Project Topic
title: Codex adapter
description: Codex CLI's hook points and built-in timings, researched on 0.174.0; read before changing the Codex adapter.
paths: ['adapters/codex/**']
---

# Codex adapter

Researched on Codex CLI 0.174.0 from the [hooks docs](https://developers.openai.com/codex/hooks), the `openai/codex` source at tag `rust-v0.174.0`, local rollouts, and `codex exec` trials.

Coverage: background jobs and the turn report, as the [adapter decision](../../decisions/native-adapters-not-paseo.md) explains. The hooks are `command` hooks running one Python 3 script with only the standard library (`python3 -I`), shipped as a Codex plugin; each plugin update needs the hooks approved again in `/hooks`.

## Mechanism

Hooks are configured in `hooks.json` (user, project, or a plugin's `hooks/hooks.json` with `.codex-plugin/plugin.json`). Handler types are `command`, a subprocess per event, and `mcp_tool`, which calls a tool on an already running MCP server and so starts no process. Non-managed hooks need one-time approval in `/hooks`, tied to the hook's hash, so every update needs a new approval.

- **Placement:** the result itself cannot be appended to (`decision: "block"` replaces it). `additionalContext` becomes a separate developer message, stored in the rollout after the call and before its output. That is the closest place the harness allows; it is a deviation from "directly after the result".
- **Turn report:** UserPromptSubmit `additionalContext` is stored right after the user message. The previous turn's `task_complete` record in `transcript_path` holds `duration_ms` and `completed_at`, which is also the reference for checklist case 8.
- **Persistence:** both kinds of note are stored in the rollout and replayed byte for byte on resume (verified, prompt cache held).

## Background jobs

An `exec_command` still running at the end of its yield window returns a session ID and fires no PostToolUse. When a later `write_stdin` poll sees the exit, PostToolUse fires with the original call's `tool_use_id`. The full process duration is in the rollout's `item_completed` record (`duration`). Report it in that PostToolUse's `additionalContext`; the built-in `Wall time` covers only the poll window. A test command must outlast the yield window to go to the background.

## Built-in timings

The model already sees `Wall time:` on `exec_command` and `write_stdin` (unified exec), MCP tools, `apply_patch`, legacy shell, and code-mode `exec` cells. Tool search, collaboration, and subagent tools have no built-in timing and stay unannotated.

## Subagents

Tool hooks fire inside subagents with `agent_id` and `agent_type`. `transcript_path` points to the subagent's rollout.

## Unverified

- Whether the `item_completed` record is reliably readable when PostToolUse fires for the poll that sees the exit (written about 13 ms earlier in one trial).
- The default yield window, which sets the length of the background test command.
- How UserPromptSubmit tells a typed prompt from an automatic one, and whether it fires for prompts that arrive mid-turn.
