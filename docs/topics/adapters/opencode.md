---
type: Project Topic
title: OpenCode adapter
description: OpenCode's plugin hooks and bus events for timing annotations, researched and trialed on 2.4.5; read before changing the OpenCode adapter.
paths: ['adapters/opencode/**']
---

# OpenCode adapter

Researched on OpenCode 2.4.5 from the [plugin docs](https://opencode.ai/docs/plugins) and the source at tag `v2.4.5` (`packages/plugin/src/promise`, `packages/core/src`), then trialed with a probe plugin and the adapter in an isolated `opencode serve`. Version 2.x has a new plugin API (a default export `{ id, setup(ctx) }` that registers `ctx.<domain>.hook(...)`); material for the old hook names (`tool.execute.after(input, output)`, `chat.message`) does not apply.

Coverage: tool calls (inside the result), background jobs, and the turn report.

## Mechanism

An in-process TypeScript server plugin, so no process starts per call. OpenCode loads a local directory listed in the `plugins` array of `opencode.json` when its `package.json` names the package and maps `exports["./server"]`; `opencode plugin add` installs an npm package or a Git repository whose root `package.json` does the same. The adapter imports nothing at run time, so it needs no `effect` peer dependency.

- **Tool calls:** `ctx.tool.hook('execute.before')` and `'execute.after'` carry the call `id` and `codemode`. The window between them includes approval waits, which happen inside the tool's execution. The `permission.asked` (with `source.id`, the call ID) and `permission.replied` bus events reach a plugin through `ctx.event.subscribe`, and their `created` times bound each wait (verified). A call made by a Code Mode program asks under the ID of the program's `execute` call, not its own, so its wait falls inside that call (verified); calls the program runs in parallel can wait at the same time. A reply's event can reach the plugin after a fast tool has already finished.
- **Placement:** `execute.after` may replace `event.result` of a completed call or `event.error` of a failed one. OpenCode stores the result and builds every later request from it (verified in `session_part`); a failed call's error message is sent to the model as the call's error result. Truncation runs after the hook and keeps the head of long outputs, so the note goes at the start.
- **Turns:** a turn is an OpenCode execution, from the wake that starts work to idle. The `session.execution.started` and `.succeeded`, `.failed`, or `.interrupted` events carry `created` times; the session record keeps the same times as `time.busy` and `time.idle`, so an execution runs while `busy` is later than `idle`. A stored `idle` message ends each turn. A shutdown interrupts with reason `shutdown`, and the restarted server resumes the work as a new execution. A manual compaction is an execution without a `session.step.started` event (by code reading, not run).
- **Turn report:** the `session.prompt` hook runs for every prompt sent through the session API (the TUI, `opencode run`, SDK hosts such as Paseo, and a parent's prompt to its subagent), before OpenCode admits it, and also for prompts that arrive during a running turn. It could edit the prompt text, which the user also sees. Instead, `ctx.session.synthetic({ delivery: 'steer', resume: false })` called from the hook stores a separate synthetic message, admitted just before the prompt and promoted with it in the same step (verified). The model receives a synthetic message as a user message with its text.
- **Persistence:** `ctx.storage` is a per-plugin key-value store in OpenCode's SQLite database (the `kv` table) and survives a restart (verified).
- **Avoid** the `session.context` hook: it rebuilds the request on every model call and stores nothing.

## Background jobs

A background shell (`background: true`, or a foreground command moved to the background when its timeout expires) and every subagent return at once. The shell's result has `metadata.status: "running"` and the `shellID`; the subagent tool's output has `status: "running"` and the child's `sessionID`. Each ID is the job's ID.

The completion arrives as a stored synthetic `<background-result>` message that no hook can edit. Its metadata names the job (`jobID` for shells, `childID` for subagents), the ID its text shows the agent. The `session.inbox.enqueued` event reports it when the job ends; the `experimental.job.updated` event that marks the end came after it in every trial. A completion wakes an idle session, which starts a turn; during a running turn it waits for the next step.

A woken session promotes its pending input only after preparing the request context. In trials, a synthetic note admitted on the enqueued event arrived 1–2 ms after the completion and about 5 ms before promotion, so the turn's first request took both.

OpenCode records a job's `time.started` after the process spawns: a `sleep 7` job's own record spanned 6,998 ms. Timing from the launching call avoids that.

## Built-in timings

None visible to the model in direct calls. The shell's `wallTimeSeconds` is structured `output`, which the model sees only inside Code Mode programs. Calls made by a Code Mode program have `codemode: true`.

## Implementation

The plugin lives in `adapters/opencode/`. Users install it with `opencode plugin add git+https://github.com/hypnotox/agent-wallclock.git`: the repository's root `package.json` maps `exports["./server"]` to `adapters/opencode/src/server.ts` (verified on 2026-12-09 with a session that annotated `sleep 3`). For development, list the folder in `opencode.json` instead: `"plugins": ["/absolute/path/to/agent-wallclock/adapters/opencode"]`. `bun test` in that folder runs the unit tests.

- `src/format.ts` holds the contract's text, copied from the Claude Code adapter and extended with `incl. approval`; `format.test.ts` checks the duration vectors.
- `src/result.ts` puts a note at the start of a result: before the text of the first text part, as a new first text part when there is none, or before the output OpenCode would show when there is no content. A failed call's note goes before its error message. It also reads a launch's job ID.
- `src/opencode.ts` types the parts of the plugin API the adapter uses and parses bus events into the facts it reads.
- `src/wallclock.ts` makes every timing decision with plain numbers; `wallclock.test.ts` drives it through a fake OpenCode.
- `src/server.ts` wires the hooks and one event subscription to it. Every entry point catches its own errors, so the adapter never fails a prompt or a call. `server.test.ts` runs the plugin's `setup` against a fake plugin context and checks that wiring: the session record's running check, automation metadata, notes on failed calls, and caught errors.

Behavior:

- **Calls:** a call counts from `execute.before` to `execute.after`, less the time any approval request for its ID was open; waits that overlap count once. A call with an open request waits up to 250 ms for the reply's event; a wait still open then stays in the time and is marked `incl. approval`. Launches and Code Mode inner calls get no note; the program's own `execute` call does. An `execute` call keeps its approval waits in its time and is marked `incl. approval`, because while one inner call waits, others can keep the program busy, and the adapter cannot tell the two apart.
- **Turn records:** when an execution ends, the adapter stores `{ durationMs, endedAt }` from the events' `created` times under `turn/<sessionID>` in `ctx.storage`. An execution without a model step leaves the record as it is, a shutdown too, and one whose start the adapter missed removes it. `session.deleted` removes it.
- **Prompts:** the `session.prompt` hook adds the stored turn as a synthetic note, unless the session record shows a running execution or the prompt is queued. The reply delay is left out when the session has a parent (a subagent) or the prompt's metadata names an `automation`; every other prompt counts as sent by a person. Each turn is reported once.
- **Jobs:** a launch records its job's start, the launching call's start, unless the job is already running (a follow-up joining a running subagent). When the completion is enqueued, the adapter adds a note: the stored turn first when no execution runs, then the job's time from launch to the enqueueing. A job's end update forgets it.

## Checklist results

OpenCode 2.4.5, 2026-12-09, an isolated `opencode serve` with HOME and the XDG directories in a temporary directory, model `opencode/deepseek-v4.1-flash-free`. Prompts were sent through the HTTP API, as SDK hosts do, and once through `opencode run`; results are read from session storage (`session_message`, `session_part`). Test tools: the shell with `sleep N`, whose result shows no duration, and a stdio MCP test server whose `sleep` and `fail` tools (`wc_sleep`, `wc_fail`) wait the given seconds, then succeed or fail. Approvals came from a session permission rule `{ action: "wc_sleep", effect: "ask" }`, answered through the API 10 s after each request appeared.

| # | Result |
|---|---|
| 1 | Pass: `echo fast` got no note. |
| 2 | Pass: `sleep 3` got `3.0s` as the first line of its result. |
| 3 | Pass: a read, shell `sleep 4`, and `wc_sleep` 3 s in one message: the read got none, the others `4.0s` and `3.0s` in their results, without labels. |
| 4 | Pass: `sleep 3; exit 1`, a completed call with `Exit code: 1`, got `3.0s`; `wc_fail` 3 s, a failed call, got `3.0s` before its error message. |
| 5 | Pass: `wc_sleep` 3 s behind a 10 s approval took 13.1 s and got `3.0s`; `wc_sleep` 0 s behind a 10 s approval took 10.1 s and got none. |
| 6 | Pass: launches got no note. Idle session: background `sleep 6` got `previous turn: 3.2s` and `background job sh_…: 6.0s`; `sleep 3`, `7`, and `11`, each waking the session, got `3.0s`, `7.0s`, and `11s`; a foreground `sleep 6` moved to the background by a 2 s timeout got `6.0s`, and its 2 s launching call none; a subagent got `5.4s`. Running turn: background `sleep 3` and `sleep 4` that ended during a foreground `sleep 9` got `3.0s` and `4.0s`, delivered after that call, without a turn report. |
| 7 | Does not arise: no OpenCode 2.4.5 tool shows the agent its duration. |
| 8 | Pass: the first prompt got none. A typed prompt got `previous turn: 18s; user replied after 9.4s`; the session record's turn was 18,139 ms. Completion prompts got `previous turn: 3.2s` (record 3,275 ms) without reply delay. A prompt sent during `sleep 8` got none. A prompt through `opencode run` got a report. A parent's follow-up to its finished subagent got `previous turn: 5.7s` in the child, without reply delay. A completion that arrived 5 ms after the parent's last reply, before its execution ended, joined the running turn and got no turn report. |
| 9 | Pass: after stopping and restarting the server, a prompt got `previous turn: 10s; user replied after 1m03s` from stored state (10,889 ms, as in the session record), and the session's earlier message and part rows were byte-identical before and after. With the adapter's record for another session deleted from `kv` before the restart, that session's prompt got none. |
| 10 | Pass: a subagent's `sleep 3` got `3.0s` in the child session; the parent's subagent call returned at once without a note. |
| 11 | Pass: an `execute` program awaiting `wc.sleep` 3 s behind a 10 s approval took 13.0 s and got `3.0s` on its result; the inner call's result, which the program returned, had no note. OpenCode filed the inner call's `permission.asked` under the `execute` call's ID, so the wait was left out instead of marked `incl. approval`. A program running `wc.sleep` 3 s and 4 s in parallel, both waiting 10 s on approval at once, took 17.0 s and got `7.0s` (the test server ran the two calls one after the other). A later review showed that subtracting a program's waits understates it when another inner call runs during the wait, so an `execute` call now reports its full time marked `incl. approval`: the first program would get `13s incl. approval` (unit-tested, not re-run). |
| 12 | Deviation: a queued prompt gets no turn report; see the queued-prompt entry under [Gaps](#gaps). |

The model received the notes as written: asked to quote them, it returned `previous turn: 1.7s; user replied after 8.1s` and an earlier `3.0s` verbatim.

Overhead: the `ran` to `completed` time of 21 fast read calls had a median of 3 ms (maximum 8 ms) with the adapter, against 2 ms (maximum 4 ms) for 22 calls in the same session without it. The timestamps have millisecond resolution, so the added latency is about 1 ms or less.

## Gaps

- A completion's note races the promotion of the woken session's input. If it arrives late (the margin was about 5 ms in trials, and it never lost), it waits for the next step, and where the turn would have ended it starts one more model step.
- A queued prompt (`delivery: "queue"`, the TUI's queue action) gets no turn report: a steered note added before it would be delivered alone, ahead of the prompt.
- After a restart during a running turn, the resumed execution's record covers only the time after the restart. A job running across a restart gets no job note, since launch times are kept in memory.
- Prompts that a plugin or Code Mode agent sends through the session API count as sent by a person unless they go to a child session or carry automation metadata.
- If OpenCode rejects a prompt after the hook (an unreadable attachment), its note stays pending and goes with the next prompt (by code reading, not run). Two prompts sent while idle before the turn starts share one report: the second gets none.
- How the TUI shows the synthetic notes was not inspected.
