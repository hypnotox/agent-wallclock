---
type: Change Intent
title: agent-wallclock v1
description: Goals, scope, and open questions for the first release of native timing adapters for Claude Code, Codex, OpenCode, omp, and Antigravity.
---

# Intent: agent-wallclock v1

## Problem

Coding agents have no direct sense of elapsed time. A tool call that takes four minutes looks the same to them as one that takes forty milliseconds, and they cannot tell how long a turn ran or how long the user took to reply. Without these facts they cannot notice what is slow, adjust their workflow, or spot a call that suddenly takes much longer than before. Codex and Antigravity show some of this already: Codex times most tools, and Antigravity shows the current local time and background durations.

## Desired outcome

In each supported harness, the agent sees short, factual timings in its context, without breaking the model's KV cache: slow tool calls as they finish, background jobs when their completion arrives, and at the start of each turn how long the previous turn took and how long the user took to reply. Each harness provides the subset that its coverage includes.

The [annotation contract](../../topics/annotations.md) owns the format, thresholds, per-harness coverage, placement rules, and the acceptance checklist. The [adapter decision](../../decisions/native-adapters-not-paseo.md) records why coverage differs per harness and why this is not a Paseo plugin.

## Scope

- The annotation contract and its checklist.
- One native adapter each for Claude Code, Codex, OpenCode, omp, and Antigravity (the `agy` CLI), built in v1, with install instructions.

Non-goals:

- Comparing a duration against usual or past durations, and advice or instructions to the agent.
- A shared binary or service that adapters launch per call.
- Showing timings to the user; harness UIs and tools such as the pi-tools timing extension already do that.
- The Antigravity IDE and desktop app, whose hook support is unconfirmed.

## Success criteria

Every adapter passes the contract's checklist for its coverage in a real session of its harness, with results recorded in its adapter topic.

## Open questions

- **Harness behavior:** each adapter topic lists what is still unverified for its harness under "Unverified". Settle those with trials before implementing that adapter.
- **Code structure (settled):** the subprocess adapters (Codex, Antigravity) are Python 3 scripts using only the standard library, run as `python3 -I`; Codex ships as a Codex plugin, accepting that each update needs the hooks approved again.
- **Evidence of use:** whether agents act on the timings is not a gate for v1, but worth observing once adapters run.
