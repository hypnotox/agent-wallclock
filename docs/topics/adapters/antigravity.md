---
type: Project Topic
title: Antigravity adapter
description: Antigravity CLI (agy) hook points for timing annotations, researched on 1.5.26; read before changing the Antigravity adapter.
paths: ['adapters/antigravity/**']
---

# Antigravity adapter

Researched on the `agy` CLI 1.5.26 from the bundled docs (`~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md`), the [hooks docs](https://antigravity.google/docs/hooks.md), and `agy -p` trials. `agy` is a Go program, not Gemini CLI; Gemini CLI's hooks do not apply. Forum reports say hooks do not fire in the Antigravity IDE.

Coverage: the turn report only. Per-call durations would have to be estimated from gaps between completed calls, with no approval signal, and each note would carry the wrapper below; background completions already show `Duration: Ns`.

## Mechanism

Hooks are `command` subprocesses (about 17 ms each in trials), defined in a plugin's `hooks.json` next to `plugin.json` and installed with `agy plugin install`. Output with an unknown top-level key is discarded.

- **Tool calls:** no payload has a timestamp or duration. PreToolUse must return a permission `decision` (printing `{}` denied every call; whether `"allow"` defers to the default policy, as the docs suggest, is untested). Calls in a batch ran one after another in trials.
- **Injection:** PostToolUse can only replace a result whole. A `PreInvocation` hook can return `injectSteps` with a `systemMessage`; at `invocationNum ≥ 1` the model saw it after the previous batch's results. Each injection carries a fixed wrapper of about 40 words. PreInvocation fires before every model call, so the hook must remember what it already injected.
- **Turn report:** `PreInvocation` at `invocationNum == 0` marks a turn's start and carries `lastUserInput`; `Stop` marks its end. Whether injection works at `invocationNum == 0`, and how to tell a typed prompt from an automatic one, are unverified. The binary contains an undocumented UserPromptSubmit event.
- **Persistence:** injected steps are stored in the conversation database and replayed unchanged on resume (verified).

## Built-in timings

Every user message carries the current local time. Background task completions carry `Duration: Ns`; skip them.
