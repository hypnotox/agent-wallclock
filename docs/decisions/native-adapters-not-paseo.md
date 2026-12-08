---
type: Architecture Decision
title: Native harness adapters, trimmed per harness, instead of a Paseo plugin
description: Why timings come from one native adapter per harness, each covering only what its harness supports cleanly, rather than from a single Paseo plugin.
decision_status: accepted
status: draft
---

# Decision: native harness adapters, trimmed per harness, instead of a Paseo plugin

## Context

agent-wallclock shows coding agents how long their tool calls, background jobs, and turns took. To keep the model's KV cache intact, each annotation must be appended and stored by the harness, never recomputed. Research on Claude Code 2.1.339, Codex 0.174.0, OpenCode 2.4.5, omp 19.4.9, and the Antigravity CLI 1.5.26 (see the [adapter topics](../topics/adapters/)) found:

- OpenCode and omp run adapter code in-process and can put the annotation inside the tool result, which they store. Claude Code can add a stored note next to the result: verified for command hooks, still unverified for its in-process mods.
- Codex already shows the model `Wall time` for shell, MCP, and patch tools. No hook input gives a call's position in its batch, so labeled notes for the remaining tools are not reliably possible. Those remaining tools include waits on subagents and collaboration, which may be the longest calls.
- Antigravity's only hook before a tool, PreToolUse, must also return the permission decision, so using it to record a start time changes approval behavior. Without it, durations could only be estimated from gaps between completed calls, with no signal for approval waits. Every injected note carries a fixed wrapper of about 40 words. The model already sees the current local time in every user message and the duration of background jobs.

[Paseo](https://paseo.sh), which drives all these harnesses, was considered as the single home. Its 0.19.3 plugin API normalizes turns, tool-call states, and permission requests, but has no hook that adds text to a prompt or a tool result: `agent.turn.before` is a notification, and system-prompt text can only be appended when a session opens. A plugin can reach a running agent only by sending a message (queued, which starts its own turn, or steered into the running turn) or through an agent tool the agent must choose to call.

## Decision

The user agreed this direction after an adversarial comparison: **one native adapter per harness, covering only what that harness supports cleanly.** Per-call timings are left out for Codex, whose built-in timing covers most tools, and for Antigravity, for the costs above. The [annotation contract](../topics/annotations.md) owns the resulting coverage table and the format.

## Consequences

- Mid-turn feedback, the main purpose, works where it is cheap and reliable: Claude Code, OpenCode, and omp.
- Codex agents get no timing for tools without a built-in one, including subagent and collaboration waits.
- Five installable pieces remain, with harness-specific code in each.
- Sessions started outside Paseo work the same as those inside it.

## Material alternatives

- **Everything in a Paseo plugin, with notes steered into the running turn.** Rejected: steering is unprobed, and even if it works, a steered note arrives as a user message whenever the harness takes it, possibly one or more model calls after the call it describes; Codex can refuse steering; and nothing reaches sessions outside Paseo. Revisit if Paseo adds a hook that appends stored text to a prompt or tool result.
- **A Paseo plugin with an `elapsed` tool the agent can call.** Rejected: agents rarely call such tools unprompted, and pushing facts is the point.
- **A Paseo plugin for turn-level facts plus per-harness hooks for calls.** Rejected: Paseo has no clean channel for the turn report, and the per-call hooks remain per harness.
- **Full per-call coverage in all five harnesses.** Rejected for Codex and Antigravity for the costs above.
