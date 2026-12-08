---
type: Project Topic
title: Claude Code adapter
description: Claude Code's hook points for timing annotations, researched and trialed on 2.1.339; read before changing the Claude Code adapter.
paths: ['adapters/claude-code/**']
---

# Claude Code adapter

Researched on Claude Code 2.1.339 from the [hooks docs](https://code.claude.com/docs/en/hooks), the [mod events docs](https://code.claude.com/docs/en/plugins/mods/events.md), the mod API types that the built-in plugin-authoring skill writes, and headless `claude -p --plugin-dir` trials with a probe mod.

Coverage: tool calls (as a separate note), background jobs, and the turn report.

## Mechanism

A plugin ships an in-process mod (`hooks/hooks.json` with `{"modules": ["./register.ts"]}`), so no process starts per call. Streaming events such as `turn.step` take an async generator hook (`yield* next(e)`). `claude plugin validate <dir>` checks the module.

- **Tool timing, two routes:**
  - `classic.PostToolUse` observes each finished call. Its input has the harness's `duration_ms`, which excludes permission prompts and PreToolUse hooks, and it returns `{ ...r, additionalContext: [text] }`. Verified.
  - `tool.run` wraps the tool's execution. Timing around `next(e)` gives the same exclusion, and `{ ...result, context: [text] }` adds the note. The spread keeps what a tool sends beside its result (a Skill's text, verified). But any `tool.run` hook that may match a tool turns off, for that tool, a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result.
- **Placement:** both routes store the note as a `hook_additional_context` attachment row and send it as a system message after the tool results, prefixed `tool.call hook additional context:` or `PostToolUse:<tool> hook additional context:`. Notes for parallel calls arrive in completion order, so they need labels.
- **Batch position:** a `turn.step` hook gets the model response's `toolUses` in call order, each with `tool_use_id` and `tool`. In trials the step resolved before calls of 1 s or more finished.
- **Turn report:** `prompt.submit` adds `context` entries, stored and sent after the prompt. `e.origin.kind` is `composer` for a prompt typed in the terminal, `bridge` for Remote Control, `sdk` for `claude -p` and SDK hosts, and `task-notification` for background completions; `e.turnId` is set when a prompt arrives during a running turn. `turn.start` and `turn.complete` (with `durationMs`) bound each turn, including automatic ones.
- **Persistence:** on `--resume`, the transcript's earlier rows stayed byte-identical, the request reused the stored note messages by hash, and no tool hook ran again (verified for mod context). `$.store` keeps JSON values across sessions, for the turn state.

## Background jobs

No hook fires when a background task finishes. The completion arrives as a `prompt.submit` with `origin.kind` `task-notification`, whose text has `<task-id>` (the job ID) and `<tool-use-id>` of the launching call, and no duration for background shells (verified). Record the time the launching call returned and report the difference there. Subagent notifications already include `duration_ms`; skip those.

## Subagents

Tool hooks fire inside subagents (`agentId` on `tool.run`, `agent_id` on classic events), and their context lands only in the subagent's transcript.

## Caveats

Under managed settings or a Team/Enterprise login, the `sec-default` guard skips some hooks of user-installed mods: `classic.*`, `prompt.attachment`, and some `session.append` doors. `tool.run`, `turn.*`, and `prompt.submit` are not affected.

## Unverified

- Whether `turn.step` always resolves before a call of 2 s or more finishes, when calls start while the response still streams.
- What `prompt.submit` shows for a parent's prompt to a subagent.
