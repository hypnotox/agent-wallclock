---
type: Project Topic
title: omp adapter
description: How the omp (oh-my-pi) extension times tool calls, background jobs, and turns, its checklist results on omp 19.4.9, and its gaps; read before changing the omp adapter.
paths: ['adapters/omp/**']
---

# omp adapter

**Coverage:** Tool calls (inside the result), background jobs, and turn reports.

Built and trialed on omp 19.4.9 ([oh-my-pi](https://github.com/can1357/oh-my-pi), tag `v19.4.9`, commit `67e3ac15`) from its docs, source, and headless/RPC sessions.

## Mechanism

Ships as an in-process TypeScript extension: a default export receiving omp's `ExtensionAPI` (`pi`). omp imports the module once and re-binds it for every subagent session, so module state is shared; the adapter keys all timing state by session ID and agent ID.

### Tool calls and nested calls

- **Timing window:** Measures from `tool_execution_start` (or `tool_approval_resolved` after an approval wait) to `tool_result`. In trials, `tool_execution_start` fired within 3 ms of `tool_call`. Listening for approval events activates omp's emission of them.
- **Placement:** Returning `{ content }` from `tool_result` updates the result omp stores in the session file and sends to the model, preserving `isError`. `additionalContext` (separate developer message) and the per-request `context` hook (not stored) are unused.
- **Self-timed tools (skipped):** `bash` appends `[took X.XXs]` from 1 s up; `task` results carry `duration="…"`.
- **Nested calls:** Calls with `parentToolCallId` (tool commands inside `bash`, tools called from an eval cell) are skipped so their outer call covers them.
  - Because omp emits `tool_call` (with `parentToolCallId`) before asking for approval while approval events carry only the nested call's ID, the adapter maps nested IDs back to their parent.
  - An annotated parent (e.g. an eval cell, not `bash`) whose nested call waited on approval gets `incl. approval`, because the wait cannot be subtracted from the parent's duration. Immediate denials with `no interactive UI available` do not mark `incl. approval`. (Verified from omp 19.4.9 source and unit tests; not trialed live.)
  - With default `tools.commands: true`, discoverable/MCP tools run as `bash` tool commands and keep `bash`'s `[took …]` timing (including any nested approval wait, per contract). With `tools.commands: false`, they run as top-level calls annotated by the adapter.

### Turns and persistence

- **Turn boundaries:** A turn starts at `before_agent_start` (`reason: "prompt"`)—or `agent_start` when no prompt opened it—and ends at `agent_end`, unless `willContinue` is set without `awaitingAsyncWork` (automatic continuation). `awaitingAsyncWork` ends the turn while waiting on background work. `reason: "revive"` is skipped.
- **Turn report injection:** `before_agent_start` returns `{ message }`, which omp stores after the prompt and sends as user content.
- **User vs. automatic prompts:** Turn-starting prompts in a main session (`ctx.agent.kind === "main"`) count as user-sent (typed, CLI, RPC, SDK). Subagent prompts are automatic. Steering and queued follow-ups are dequeued inside the running loop before `agent_end` (per omp 19.4.9 source), so they join the running turn and get no report.
- **Persistence:** Finished turns persist via `pi.appendEntry("agent-wallclock.turn", { durationMs, endedAt })`, a custom session entry kept on the session branch without being sent to the model. A `reset_boundary` (`/clear`) hides earlier entries.

## Background jobs

- **Launch:** Identified by a `tool_result` with `details.async` `{ state: "running", jobId, type }` (`async: true` bash, auto-backgrounded bash/eval, or background `task`). Launches are never annotated and are timed from the launching call's start (preserving foreground time).
- **Completion:** Reaches the launching call via `tool_execution_update` (`details.async.state`: `completed`, `failed`, or `cancelled`) when the job finishes. Cancelled jobs deliver nothing and are dropped. omp delivers an `async-result` message after a 1 s `IDLE_DELIVERY_WINDOW_MS` when idle (starting a turn without `before_agent_start`), or at the next step boundary while a turn runs.
- **Self-timed jobs (skipped):** Bash completions include `[took X.XXs]` for the whole job and `task` completions include `duration=`, so only other jobs (such as backgrounded eval cells) receive job entries.
- **Delivery when idle:** Sends one note via `pi.sendMessage(…, { deliverAs: "nextTurn" })` (appended without starting a turn) holding the waiting turn's report (once per turn) followed by job entries, stored directly before the completion message.
- **Delivery mid-turn:** Holds the job entry (keeping its actual finish duration) per session/agent and folds it into the next stored note—the next model-visible tool result (after that call's own entry, excluding launches and nested calls), or if the turn ends first, the next prompt or idle completion note. Sending a standalone mid-turn note could add an extra model step at the turn's final boundary.

## Implementation

Lives in `adapters/omp/` (`package.json` declares `"omp": { "extensions": ["./src/index.ts"] }`).

### Layout

- **`src/format.ts`:** Contract formatting and in-result placement (last text part, or a new text part); matches the Claude Code formatter.
- **`src/session-timing.ts`:** Harness-free timing logic per session (calls, jobs, skips, turn state machine, stored turn lookup).
- **`src/index.ts`:** Event wiring to omp's `ExtensionAPI`.
- **`src/omp.ts`:** Minimal types for the omp API surface used.

### Development and testing

- **Unit tests:** `bun test` in `adapters/omp/` (`src/format.test.ts`, `src/session-timing.test.ts`, `src/index.test.ts`) covers duration vectors, decision logic, and event wiring against a fake omp runner (including approval exclusion, built-in skips, nested calls/approvals, `awaitingAsyncWork`, held mid-turn job entries, and subagents).
- **Local install:** `omp plugin install ./adapters/omp`, then restart omp (links into `~/.omp/plugins/node_modules/agent-wallclock`; `omp plugin list` shows `agent-wallclock@<version>`).
- **User install:** `omp plugin install github:hypnotox/agent-wallclock` reads `omp.extensions` from the root `package.json` (install and listing verified on 2026-12-09; no live session run on that install).

## Checklist results

- **Environment:** omp 19.4.9, 2026-12-09, model `venice/claude-haiku-5-5`, isolated home with `omp plugin install` (and `omp -p -e` with throwaway `--session-dir` for mid-turn case 6 and case 11). Interactive TUI not run.
- **Session modes:** `omp -p` (`--wait-async` for background jobs) and `omp --mode rpc` (scripted 10 s approval dialog for case 5).
- **Test tools:** Stdio MCP test servers (`sleep`, `fail_after`, and `nap` on a second server for true parallelism) with `tools.commands: false`; background jobs via bash `async: true` (`sleep 6`) and Python eval `time.sleep(8)` with `eval.autoBackground` at 1000 ms. Model quoted received notes in cases 2, 3, 6, 8, and 9.

| # | Status | Details |
|---|---|---|
| 1 | **Pass** | `sleep` 1 s, `read`, and bash `echo fast` got no note. |
| 2 | **Pass** | `sleep` 3 s got `3.0s` on its own line at the end of its result. |
| 3 | **Pass** | Parallel `read`, `sleep` 4 s, and `nap` 3 s got none, `4.0s`, `3.0s`. (On one single-threaded server, `nap` waited behind `sleep` and got `7.0s`; see [Gaps](#gaps).) |
| 4 | **Pass** | `fail_after` 3 s got `3.0s` in its error result, staying an error. |
| 5 | **Pass** | `--approval-mode always-ask`: `sleep` 3 s behind a 10 s approval (13 s total) got `3.0s`. |
| 6 | **Pass** | Idle: bash launch got none and completion showed `[took 6.03s]` (note held only turn report); eval launch got none and note held `previous turn: 5.1s` + `background job eval-py: 8.1s`. Mid-turn: bash job finishing during a turn showed `[took 3.02s]` (skipped); eval job ending during foreground bash `sleep 9` got `background job eval-py: 4.1s` appended to the bash result after `[took 9.03s]` and before omp's completion notice (quoted by model). |
| 7 | **Pass** | Bash `sleep 3` (`[took 3.05s]`) and MCP via `tools.commands: true` (`[took 3.04s]`) got no note. |
| 8 | **Pass** | First prompt got none. Idle completions got `previous turn: 4.0s` and `5.1s` (no reply delay). RPC prompt after 5 s got `previous turn: 15s; user replied after 5.0s`; mid-turn RPC `steer` got none. Durations matched session timestamps within 50 ms (no built-in per-turn metric). |
| 9 | **Pass** | `omp -p --resume <id>` after 41 s got `previous turn: 4.0s; user replied after 41s`; first 23,500 bytes of session file stayed identical. Removing `agent-wallclock.turn` entries suppressed the report. |
| 10 | **Pass** | Subagent `sleep` 3 s got `3.0s` in `<session>/<agent>.jsonl` only; parent's `wait` got `4.7s` as an ordinary call. |
| 11 | **Pass** | Eval cell running `await tool.bash({"command": "sleep 3"})` got `3.1s` on its result; nested bash left no note. Row 7 covers nested calls inside bash. Nested approval wait not run live. |
| 12 | **Does not arise** | omp's queued follow-ups join the running turn rather than starting a new one. |

### Overhead

Measured before adding the `tool_call` listener (which makes omp emit `tool_call` per call; not re-measured). From `tool_execution_start` to stored result (1 ms resolution):

- **20 parallel `read` calls (3 runs each):** median **5, 5, 4 ms** with adapter vs. **9.5, 4, 5 ms** without (within run-to-run noise).
- **5 sequential `read` calls:** median **1.0 ms** either way.

## Gaps

- **In-memory mid-turn job entries:** Held mid-turn job entries live in memory and are lost if omp exits before the next result or prompt note.
- **Late mid-turn job delivery:** If no tool result reaches the model after a job ends mid-turn, its entry lands in the next prompt or idle completion note (after omp's completion message, possibly a turn later—departing from case 6).
- **Context pruning:** omp's pruner can replace uneventful/superseded results with placeholders, removing any held job entry stored there (though the model saw it on the next request; pruning timing unestablished).
- **Unmarked nested approvals:** Eval prelude host calls have IDs not emitted by `tool_call` (so their parent is not marked `incl. approval`), and nested approvals inside already-backgrounded jobs have no approval syntax in the contract's job entry.
- **External async jobs:** Jobs started via `ctx.startAsyncJob` by other extensions have no launching call and get no note.
- **Non-job automatic turns:** Only idle background completions get a turn report; other automatic turns (e.g. agent/peer messages) have no hook for stored context.
- **Extension-sent prompts:** `sendUserMessage` into an idle main session counts as user-sent and gets a reply delay.
- **1 s idle delivery window races:** If a completion starts a turn before the `nextTurn` note lands, the note waits for the next typed prompt (not observed). Two jobs ending in one window emit two notes (turn report in the first). A prompt typed inside that window repeats the turn report with reply delay.
- **Serialized batch waits:** Calls queued behind another call in the same batch (omp access scheduling or a single-threaded MCP server) include that wait in their duration.
- **Rewinds / branches:** Restoring an earlier branch point restores its `agent-wallclock.turn`, so the next reply delay counts from that turn's end.
