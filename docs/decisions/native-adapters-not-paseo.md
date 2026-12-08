---
type: Architecture Decision
title: Native harness adapters, trimmed per harness, instead of a Paseo plugin
description: Why timings come from one native adapter per harness, each covering only what its harness supports cleanly, rather than from a single Paseo plugin.
decision_status: accepted
status: draft
---

# Decision: native harness adapters, trimmed per harness, instead of a Paseo plugin

## Context

Timings must reach the agent's context without breaking the KV cache, so they have to be appended and stored by the harness. Research on Claude Code 2.1.339, Codex 0.174.0, OpenCode 2.4.5, omp 19.4.9, and the Antigravity CLI 1.5.26 (see the [adapter topics](../topics/adapters/)) found:

- Claude Code (mods), OpenCode, and omp run adapter code in-process and can attach a note to the tool result, or put it in the result, with stored, replayed text.
- Codex already shows the model `Wall time` for shell, MCP, and patch tools. Its hooks are subprocesses with no batch position, so per-call notes for the remaining tools would be rare and hard to label.
- Antigravity hooks are subprocesses with no call start time and no approval signal, and every injected note carries a fixed wrapper of about 40 words. The model already sees the current local time in every user message and background durations.

[Paseo](https://paseo.sh), which drives all these harnesses, was considered as the single home. Its 0.19.3 plugin API normalizes turns, tool-call states, and permission requests, but offers no hook that adds text to a prompt: `agent.turn.before` is a notification, and the only ways to reach the agent are a system prompt appended at session open, a queued message that starts its own turn, or an agent tool the agent must choose to call.

## Decision

The user agreed this direction after an adversarial comparison.

**One native adapter per harness, covering only what that harness supports cleanly:**

- Claude Code, OpenCode, and omp: per-call timings, background totals, and the turn report.
- Codex: background totals and the turn report. Its built-in `Wall time` covers most per-call needs.
- Antigravity: the turn report only. Gap-based call estimates and the per-note wrapper cost more than they give.

The [annotation contract](../topics/annotations.md) owns the format and the coverage table.

## Consequences

- Mid-turn feedback, the main purpose, works where it is cheap and reliable.
- Five installable pieces remain, with harness-specific code in each.
- Sessions started outside Paseo work the same as those inside it.

## Material alternatives

- **Everything in a Paseo plugin.** Rejected: without a prompt hook it can push nothing into the context cleanly, cannot act mid-turn, and does nothing outside Paseo. Revisit if Paseo adds a hook that appends stored text to a prompt or tool result.
- **A Paseo plugin with an `elapsed` tool the agent can call.** Rejected: agents rarely call such tools unprompted, and pushing facts is the point.
- **A Paseo plugin for turn-level facts plus per-harness hooks for calls.** Rejected: still five harness pieces, and the turn report still lacks a channel in Paseo.
- **Full per-call coverage in all five harnesses.** Rejected for Codex and Antigravity for the costs above.
