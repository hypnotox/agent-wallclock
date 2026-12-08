---
type: Project Topic
title: OpenCode adapter
description: OpenCode's plugin hooks for timing annotations, researched on 2.4.5; read before changing the OpenCode adapter.
paths: ['adapters/opencode/**']
---

# OpenCode adapter

Researched on OpenCode 2.4.5 from the [plugin docs](https://opencode.ai/docs/plugins) and the source at tag `v2.4.5`. Version 2.x has a new plugin API (`Plugin.define`, `ctx.<domain>.hook(...)`); material for the old hook names (`tool.execute.after(input, output)`, `chat.message`) does not apply.

Coverage: tool calls (inside the result), background jobs, and the turn report.

## Mechanism

An in-process TS or JS server plugin, installed through the `plugins` array in `opencode.json`, `opencode plugin add`, or a file in `.opencode/plugins/`. A package exposes its entry as `exports["./server"]` and treats `effect` as a peer dependency.

- **Tool calls:** `execute.before` and `execute.after` carry the call `id`. The window includes approval waits, which happen inside the tool's execution. `permission.asked` (with the call id) and `permission.replied` bus events could subtract them; whether a plugin can subscribe to them via `ctx.event.subscribe` is unverified. Stored tool parts also have `time.created`, `ran`, and `completed`.
- **Placement:** `execute.after` can edit `event.result.content`, which is stored and used to build every later request. Truncation runs after the hook and keeps the head of long outputs, so put the annotation at the start.
- **Turn report:** the `session.prompt` hook can edit the stored prompt text, which the user also sees. `ctx.session.synthetic(...)` stores a separate message instead; where it lands relative to the prompt is unverified. The `prompt` hook also fires for steering prompts during a running turn and for subagent sessions. The stored `idle` message marks each turn's end.
- **Avoid** the `context` hook: it rebuilds messages on every request and stores nothing.

## Background jobs

Background shells and every subagent return at once. Completion arrives as a stored synthetic `<background-result>` message that no hook can edit; the shell record holds `time.started` and `time.completed`. Reporting the duration needs a separate synthetic message.

## Built-in timings

None visible to the model. The shell's `wallTimeSeconds` is structured output the model does not see in direct calls.

## Unverified

- Whether a plugin can subscribe to `permission.*` events. If not, the adapter cannot tell whether a call waited on approval, and this topic must record that deviation.
- Where a `ctx.session.synthetic` message lands when added from the `session.prompt` hook, and after a `<background-result>` message.
- Which event reveals a background completion.
- How to tell a typed prompt from an automatic one, and a steering prompt from one that starts a turn.
- Whether `ctx.storage` persists per-session state across restarts.
