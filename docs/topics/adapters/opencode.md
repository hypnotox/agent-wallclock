---
type: Project Topic
title: OpenCode adapter
description: OpenCode's plugin hooks and bus events for timing annotations, researched and trialed on 2.4.5; read before changing the OpenCode adapter.
paths: ['adapters/opencode/**']
---

# OpenCode adapter

**Coverage:** Tool calls (inside the result), background jobs, and turn reports.

Researched on OpenCode 2.4.5 from the [plugin docs](https://opencode.ai/docs/plugins), source at tag `v2.4.5` (`packages/plugin/src/promise`, `packages/core/src`), and trials in an isolated `opencode serve`. OpenCode 2.x uses a new plugin API (default export `{ id, setup(ctx) }` registering `ctx.<domain>.hook(...)`); legacy hook names (`tool.execute.after`, `chat.message`) do not apply.

## Mechanism

Ships as an in-process TypeScript server plugin (no subprocess per call). OpenCode loads local plugin directories listed in `opencode.json`'s `"plugins"` array when their `package.json` maps `exports["./server"]`, and `opencode plugin add` installs npm packages or Git repos exposing the same export. The adapter has zero runtime imports, so it requires no `effect` peer dependency.

### Tool calls and approvals

- **Hooks:** `ctx.tool.hook('execute.before')` and `'execute.after'` carry call `id` and `codemode`. The elapsed span includes approval waits, which happen inside tool execution.
- **Approval events:** `ctx.event.subscribe` receives `permission.asked` (`source.id` = call ID) and `permission.replied` with `created` timestamps bounding each wait (verified). A reply event can arrive slightly after a fast tool completes.
- **Code Mode approvals:** Nested calls from a Code Mode program ask under the outer `execute` call's ID (verified); parallel inner calls can wait simultaneously.
- **Placement:** `execute.after` replaces `event.result` (completed call) or `event.error` (failed call), both stored in `session_part` and sent on every later request (verified). Because truncation runs *after* the hook and keeps the head of long outputs, notes go at the **start** of the result.

### Turns, prompts, and persistence

- **Turns:** One turn equals one OpenCode execution (wake to idle). `session.execution.started` and `.succeeded` / `.failed` / `.interrupted` carry `created` times matching the session record's `time.busy` and `time.idle` (`busy > idle` while running). A stored `idle` message ends each turn. A `shutdown` interruption resumes as a new execution after restart. Manual compaction runs without a `session.step.started` event (from source; not run).
- **Turn report injection:** `session.prompt` runs before admission for every prompt through the session API (TUI, `opencode run`, SDK hosts like Paseo, parent→subagent prompts), including prompts arriving mid-turn. To avoid modifying user-visible prompt text, the adapter calls `ctx.session.synthetic({ delivery: 'steer', resume: false })` inside the hook—storing a synthetic user message directly before the prompt and promoting both in the same step (verified).
- **Persistence:** `ctx.storage` stores key-value state in OpenCode's SQLite `kv` table and survives restarts (verified).
- **Avoid `session.context`:** It rebuilds requests per model call without storing output.

## Background jobs

- **Launch:** Background shells (`background: true` or timed-out foreground commands) and all subagents return immediately with `metadata.status: "running"` + `shellID` (shells) or `status: "running"` + `sessionID` (subagents).
- **Completion:** Arrives as a stored synthetic `<background-result>` message (uneditable by hooks) with metadata naming `jobID` or `childID`. `session.inbox.enqueued` fires when the job finishes (consistently earlier than `experimental.job.updated` in trials). Completions wake an idle session into a new turn, or wait for the next step during a running turn.
- **Timing and ordering:** A woken session prepares request context before promoting pending input; in trials, a synthetic note admitted on `session.inbox.enqueued` landed 1–2 ms after the completion and ~5 ms before promotion, so the first request carried both. Timing from the launching call avoids OpenCode's post-spawn `time.started` offset (where a `sleep 7` job recorded 6,998 ms).

## Built-in timings

None visible to the model in direct calls. Shell `wallTimeSeconds` is structured output visible only inside Code Mode programs (whose inner calls have `codemode: true`).

## Implementation

Lives in `adapters/opencode/` (root `package.json` maps `exports["./server"]` to `adapters/opencode/src/server.ts` for Git installs).

### Layout

- **`src/format.ts`:** Contract formatting (`format.test.ts` covers duration vectors).
- **`src/result.ts`:** Prepends notes at the start of results (first text part, new first text part, before fallback output, or before error messages) and extracts launch job IDs.
- **`src/opencode.ts`:** Minimal plugin API types and bus-event parsers.
- **`src/wallclock.ts`:** Pure timing decisions (`wallclock.test.ts` drives it against a fake OpenCode).
- **`src/server.ts`:** Wires hooks and one event subscription, catching all errors so the adapter never breaks a prompt or call (`server.test.ts` tests wiring and error isolation).

### Behavior

- **Calls:** Measures `execute.before` → `execute.after` minus merged approval-wait intervals. Waits up to 250 ms for an open approval's reply event; if still open, keeps the wait and marks `incl. approval`. Skips background launches and Code Mode inner calls. Code Mode outer `execute` calls keep their approval waits marked `incl. approval`, because sibling inner calls can keep running while one waits.
- **Turn records:** Stores `{ durationMs, endedAt }` under `turn/<sessionID>` in `ctx.storage` on execution end. Ignores executions with no model step and `shutdown` interruptions; clears the record if the start was missed or on `session.deleted`.
- **Prompts:** `session.prompt` injects the stored turn (once per turn) as a synthetic note unless an execution is already running or the prompt is queued. Omits reply delay for child sessions (subagents) and prompts carrying `automation` metadata.
- **Jobs:** Records launch start on first launch (preserving start across follow-ups to a running subagent). On `session.inbox.enqueued`, injects a synthetic note—stored turn first if idle, then job duration from launch to enqueue—and forgets the job on its end update.

### Development and testing

- **Unit tests:** `bun test` in `adapters/opencode/`.
- **Local dev:** Add `"/absolute/path/to/agent-wallclock/adapters/opencode"` to `"plugins"` in `opencode.json`.
- **User install:** `opencode plugin add git+https://github.com/hypnotox/agent-wallclock.git` (verified on 2026-12-09 with a session annotating `sleep 3`).

## Checklist results

- **Environment:** OpenCode 2.4.5, 2026-12-09, isolated `opencode serve` with temporary `HOME` and XDG dirs, model `opencode/deepseek-v4.1-flash-free`. Prompts sent via HTTP API (and once via `opencode run`); verified against `session_message` / `session_part` storage.
- **Test tools:** Shell (`sleep N`, no built-in duration) and stdio MCP test server (`wc_sleep`, `wc_fail`). Approvals via session rule `{ action: "wc_sleep", effect: "ask" }`, answered over the API after 10 s. Model quoted received notes (`previous turn: 1.7s; user replied after 8.1s` and `3.0s`) verbatim.

| # | Status | Details |
|---|---|---|
| 1 | **Pass** | `echo fast` got no note. |
| 2 | **Pass** | `sleep 3` got `3.0s` as the first line of its result. |
| 3 | **Pass** | Parallel read, shell `sleep 4`, and `wc_sleep` 3 s: read got none, others got `4.0s` and `3.0s` without labels. |
| 4 | **Pass** | `sleep 3; exit 1` (`Exit code: 1`) got `3.0s`; failed `wc_fail` 3 s got `3.0s` before its error message. |
| 5 | **Pass** | `wc_sleep` 3 s behind 10 s approval (13.1 s total) got `3.0s`; `wc_sleep` 0 s behind 10 s approval (10.1 s total) got none. |
| 6 | **Pass** | Launches got none. Idle: background `sleep 6` got `previous turn: 3.2s` + `background job sh_…: 6.0s`; `sleep 3/7/11` got `3.0s`/`7.0s`/`11s`; foreground `sleep 6` auto-backgrounded at 2 s got `6.0s` (no launch note); subagent got `5.4s`. Mid-turn: `sleep 3` and `sleep 4` finishing during foreground `sleep 9` got `3.0s` and `4.0s` without a turn report. |
| 7 | **Does not arise** | No OpenCode 2.4.5 tool shows the agent its duration. |
| 8 | **Pass** | First prompt got none. Typed prompt got `previous turn: 18s; user replied after 9.4s` (record: 18,139 ms); completion got `previous turn: 3.2s` (record: 3,275 ms); mid-turn prompt during `sleep 8` got none; `opencode run` got a report; parent follow-up to finished subagent got `previous turn: 5.7s` (no reply delay); completion arriving 5 ms after the parent's last reply (before execution ended) joined the turn with no report. |
| 9 | **Pass** | After server restart, resumed prompt got `previous turn: 10s; user replied after 1m03s` (record: 10,889 ms); earlier `session_message` / `session_part` rows were byte-identical. Deleting another session's `kv` key before restart suppressed its report. |
| 10 | **Pass** | Subagent `sleep 3` got `3.0s` in child session; parent's subagent call got none. |
| 11 | **Pass** | Outer `execute` awaiting `wc.sleep` 3 s behind a 10 s approval (13.0 s total) got `3.0s` on the outer result only (inner call unannotated); parallel `wc.sleep` 3 s + 4 s behind 10 s approvals (17.0 s total on a single-threaded test server) got `7.0s`. Because subtracting waits understates a program when sibling inner calls run during a wait, `execute` now reports full time marked `incl. approval` (the first program would get `13s incl. approval`; unit-tested, not re-run live). |
| 12 | **Deviation** | Queued prompts (`delivery: "queue"`) get no turn report (see [Gaps](#gaps)). |

### Overhead

Measured from `ran` to `completed` (1 ms resolution) on fast read calls in the same session:

- **With adapter (21 calls):** **3 ms** median, **8 ms** max.
- **Without adapter (22 calls):** **2 ms** median, **4 ms** max.
- **Added latency:** ~1 ms or less.

## Gaps

- **Completion-note promotion race:** The synthetic completion note races input promotion when waking an idle session (~5 ms margin in trials, never lost). Losing the race delays the note to the next step (and could add one extra step if the turn would have ended).
- **Queued prompts (case 12):** Prompts with `delivery: "queue"` (TUI queue action) get no turn report, because a steered synthetic note added before them would deliver alone ahead of the prompt.
- **Server restarts mid-work:** Resumed executions record only post-restart duration, and jobs running across a restart lose their in-memory launch time (no job note).
- **Plugin/Code Mode prompts:** Prompts sent through the session API by plugins or Code Mode count as user-sent unless directed to a child session or tagged with `automation` metadata.
- **Rejected or double-idle prompts:** If OpenCode rejects a prompt after the hook (e.g. unreadable attachment), its synthetic note carries over to the next prompt (from source; not run). Two prompts sent while idle before the turn starts share one report (second gets none).
- **TUI rendering:** How the TUI displays synthetic notes has not been inspected.
