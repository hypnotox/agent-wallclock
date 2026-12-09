---
type: Project Topic
title: Codex adapter
description: Codex CLI's hook points, built-in timings, and the adapter's checklist results, researched and trialed on 0.174.0; read before changing the Codex adapter.
paths: ['adapters/codex/**']
---

# Codex adapter

Researched on Codex CLI 0.174.0 from the [hooks docs](https://developers.openai.com/codex/hooks), the `openai/codex` source at tag `rust-v0.174.0`, and trials with `codex exec` and with `codex app-server` driven over stdio, the way Paseo drives it.

Coverage: background jobs and the turn report, as the [adapter decision](../../decisions/native-adapters-not-paseo.md) explains. Tool calls are left to Codex's built-in timings.

## Mechanism

Hooks are configured in `hooks.json` (user, project, or a plugin's `hooks/hooks.json` next to `.codex-plugin/plugin.json`). A `command` hook runs as `$SHELL -lc '<command>'` per event, with `PLUGIN_ROOT` set to the installed plugin's directory. The hook input carries `session_id`, `turn_id`, and `transcript_path`, the session's rollout file, which Codex appends to as the session runs.

- **Approval:** plugin hooks stay inactive until approved in `/hooks`. Approval stores the hook's hash and the plugin's content hash in `config.toml` under `[hooks.state]`; any change to any file in the plugin marks its hooks `modified`, so every update needs a new approval (verified with `hooks/list`). `codex exec` skips unapproved hooks without a warning.
- **Placement:** a hook cannot append to a tool result (`decision: "block"` replaces it). PostToolUse `additionalContext` becomes a developer message stored after the call and before its output. That is the closest place the harness allows; it deviates from "directly after the result".
- **Turn report:** UserPromptSubmit `additionalContext` is stored as a developer message right after the prompt.
- **Persistence:** both kinds of note are stored in the rollout. After a resume the rollout's earlier bytes were identical and the next request reused the cached prefix.
- **Code mode:** every model in the catalog Codex fetched in the trials runs in code mode: the model calls `exec_command` and `write_stdin` from JavaScript cells of the `exec` tool. Hooks still fire per inner call, with `tool_name` `Bash` for both.

### Which prompts fire UserPromptSubmit

The hook fires for prompts that are user input: the first prompt of a turn sent from the terminal, `codex exec`, an app-server client's `turn/start` (Paseo), or either prompt queue, and a prompt steered into a running turn (`turn/steer`), which carries the running turn's `turn_id`. All of these come from a person. Trials covered all of these paths.

Codex has two prompt queues, and neither tells a hook whether it held the prompt behind a running turn:

- The terminal keeps a prompt queued with Tab during a turn and sends it with `turn/start` when the turn ends. Its `task_started` has `turn_trigger` `user`, like a prompt typed while idle.
- The app-server's queue (`thread/queue/add`, an experimental method, which `codex queue` also uses) starts its first prompt with `turn_trigger` `queue` when a turn ends, and after an interrupt only on `thread/queue/start` (from the source). A prompt added while the thread is idle starts at once, with the same trigger.

The hook input has the same fields in every case. Only timing differs: in the trials a held prompt's turn started 4–5 ms after the previous turn ended.

Automatic turns start with other input and fire no UserPromptSubmit: goal continuations (`turn_trigger` `goal`, verified), recovery after a daemon restart (`daemon_recovery`), and messages between a parent agent and its subagent (verified with `spawn_agent` and `followup_task`). A background command's end starts no turn; the agent sees it only when it polls.

UserPromptSubmit runs after Codex records the new turn's `task_started` and before it records the prompt. So a prompt that starts a turn finds no items of its turn in the rollout yet, while a steered prompt finds the turn's earlier items.

## Background jobs

`exec_command` returns a session ID when the command outlasts its yield window (`yield_time_ms`, default 10 s, clamped to 0.25–30 s). That session ID is what the agent sees as the job's ID. Launching fires no PostToolUse. When a later `write_stdin` poll sees the exit, PostToolUse fires with the launching call's id (`exec-…`) as `tool_use_id`.

Codex records the command's end as an `item_completed` record of type `CommandExecution` with `process_id` (the session ID), `duration`, and `started_at_ms`, written when the process ends, or after the poll that saw the exit releases the process. Before a model step, when the sessions the agent can poll have changed, Codex records a `command_sessions` world-state record: a session appears as running, or as exited and uncollected, and is removed once collected. A command that ends within its yield window is never listed, and its result already shows `Wall time`.

The recorded duration starts once the process is running and registered, so it ran about 0.13 s short of the `sleep` length in every trial: a background `sleep 12` shows as `11s`.

## Built-in timings

The model already sees `Wall time` on `exec_command` and `write_stdin`, MCP tools, `apply_patch`, the legacy shell tool, and code-mode `exec` cells and `wait` calls; code-mode results also carry `wall_time_seconds`. Tool search, collaboration, and subagent tools have no built-in timing and stay unannotated.

## Subagents

Tool hooks fire inside subagents with `agent_id` and `agent_type`, and `transcript_path` points to the subagent's own rollout, so a subagent's job notes land only there (verified). A forked subagent's rollout starts with a copy of the parent's history.

## Implementation

The plugin lives in `adapters/codex/`: `.codex-plugin/plugin.json`, `hooks/hooks.json`, and one script, `hooks/wallclock.py`, run as `python3 -I "$PLUGIN_ROOT/hooks/wallclock.py"` (standard library only) for UserPromptSubmit and for PostToolUse with the matcher `Bash`. It keeps no state of its own: everything comes from the rollout. The repository's `.agents/plugins/marketplace.json` lists it, which `codex plugin marketplace add hypnotox/agent-wallclock` reads in preference to `.claude-plugin/marketplace.json`; the README's install lines were verified on 2026-12-09 in a throwaway `CODEX_HOME`.

- The script reads the rollout backwards from its end in 64 KiB chunks and parses only lines that contain the record types or ids it looks for, at most 8 MiB back.
- **Turn report:** walking back from the end, an `item_completed` or `token_usage_record` of the prompt's own turn means the prompt was steered into a running turn, and it gets no report. Otherwise the record before the turn's `task_started` that ended a turn (`task_complete`, or `turn_aborted` for an interrupt) gives the previous turn's `duration_ms`. The reply delay runs from that record's timestamp to the new turn's `task_started`. A prompt with `agent_id` would come from a parent agent and gets no reply delay; no such prompt fired the hook in trials. No previous turn, as for a session's first prompt, means no report.
- **Background jobs:** for a `Bash` PostToolUse, the script finds the `CommandExecution` item with the hook's `tool_use_id`. It reports `background job <process_id>: <duration>` when a `command_sessions` record from the job's start onwards lists that session and the duration is 2 s or more. If the item is not recorded yet, it re-reads every 25 ms for up to 0.5 s.
- `tests/test_wallclock.py` (`python3 -m unittest` in `adapters/codex`) checks the contract's duration vectors and the decisions against rollouts recorded in the trials below (`tests/fixtures/`, cut at the moment the hook ran and scrubbed): first prompt, typed prompt, prompt added to the app-server's queue while idle, interrupted turn, a previous turn whose end record is missing, steering, jobs ended while idle, during a poll, and during another call, a foreground command, and a completion recorded after the hook started.

## Checklist results

Codex CLI 0.174.0, 2026-12-09, model `gpt-6-luna` at low effort, Python 3.14 (the tests also pass on 3.12 and 3.13). The plugin was installed from a local marketplace into an isolated `CODEX_HOME` with `codex plugin marketplace add <dir>` and `codex plugin add agent-wallclock@agent-wallclock`, and its hooks were trusted through `config/batchWrite`, as `/hooks` does. Sessions ran through `codex app-server` (`thread/start`, `turn/start`, `turn/steer`, `turn/interrupt`, `thread/goal/set`, `thread/resume`, `thread/queue/add`), `codex exec` / `codex exec resume`, and the terminal UI (`codex --no-daemon`) driven through a pseudo-terminal. Test tools: `exec_command` running `sleep N` with `yield_time_ms` 20000–30000 for foreground calls, and with `yield_time_ms` 1000 to send it to the background; `write_stdin` with empty input to collect it. Cases 2–5, 10, and 11 cover tool calls, which this adapter does not annotate.

| # | Result |
|---|---|
| 1 | Pass: `echo fast` got no note. |
| 6 | Pass: background `sleep 12` and `sleep 15` got no note at launch. The `sleep 12` ended during a foreground `sleep 15` of the same turn; the poll after it got `background job 93973: 11s`. The `sleep 15` ended while the session was idle; the poll in the next turn got `background job 69214: 14s`. In an earlier session with the same decision code, a subagent's background `sleep 12` got `background job 3816: 11s` in its own rollout only. |
| 7 | Pass: foreground `sleep 4` (`Wall time 4.0 seconds`) and `sleep 8`, which code mode split into a cell and a `wait`, got no note. |
| 8 | Pass: the first prompt got none. Typed prompts got `previous turn: 4.1s; user replied after 2.0s`, `previous turn: 22s; user replied after 2.0s`, and, after a 22 s pause, `previous turn: 3.1s; user replied after 22s`; after an interrupt, `previous turn: 7.0s; user replied after 3.0s`. A prompt steered in mid-turn got none. A goal continuation, Codex's automatic turn, fired no hook and got no report; the typed prompt after it got `previous turn: 4.6s; user replied after 40s`. Each duration is the `duration_ms` of the harness's own `task_complete` or `turn_aborted` record. Background completions start no turn in Codex, so the automatic-prompt case after a completion does not arise. |
| 9 | Pass: after quitting the app-server and resuming with `thread/resume`, the first typed prompt got `previous turn: 0.8s; user replied after 12s`, and the request read 21632 of 24006 input tokens from the cache. A following `codex exec resume` of the same session got `previous turn: 3.4s; user replied after 4.7s` (21504 of 27174 cached). Both times the rollout's earlier bytes, notes included, were identical. The deleted-state case does not arise separately: the adapter's state is the rollout itself. |
| 12 | Deviation (see [Gaps](#gaps)): a prompt queued with Tab in the terminal about 8 s before the turn ended got `previous turn: 13s; user replied after 0.0s`, and one added with `thread/queue/add` about 11 s before the turn ended got `previous turn: 14s; user replied after 0.0s`. A prompt added with `thread/queue/add` 6 s after a turn ended started at once and correctly got `previous turn: 5.2s; user replied after 6.0s`; a prompt typed in the terminal after a 22 s pause got `previous turn: 1.8s; user replied after 22s`. |

Approval: before trust, two `codex exec` turns got no notes; after trust, the next prompt got its report. Reinstalling the changed plugin turned both hooks `modified` until trusted again.

Overhead, over 20 fast `exec_command` calls in one turn, all with their completion recorded before the hook ran: Codex's own `hook/completed` times for the PostToolUse hook had a median of 15 ms (14–17 ms). The time from each call to its output had a median of 44.5 ms with the adapter and 30.0 and 31.5 ms in two runs without it, so the adapter adds about 15 ms per `Bash` call; other tools start no hook. Each prompt adds one UserPromptSubmit run, median 15 ms (14–18 ms over 11 prompts).

## Gaps

- Automatic turns (goal continuations, daemon recovery, a subagent's turns) fire no UserPromptSubmit, so they get no turn report. The next prompt from a person still reports the automatic turn before it.
- Only jobs the agent polls get a note; Codex does not tell the agent when a job ends. A job whose end was recorded more than 8 MiB before the poll gets no note.
- The recorded duration runs about 0.13 s short of the process's life, so a note can show one unit less than the command's nominal length.
- A prompt steered into an automatic turn before that turn's first model step completes looks like a turn start and would get a report (not run).
- Not run: the legacy shell tool and direct (non-code) tool mode, `/compact` and `/review` turns (a compaction recorded as a turn would be reported as the previous turn), Guardian review threads, Windows (no `commandWindows` command), and threads in a non-local store, where `transcript_path` is null and the adapter adds nothing.
- The approval in `/hooks` itself was not run in the terminal UI; trials wrote the same `[hooks.state]` entries through the app-server.
- A `Bash` PostToolUse whose call has no `item_completed` record yet polls the rollout for 0.5 s before giving up (525 ms measured with a synthetic ID). The trialed calls all had the record, so the 15 ms overhead is measured only for them; whether the legacy shell tool, direct tool mode, or a poll of a still-running job hits the wait is not run.
- A prompt queued during a turn gets a reply delay measured from that turn's end to the moment Codex started it, `0.0s` in the trials, though the person wrote it earlier (checklist case 12). Codex marks no held prompt (see [Which prompts fire UserPromptSubmit](#which-prompts-fire-userpromptsubmit)), and telling one apart by the short gap would also drop the reply delay from prompts sent just after a turn ended.
