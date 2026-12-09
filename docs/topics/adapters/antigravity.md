---
type: Project Topic
title: Antigravity adapter
description: Antigravity CLI (agy) hook points for timing annotations, researched on 1.5.26; read before changing the Antigravity adapter.
paths: ['adapters/antigravity/**']
---

# Antigravity adapter

Researched on the `agy` CLI 1.5.26 from the bundled docs (`~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md`), the [hooks docs](https://antigravity.google/docs/hooks.md), and `agy -p` trials. `agy` is a Go program, not Gemini CLI; Gemini CLI's hooks do not apply. Forum reports say hooks do not fire in the Antigravity IDE.

Coverage: the turn report only, as the [adapter decision](../../decisions/native-adapters-not-paseo.md) explains. The hooks run one Python 3 script with only the standard library (`python3 -I`), shipped as an `agy` plugin.

## Mechanism

Hooks are `command` subprocesses (about 17 ms each in trials), defined in a plugin's `hooks.json` next to `plugin.json` and installed with `agy plugin install`. Output with an unknown top-level key is discarded.

- **Do not register PreToolUse.** It must return a permission `decision`; printing `{}` denied every call in trials.
- **Injection:** a `PreInvocation` hook can return `injectSteps` with a `systemMessage`. Each injection carries a fixed wrapper of about 40 words. PreInvocation fires before every model call, so the hook must remember what it already injected.
- **Turn report:** `PreInvocation` at `invocationNum == 0` marks a turn's start and carries `lastUserInput`; `Stop` marks its end, with `terminationReason` and `fullyIdle`. Keep turn times in a state file in the plugin data directory.
- **Persistence:** injected steps are stored in the conversation database and replayed unchanged on resume (verified).

## Built-in timings

Every user message carries the current local time; the turn report still adds the previous turn's duration, which the model cannot derive from it. Background task completions carry `Duration: Ns`.

## Unverified

- Whether injection at `invocationNum == 0` reaches the model with the new prompt (verified only at `invocationNum ≥ 1`).
- How to tell a typed prompt from an automatic one, and a prompt that arrives mid-turn; the binary contains an undocumented UserPromptSubmit event that may help.
