---
type: Project Topic
title: omp adapter
description: How the omp (oh-my-pi) extension times tool calls, background jobs, and turns, its checklist results on omp 19.4.9, and its gaps; read before changing the omp adapter.
paths: ['adapters/omp/**']
---

# omp adapter

Built and trialed on omp 19.4.9 ([oh-my-pi](https://github.com/can1357/oh-my-pi), tag `v19.4.9`, commit `67e3ac15`), from its docs and source and from headless and RPC sessions.

Coverage: tool calls (inside the result), background jobs, and the turn report.

## Mechanism

An in-process TypeScript extension: a default export that receives omp's `ExtensionAPI` (`pi`). omp imports the module once and binds it again for every subagent session, so module state is shared; the adapter keeps all timing per session id and agent id.

- **Tool calls:** a call runs from `tool_execution_start`, or from `tool_approval_resolved` when it waited on an approval, to its `tool_result`. In trials `tool_execution_start` reached the adapter within 3 ms of the call's `tool_call` event. omp emits the approval events only when an extension listens to them, so the adapter's handler turns them on. A `tool_result` handler that returns `{ content }` changes the result omp stores in the session file and sends to the model; `isError` stays as it was.
- **Calls not annotated:** `bash` appends `[took X.XXs]` from 1 s up and `task` results carry `duration="…"`, so neither is annotated. A call another call made carries `parentToolCallId` (a tool command run inside bash, a tool called from an eval cell) and is skipped; its parent's result covers it. Such a nested call goes through the same approval check as a top-level one: omp's tool wrapper emits its `tool_call`, with `parentToolCallId`, before it asks, and the approval events carry only the nested call's own ID. The adapter maps that ID to its parent from `tool_call`, and an annotated parent (an eval cell, not bash) whose nested call waited on an approval gets `incl. approval`, since the wait cannot be taken out of the parent's time. A denial omp gives at once without a UI (`no interactive UI available`) asked no one and marks nothing. This was read from omp 19.4.9's source and unit-tested, not run in a session. With omp's default `tools.commands: true`, MCP and other discoverable tools are mounted as bash commands, so their calls arrive as bash calls with `[took …]`, which also covers any nested approval wait unmarked, as the contract's rule on outer calls the harness already times allows; with `tools.commands: false` they are top-level calls the adapter annotates.
- **Turns:** `before_agent_start` with `reason: "prompt"` fires before a prompt reaches the model and returns `{ message }`, a custom message omp stores after the prompt and sends as user content. A turn starts at that prompt, or at `agent_start` when no prompt opened it, and ends at `agent_end`, unless `agent_end` has `willContinue` without `awaitingAsyncWork` (an automatic continuation, so the harness does not stop). `awaitingAsyncWork` ends the turn: the harness waits for a background job. `reason: "revive"` is skipped.
- **Who sent a prompt:** a turn-starting prompt in a main session (`ctx.agent.kind === "main"`) counts as sent by a person: typed, given on the command line, or sent over RPC or the SDK. Prompts in subagent sessions come from the parent and are automatic. A prompt dequeued while a turn runs (steering, follow-ups) gets no report. omp takes queued follow-ups inside the running agent loop, before `agent_end`, so they join that turn rather than start a new one (omp 19.4.9's loop source).
- **State:** each finished turn is stored with `pi.appendEntry("agent-wallclock.turn", { durationMs, endedAt })`, a custom session entry omp keeps but never sends to the model. The report reads the latest such entry on the session's branch, so it survives a restart and resume. A `reset_boundary` (`/clear`) hides earlier entries, so the first prompt after `/clear` gets no report.
- **Not used:** `additionalContext` (a separate developer message after the batch) and the per-request `context` hook, which is not stored.

## Background jobs

A launch is a `tool_result` whose `details.async` is `{ state: "running", jobId, type }`: an `async: true` bash call, a bash or eval call moved to the background, or a background `task`. It is never annotated. The job is timed from the launching call's start, so a call moved to the background keeps its foreground time.

The job's end reaches the launching call as a `tool_execution_update` whose `details.async.state` is `completed`, `failed`, or `cancelled`, at the moment the job ends. Cancelled jobs deliver nothing and are dropped. omp then delivers an `async-result` custom message: while idle, after a 1 s delivery window (`IDLE_DELIVERY_WINDOW_MS`), as the prompt of a new turn that fires no `before_agent_start`; while a turn runs, at its next step boundary.

- Bash completions show `[took X.XXs]` for the whole job and task completions show `duration=`, so only other jobs (eval cells moved to the background) get a job entry.
- **While idle:** at the job's end the adapter sends one note with `pi.sendMessage(…, { deliverAs: "nextTurn" })`, which appends it to the session without starting a turn. It holds the waiting turn's report, once per waiting turn, then the job entries, and is stored directly before the completion message that starts the next turn. omp offers no hook after the completion message that starts the turn, and for that case the contract places the note directly before that message, in the same request.
- **While a turn runs:** the job's entry is held per session and agent and goes into the next note the adapter stores there, once: inside the next tool result that reaches the model (not a launch or a nested call), after that call's own entry; or, if the turn ends first, in the next prompt's note after the turn report, or in the next idle completion's note. A note sent mid-turn would land at omp's next step boundary and, at the turn's final boundary, could extend the turn by a model call. The entry still carries the job's duration to its end, not to its note.

## Implementation

The extension lives in `adapters/omp/`. Its `package.json` declares `"omp": { "extensions": ["./src/index.ts"] }`.

- `src/format.ts` holds the contract's text and the result placement (last text part, or a new one); it matches the Claude Code adapter's formatter.
- `src/session-timing.ts` holds the decisions per session, free of omp: call and job timing, the skip rules, the turn state machine, and reading the stored turn.
- `src/index.ts` wires omp's events to it; `src/omp.ts` declares the part of omp's extension API the adapter uses.
- `bun test` in `adapters/omp/` runs the contract vectors, the decision logic, and the wiring against a stand-in for omp's runner. Removing the approval exclusion, the built-in-timing skip, the nested-call skip, the end of a turn on `awaitingAsyncWork`, the mid-turn check for prompts or completions, placing a held job entry in the next result, the nested-approval mark, or the subagent check each fails at least one test.

Install for a user with `omp plugin install github:hypnotox/agent-wallclock`, which reads the `omp.extensions` manifest in the repository's root `package.json` (installed and listed on 2026-12-09; no session was run on that install). From a clone, for development, then restart omp:

```sh
omp plugin install ./adapters/omp
```

omp links the directory into its plugin root (`~/.omp/plugins/node_modules/agent-wallclock`); `omp plugin list` shows `agent-wallclock@0.1.0`.

## Checklist results

omp 19.4.9, 2026-12-09, model `venice/claude-haiku-5-5`, the adapter installed with `omp plugin install` into an isolated home. Headless runs used `omp -p` (`--wait-async` for background jobs); case 5 and the RPC prompts used `omp --mode rpc` driven by a script that answered the approval dialog after 10 s. Test tools: `sleep`, `nap`, and `fail_after` (waits, then returns an MCP error) from stdio MCP test servers, with `tools.commands: false` so they are top-level calls; `nap` ran on a second server so it could run beside `sleep`. Background jobs: bash `async: true` `sleep 6`, and a Python eval cell `time.sleep(8)` moved to the background with `eval.autoBackground` (enabled, 1000 ms). Results quote the stored session file. The interactive TUI was not run.

| # | Result |
|---|---|
| 1 | Pass: `sleep` 1 s, `read`, and bash `echo fast` got no note. |
| 2 | Pass: `sleep` 3 s got `3.0s` on its own line at the end of its result. |
| 3 | Pass: `read`, `sleep` 4 s, and `nap` 3 s in one message: no note, `4.0s`, `3.0s`. With `nap` on the same single-threaded server it waited for `sleep` and got `7.0s` (the known deviation below). |
| 4 | Pass: `fail_after` 3 s got `3.0s` in its error result, still an error. |
| 5 | Pass: with `--approval-mode always-ask`, `sleep` 3 s waited 10 s on the approval (13 s from call to result) and got `3.0s`. |
| 6 | Pass. Idle: the bash launch got no note; its completion showed omp's `[took 6.03s]`, and the adapter's note before it held only the turn report. The eval launch got no note; its note was `previous turn: 5.1s` then `background job eval-py: 8.1s`. Mid-turn: a bash job and an eval job that ended while a turn ran (during the model's response and an 8 s `sleep` call) were delivered together after that call, and the bash job showed `[took 3.02s]`; in that run the adapter still sent nothing for the eval job. Pass after the fix (2026-12-09, adapter loaded with `omp -p -e`, sessions in a throwaway `--session-dir`): an eval job sent to the background ended during a foreground bash `sleep 9`; the bash result, after omp's `[took 9.03s]`, got `background job eval-py: 4.1s`, stored before omp's completion notice for `eval-py`, and the model quoted it. |
| 7 | Pass: bash `sleep 3` showed `[took 3.05s]` and got no note; an MCP call run as a bash tool command (`tools.commands` on) showed `[took 3.04s]` and its nested result got no note. |
| 8 | Pass: the first prompt got none. Completions while idle got `previous turn: 4.0s` and `previous turn: 5.1s` without a reply delay. An RPC prompt 5 s after a turn got `previous turn: 15s; user replied after 5.0s`. An RPC `steer` sent during a call got none. Turn durations matched the session file's prompt and final-reply timestamps within 50 ms; no per-turn duration of omp's own was found to compare. |
| 9 | Pass: `omp -p --resume <id>` 41 s later got `previous turn: 4.0s; user replied after 41s`, and the session file's first 23,500 bytes were byte-identical before and after. A copy with the `agent-wallclock.turn` entries removed, resumed, got no report. |
| 10 | Pass: a subagent's `sleep` 3 s got `3.0s` in its own session file (`<session>/<agent>.jsonl`); the parent's session has no note for it. The parent's `wait` call that collected the subagent got `4.7s`, as an ordinary call. |
| 11 | Pass (2026-12-09, adapter loaded with `omp -p -e`, sessions in a throwaway `--session-dir`): an eval cell running `await tool.bash({"command": "sleep 3"})` got `3.1s` at the end of its result, and the nested bash call left no note in the session; row 7 covers a nested call inside bash. A nested approval wait was not run. |
| 12 | Does not arise: omp's queued follow-ups join the running turn (see Who sent a prompt), so no queued prompt starts a turn. |

The model quoted the notes it received in cases 2, 3, 6, 8, and 9.

Overhead, measured before the adapter listened to `tool_call` (which makes omp emit that event before every call; not re-measured): per call, from omp's `tool_execution_start` marker to the stored result (1 ms resolution), over 20 parallel `read` calls in one message, three runs each: median 5, 5, and 4 ms with the adapter and 9.5, 4, and 5 ms without. The difference is below run-to-run variation; five sequential reads had a median of 1.0 ms either way.

## Gaps

- A job entry held while a turn runs lives in memory: if omp exits or the session shuts down before the next result or prompt note, it is lost.
- When no result reaches the model after a job ends mid-turn, its note goes into the next prompt's or idle completion's note, after omp's completion message and possibly a turn later. That departs from case 6, where the note accompanies the completion.
- omp's pruner can replace an uneventful or superseded result with a placeholder. A held job entry stored in such a result leaves the context with it, though the model saw it in the next request. When pruning runs was not established.
- A nested approval from an eval prelude's host call has an ID that no `tool_call` names, so its parent is not marked `incl. approval`. A nested approval inside a job already moved to the background is not marked either: the contract's job entry has no approval form.
- Jobs started with `ctx.startAsyncJob` by other extensions have no launching call and get no note.
- Only background-job completions while idle get a turn report. Other turns omp starts on its own, such as messages from another agent or a peer, get none, since no hook adds stored context to them.
- A prompt an extension sends into an idle main session with `sendUserMessage` counts as sent by a person and gets a reply delay.
- The idle completion note relies on omp's 1 s delivery window. If the completion's turn started before the note was appended, `nextTurn` would hold the note for the next typed prompt instead; not observed. Two jobs ending in one window give two notes, the turn report in the first. A prompt typed inside that window gets the turn report again, with its reply delay.
- A call that waits on an earlier call of its batch includes the wait: omp's access scheduling (an MCP call and a bash call in one batch ran one after the other) or a server that handles one request at a time.
- A rewind or branch restores an earlier `agent-wallclock.turn`, so the next reply delay counts from that turn's end.
