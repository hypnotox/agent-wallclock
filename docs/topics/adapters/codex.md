---
type: Project Topic
title: Codex adapter
description: Codex CLI's hook points and built-in timings, researched on 0.174.0; read before changing the Codex adapter.
paths: ['adapters/codex/**']
---

# Codex adapter

Researched on Codex CLI 0.174.0 from the [hooks docs](https://developers.openai.com/codex/hooks), the `openai/codex` source at tag `rust-v0.174.0`, local rollouts, and `codex exec` trials.

Coverage: background jobs and the turn report. Per-call notes are left out because the built-in `Wall time` covers shell, MCP, and patch tools and no hook input gives a call's batch position.

## Mechanism

Hooks are configured in `hooks.json` (user, project, or a plugin's `hooks/hooks.json` with `.codex-plugin/plugin.json`). Handler types are `command`, a subprocess per event, and `mcp_tool`, which calls a tool on an already running MCP server and so starts no process. Non-managed hooks need one-time approval in `/hooks`, tied to the hook's hash, so every update needs a new approval.

- **Tool timing:** no hook input carries a timestamp or duration. PreToolUse and PostToolUse pair by `tool_use_id`; the window includes approval waits, and PermissionRequest marks only their start. Failed MCP calls, legacy shell and apply_patch with a non-zero exit, and blocked or aborted calls fire no PostToolUse.
- **Placement:** the result itself cannot be appended to (`decision: "block"` replaces it). `additionalContext` becomes a separate developer message, stored in the rollout after the call and before its output. That is the closest place the harness allows; it is a deviation from "directly after the result".
- **Turn report:** UserPromptSubmit `additionalContext` is stored right after the user message. The previous turn's `task_complete` record in `transcript_path` holds `duration_ms` and `completed_at`.
- **Persistence:** both kinds of note are stored in the rollout and replayed byte for byte on resume (verified, prompt cache held).

## Built-in timings

The model already sees `Wall time:` on `exec_command` and `write_stdin` (unified exec), MCP tools, `apply_patch`, legacy shell, and code-mode `exec` cells. Do not annotate these. Tool search, collaboration, and subagent tools have no built-in timing.

In code mode the `exec` cell fires no hooks; inner tool calls fire them with synthetic `tool_use_id`s that do not appear in the history.

## Background jobs

An `exec_command` still running at the end of its yield window returns a session ID and fires no PostToolUse. When a later `write_stdin` poll sees the exit, PostToolUse fires with the original call's `tool_use_id`. The full process duration is in the rollout's `item_completed` record (`duration`). Report it then; the built-in `Wall time` covers only the poll window.

## Subagents

Tool hooks fire inside subagents with `agent_id` and `agent_type`. `transcript_path` points to the subagent's rollout.
