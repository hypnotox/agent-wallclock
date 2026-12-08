---
type: Project Topic
title: Claude Code adapter
description: Claude Code's hook points for timing annotations, researched on 2.1.339; read before changing the Claude Code adapter.
paths: ['adapters/claude-code/**']
---

# Claude Code adapter

Researched on Claude Code 2.1.339 from the [hooks docs](https://code.claude.com/docs/en/hooks), the [mod events docs](https://code.claude.com/docs/en/plugins/mods/events.md), local transcripts, and headless trials. "Unverified" marks what still needs a trial.

Coverage: tool calls (as a separate note), background jobs, and the turn report.

## Mechanism

A plugin ships an in-process mod (`hooks/hooks.json` with `{"modules": ["./register.js"]}`), so no process starts per call. Ordinary command hooks are the fallback, at about 7–14 ms per call.

Wrapping a tool with `tool.run` has side effects, per the bundled mod types: any hook that may match a tool turns off a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result, and an answer of the hook's own after `next(e)` drops what the tool sent beside its result (a skill's text and allowed tools). Whether `{ ...result, context }` counts as such an answer is unverified.

- **Tool calls:** a `tool.run` hook wraps only the tool's execution, after permission prompts and PreToolUse hooks, so timing around `next` excludes approval waits. It returns `{ ...result, context: [text] }`, which the model reads as a reminder next to the result, like a PostToolUse hook's `additionalContext`. The command-hook equivalent is PostToolUse, whose input has `duration_ms` with the same exclusions.
- **Placement:** hook context is a separate system message after the user message holding the tool results. Folded into the tool result on models without mid-conversation system messages. Parallel results share one message, so notes need labels.
- **Batch position:** unverified for mods. The command-hook event PostToolBatch lists the batch's calls in order.
- **Turn report:** `prompt.submit` can add `context`. `e.origin.kind` is `composer` for typed prompts and `task-notification` for background completions. `turn.complete` carries `durationMs` but is observe-only.
- **Persistence:** command-hook context is stored as an `attachment` row (`hook_additional_context`) and replayed byte for byte on `--resume`, without re-running the hook (verified). The same for mod context is unverified.

## Background jobs

No hook fires when a background task finishes. The completion arrives as a `task-notification` prompt carrying the `tool-use-id` of the launching call, which fires `prompt.submit` / UserPromptSubmit. Record the launch time at the launching call and report the difference there. Subagent notifications already show `duration_ms`; skip those. Whether shell notifications show a duration is unverified.

## Subagents

Tool hooks fire inside subagents (`agentId`), and their context lands only in the subagent's transcript.

## Caveats

Under managed settings or a Team/Enterprise login, the `sec-default` guard skips some hooks of user-installed mods (`classic.*`, `prompt.attachment`, some `session.append` doors). `tool.run`, `prompt.submit`, and `turn.*` are not affected.

## Unverified

- Whether a mod's `tool.run` context is stored and replayed byte for byte on resume.
- Whether `tool.run` can change the result's content, which the contract prefers over a separate note.
- Whether returning `{ ...result, context }` keeps what a tool sends beside its result, and what wrapping every tool costs in practice. If the cost is real, limit the matcher or fall back to PostToolUse command hooks.
- How a mod learns a call's position in its batch.
- What `prompt.submit` shows for a prompt typed mid-turn (`e.turnId` is set then, per the types) and for a parent's prompt to a subagent.
- Whether background shell notifications already show a duration to the model.
- Where the mod persists per-session state so the turn report survives a restart.
