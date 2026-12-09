---
type: Project Topic
title: Claude Code adapter
description: Claude Code's hook points for timing annotations, researched and trialed on 2.1.339; read before changing the Claude Code adapter.
paths: ['adapters/claude-code/**']
---

# Claude Code adapter

Researched on Claude Code 2.1.339 from the [hooks docs](https://code.claude.com/docs/en/hooks), the [mod events docs](https://code.claude.com/docs/en/plugins/mods/events.md), the mod API types that the built-in plugin-authoring skill writes, and headless `claude -p --plugin-dir` trials with a probe mod.

Coverage: tool calls (as a separate note), background jobs, and the turn report.

## Mechanism

A plugin ships an in-process mod (`hooks/hooks.json` with `{"modules": ["./register.ts"]}`), so no process starts per call. Streaming events such as `turn.step` take an async generator hook (`yield* next(e)`). `claude plugin validate <dir>` checks the module.

- **Tool timing, two routes:**
  - `classic.PostToolUse` observes each finished call. Its input has the harness's `duration_ms`, which excludes permission prompts and PreToolUse hooks, and it returns `{ ...r, additionalContext: [text] }`. Verified.
  - `tool.run` wraps the tool's execution. Timing around `next(e)` gives the same exclusion, and `{ ...result, context: [text] }` adds the note. The spread keeps what a tool sends beside its result (a Skill's text, verified). But any `tool.run` hook that may match a tool turns off, for that tool, a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result.
- **Placement:** both routes store the note as a `hook_additional_context` attachment row and send it as a system message after the tool results, prefixed `tool.call hook additional context:` or `PostToolUse:<tool> hook additional context:`. Notes for parallel calls arrive in completion order, so they need labels.
- **Batch position:** a `turn.step` hook gets the model response's `toolUses` in call order, each with `tool_use_id` and `tool`. In trials the step resolved before calls of 1 s or more finished.
- **Turn report:** `prompt.submit` adds `context` entries, stored and sent after the prompt. `e.origin.kind` is `composer` for a prompt typed in the terminal, `bridge` for Remote Control, `sdk` for `claude -p` and SDK hosts, and `task-notification` for background completions; `e.turnId` is set when a prompt arrives during a running turn. `turn.start` and `turn.complete` (with `durationMs`) bound each turn, including automatic ones.
- **Queued prompts:** over stream-json input (`claude -p`, SDK hosts), a prompt sent during a turn waits in the queue without raising `prompt.submit`. At the next tool boundary it raises it with `e.turnId` and joins the turn. If the turn ends first, it raises it without `e.turnId` right after `turn.complete` and starts the next turn, and `session.state` stays `busy` between the two; after a turn with nothing queued the session goes `idle` (verified). In the terminal, `prompt.submit` fires at Enter with the running turn's id (doc-stated); whether a prompt still queued when the turn ends raises it again is unverified.
- **Persistence:** on `--resume`, the transcript's earlier rows stayed byte-identical, the request reused the stored note messages by hash, and no tool hook ran again (verified for mod context). `$.state.set(..., { lasts: 'transcript' })` keeps a value with the conversation, so a resume brings it back.

## Background jobs

No hook fires when a background task finishes, but its notification is queued then: `session.append` raises the door `queue` with the notification's text at that moment, and again when it is delivered (verified). Delivery comes later when a turn is running, after the current tool call returns, so the delivery time overstates the job. The delivered notification is a `prompt.submit` with `origin.kind` `task-notification`, whose text has `<task-id>` (the job ID) and `<tool-use-id>` of the launching call, and no duration for background shells (verified). Subagent notifications already include `duration_ms`; skip those.

## Subagents

Tool hooks fire inside subagents (`agentId` on `tool.run`, `agent_id` on classic events), and their context lands only in the subagent's transcript.

## Code Mode

Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, experimental) gives the model a `REPL` tool whose JavaScript makes the tool calls; it is the only source of nested calls found. Per the [Code Mode docs](https://code.claude.com/docs/en/code-mode) and the mod API types, not run:

- Tool hooks, classic events included, fire for each call a script makes, under that tool's name. A hook hears the model's own `REPL` call only if its matcher spells the whole name, as `{ tool: "REPL" }` does. A `PostToolUse` hook on `REPL` also runs when background code finishes.
- In permission modes that ask, each nested call that needs approval prompts. Whether the `REPL` call's `duration_ms` excludes those waits is unknown.
- OpenTelemetry events mark nested calls by `tool_use_id` prefixes `repl_` and `toolu_cc_`; whether hook inputs carry the same IDs is unknown.

Code Mode runs only in an interactive terminal session, after a first-run confirmation that Claude Code saves in the user's global config. A headless `claude -p` run with the variable set listed no `REPL` tool (verified).

## Caveats

Under managed settings or a Team/Enterprise login, the `sec-default` guard skips some hooks of user-installed mods: `classic.*`, `prompt.attachment`, and some `session.append` doors. `tool.run`, `turn.*`, and `prompt.submit` are not affected.

## Implementation

The plugin lives in `adapters/claude-code/`; the repository's `.claude-plugin/marketplace.json` lists it for `/plugin install`.

- `hooks/format.ts` holds the contract's text, with unit tests for the duration vectors (`claude plugin test adapters/claude-code`).
- `classic.PostToolUse` and `classic.PostToolUseFailure` annotate calls from `duration_ms`. The `Agent` tool is skipped because its result already shows `duration_ms`. A call whose response has `backgroundTaskId` is recorded as a background launch instead, started `duration_ms` before it returned, so a command moved to the background after it started keeps its foreground time.
- A `session.append` hook on the door `queue` records when each launched job's notification is first queued; that is the job's end.
- A call's batch position comes from `$.session.messages({ as: 'api', last: 20 })`, read only for calls at or above the threshold. The API view keeps a model message whole; the transcript view splits parallel calls into one row each, which hides the batch.
- `turn.complete` of the main loop stores `{ durationMs, endedAt }` with `$.state.set(..., { lasts: 'transcript' })`, so a resume brings it back and `/clear` starts without it.
- `prompt.submit` adds the turn report unless `e.turnId` is set, and for `task-notification` prompts the job notes of background shells it saw launch. Prompts from `composer`, `bridge`, `sdk`, `slack-ping`, and `channel` count as sent by a person; every other origin, including `auto-continuation` and plugin prompts, is automatic. `sdk` includes Paseo and other SDK hosts, so a prompt one agent sends another through Paseo also gets the reply delay.
- A `session.state` hook tracks whether the session has left `busy` since the main loop's last `turn.complete`. A prompt that starts a turn before it has was queued during that turn, so it gets the report without the reply delay.
- `register.test.ts` drives the module through the `claude-code/testing` kit with a mock clock: call notes, labels, failures, the `Agent` skip, turn reports by origin and for queued prompts, and a background job timed to its queueing.

## Checklist results

Claude Code 2.1.339, 2026-12-09, headless `claude -p --model haiku --plugin-dir adapters/claude-code`. Results quote each note's entry; a later session re-verified cases 3, 6, and 8 with the tagged notes, which the model received as written. Test tools: Bash `sleep N`, and `sleep` from a stdio MCP test server whose `approve` tool, used as `--permission-prompt-tool`, waits 10 s before allowing.

Cases 11 and 12 and the deleted-state part of case 9 were run later the same day, with a probe mod beside the adapter that logged hook events, and prompts sent over `--input-format stream-json`.

| # | Result |
|---|---|
| 1 | Pass: `echo fast` got no note. |
| 2 | Pass: `sleep 3` got `3.0s`. |
| 3 | Pass: Read, Bash `sleep 4`, and MCP `sleep` 3 s in one message got `2: Bash 4.0s` and `3: mcp__wc__sleep 3.0s`. |
| 4 | Pass: `sleep 3; exit 1` got `3.0s` through PostToolUseFailure. |
| 5 | Pass: with a 10 s approval in `--permission-mode default`, the session took 14.8 s and the note was `3.0s`. |
| 6 | Pass: a background `sleep 6` got no note at launch; its notification prompt got `background job bb64nu1lx: 6.0s`. Background `sleep 3` and `sleep 4` that finished during a foreground `sleep 9` got `3.0s` and `4.0s`, delivered mid-turn without a turn report. |
| 7 | Pass: the foreground `Agent` call got no note. |
| 8 | Pass: the first prompt got none; the notification prompt got `previous turn: 1.9s` before the job note; a typed prompt after resume got `previous turn: 0.7s; user replied after 5.7s`; a prompt streamed in mid-turn was absorbed into the turn (`absorbed_mid_turn`) and got none. Durations come from `turn.complete`, the harness's own record. |
| 9 | Pass: after `--resume`, the transcript's earlier lines were byte-identical and the typed prompt got the report from kept state. A copy of a session with its kept-state rows (agent-wallclock's `pluginRow` entries) removed, resumed, got no report. |
| 10 | Pass: a subagent's `sleep 3` got `3.0s` in its own transcript only. A subagent's prompt raised no `prompt.submit` and got no turn report, even with a stored main-loop turn. |
| 11 | Not run: Code Mode, the only source of nested calls found, did not start. A headless run with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` listed no `REPL` tool, and an interactive run needs a confirmation saved in the user's global config, which these trials do not change. See [Code Mode](#code-mode) and [Gaps](#gaps). |
| 12 | Pass: a prompt sent 3 s into a 10 s turn without tool calls was held until the turn ended, then started the next turn and got `previous turn: 10s`; before the fix, the same setup got `previous turn: 7.7s; user replied after 0.0s`. A prompt sent 1.8 s after the next turn ended got `previous turn: 0.9s; user replied after 1.8s`. A prompt queued in the terminal was not run; see [Gaps](#gaps). |

Overhead: the debug log's `classic.PostToolUse settled in` times over 20 fast calls had a median of 0.8 ms and a maximum of 2.4 ms, worker hop included.

## Gaps

- Under the `sec-default` guard, Claude Code skips `classic.*` hooks of user-installed mods, so per-call notes and background launches stop; only the turn report remains (doc-stated, not run).
- Only background shells get job notes. Workflow and Monitor tasks also run in the background, without `backgroundTaskId`; whether their notifications show a duration is unverified.
- Calls start while the model's message still streams. A slow call that finishes before a later, long block of the same message has streamed sees a smaller batch and may lose its label (seen in one trial, not reproduced for a label).
- A batch lookup reads the API view back to the turn's last prompt without tool results, so in a long autonomous turn it may read many messages; its cost for slow calls is unmeasured.
- A rewind restores an earlier `lastTurn`, so the next reply delay counts from that turn's end.
- In Code Mode the adapter would annotate the nested calls and not the model's `REPL` call, the reverse of the contract, and would never mark a nested approval wait (doc-stated; see [Code Mode](#code-mode)). It is not changed until a trial shows the hook inputs of `REPL` and its nested calls.
- A prompt typed during a turn in the terminal raises `prompt.submit` at Enter with `e.turnId` and gets no report. If it is still queued when the turn ends and starts the next turn without raising `prompt.submit` again, it gets no report at all (unverified).
- `session.state` stays `busy` while a background agent runs. A prompt sent after the turn ended but during such a run counts as queued and loses its reply delay (doc-stated, not run).
- `session.state` reports the whole process: with several conversations open in one process, busy wins, while the flag belongs to one mod instance. Another conversation that is busy, or that ends a turn, can only take a reply delay away, never add a wrong one (doc-stated, not run).
- Whether the `sec-default` guard skips `session.state` is unknown. If it does, the flag never clears and every typed prompt after the first turn loses its reply delay.
- A plugin reload between a turn's end and a queued prompt resets the flag, so that prompt would get a reply delay of about `0.0s`.
