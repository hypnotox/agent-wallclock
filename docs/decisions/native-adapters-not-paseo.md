---
type: Architecture Decision
title: Native harness adapters, trimmed per harness, instead of a Paseo plugin
description: Why timings come from one native adapter per harness, each covering only what its harness supports cleanly, rather than from a single Paseo plugin.
decision_status: active
status: stable
---

# Decision: native harness adapters, trimmed per harness, instead of a Paseo plugin

## Context

`agent-wallclock` tells coding agents how long their tool calls, background jobs, and turns took. To keep the model's KV cache intact, every annotation must be appended and stored by the harness once—never recomputed per request.

Research on Claude Code 2.1.339, Codex 0.174.0, OpenCode 2.4.5, omp 19.4.9, and Antigravity CLI 1.5.26 (see the [adapter topics](../topics/adapters/)) established:

- **OpenCode, omp, and Claude Code:** OpenCode and omp run adapters in-process and store annotations directly inside tool results. Claude Code stores an attached note next to the result via command hooks or in-process mods.
- **Codex:** Already shows `Wall time` for shell, MCP, and patch tools. No hook input exposes a call's batch position, so labeled notes for remaining tools (including subagent and collaboration waits, which can be the longest calls) are unreliable.
- **Antigravity CLI:** Its only pre-tool hook (`PreToolUse`) must return a permission decision, so registering it changes approval behavior. Without it, durations could only be guessed from gaps between completed calls with no approval-wait signal. Every injected note also carries a ~40-word fixed wrapper, and the model already sees the current local time on user messages plus background job durations.
- **Paseo 0.19.3:** Drives all five harnesses and normalizes turns, tool states, and permission requests, but cannot append text to a prompt or tool result (`agent.turn.before` is notification-only; system-prompt additions apply only at session open). A plugin can reach a running agent only via a queued message (which starts its own turn), a steered message, or an agent tool the agent must choose to call.

## Decision

The user agreed this direction after an adversarial comparison: **ship one native adapter per harness, covering only what that harness supports cleanly.**

Per-call timings are omitted for Codex (where built-in `Wall time` covers most tools) and for Antigravity (due to the costs above). The [annotation contract](../topics/annotations.md) owns the resulting coverage table and format.

## Consequences

- Mid-turn timing—the main purpose—works wherever it is cheap and reliable (Claude Code, OpenCode, omp).
- Codex agents receive no timing for tools without built-in `Wall time`, including subagent and collaboration waits.
- Five installable adapters remain, each with harness-specific code.
- Sessions outside Paseo work identically to sessions inside Paseo.

## Material alternatives

- **Single Paseo plugin steering notes into the running turn:** Rejected. Steering is unprobed, arrives as a user message whenever the harness accepts it (potentially one or more model calls late), can be refused by Codex, and leaves out sessions outside Paseo. Revisit if Paseo adds a hook that appends stored text to prompts or tool results.
- **Paseo plugin with an `elapsed` tool:** Rejected. Agents rarely call timing tools unprompted; pushing facts passively is the point.
- **Paseo plugin for turn reports plus per-harness hooks for tool calls:** Rejected. Paseo has no clean channel for turn reports, and per-call hooks remain harness-specific anyway.
- **Full per-call coverage in all five harnesses:** Rejected for Codex and Antigravity for the reasons above.
