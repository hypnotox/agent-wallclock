---
type: Project Topic
title: omp adapter
description: omp (oh-my-pi) extension events for timing annotations, researched on 19.4.9; read before changing the omp adapter.
paths: ['adapters/omp/**']
---

# omp adapter

Researched on omp 19.4.9 ([oh-my-pi](https://github.com/can1357/oh-my-pi), commit `ac4d15ae`) from its docs and source, and local session files.

Coverage: tool calls (inside the result), background jobs, and the turn report.

## Mechanism

An in-process TS extension (default export receiving `pi: ExtensionAPI`), installed in `~/.omp/agent/extensions/`, `.omp/extensions/`, `config.yml` `extensions:`, or as a package with an `omp.extensions` manifest via `omp plugin install`.

- **Tool calls:** `tool_execution_start` and `tool_execution_end` carry `toolCallId` but no timestamps, so the adapter times them. The start event arrives through an async queue and may come late; handle a missing start. The window includes approval waits, which `tool_approval_requested` and `tool_approval_resolved` let the adapter subtract. Parallel calls all start at once, and a call that depends on an earlier one waits inside its own window, so its duration includes that wait. This is a known deviation from "the time the tool itself ran".
- **Placement:** a `tool_result` handler returns `{content, details, isError}`; the changed result is stored in the session file. Do not use `additionalContext`, a separate developer message after the batch, because the result itself can carry the annotation; do not use the `context` hook, which is recomputed per request.
- **Turn report:** `before_agent_start` returns `{ message }`, a custom message placed after the user's prompt and sent as user content. Skip `reason: "revive"`. A turn runs from the first `agent_start` to an `agent_end` without `willContinue`.
- **State:** subagents rebind the same module, so state must be per session.

## Built-in timings

Bash appends `[took X.XXs]` from 1 s up, excluding approval; do not annotate bash. Subagent results carry `duration="…"`.

## Background jobs

Async bash returns at once. Completion arrives as a custom `async-result` message with `details.jobs[].durationMs`, which the template text does not show. No hook rewrites it before storage, so reporting the duration needs a separate message, possibly via `pi.sendMessage`.

## Unverified

- Which event reveals an `async-result` completion, and whether `pi.sendMessage` can place the note after it without starting a turn.
- Whether the `before_agent_start` message is stored like other custom messages.
- How to tell a typed prompt from an automatic one and from a prompt that arrives mid-turn.
- The ordering of `tool_execution_start` and `tool_result` at runtime.
- Where to persist per-session state; `pi.appendEntry` custom entries are stored but never sent to the model.
