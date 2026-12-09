---
type: Project Topic
title: Codex adapter
description: Codex CLI's hook points, built-in timings, and the adapter's checklist results, researched and trialed on 0.174.0; read before changing the Codex adapter.
paths: ['adapters/codex/**']
---

# Codex adapter

**Coverage:** Background jobs and turn reports for user prompts (see [native adapters, trimmed per harness](../../decisions/native-adapters-not-paseo.md)). Tool calls are left to Codex's built-in timings.

Researched on Codex CLI 0.174.0 from the [hooks docs](https://developers.openai.com/codex/hooks), `openai/codex` at tag `rust-v0.174.0`, and trials with `codex exec` and `codex app-server` over stdio (as Paseo drives it).

## Mechanism

Plugins declare `command` hooks in `hooks/hooks.json` beside `.codex-plugin/plugin.json`. Each hook runs as `$SHELL -lc '<command>'` with `PLUGIN_ROOT` set. Stdin JSON includes `session_id`, `turn_id`, and `transcript_path` (the append-only rollout file).

- **Approval:** Plugin hooks do nothing until trusted in `/hooks`. Trust stores both the hook hash and the plugin's full content hash in `config.toml` under `[hooks.state]`, so any plugin file change marks hooks `modified` and requires re-approval (verified with `hooks/list`). `codex exec` silently skips unapproved hooks.
- **Tool placement:** Hooks cannot append to tool results (`decision: "block"` replaces them). `PostToolUse` `additionalContext` is stored as a developer message *after* the call and *before* its output—the closest position Codex allows (deviates from "directly after the result").
- **Turn report placement:** `UserPromptSubmit` `additionalContext` is stored as a developer message directly after the prompt.
- **Persistence:** Both note types live in the rollout. On resume, earlier rollout bytes stay identical and requests reuse the cached prefix.
- **Code mode:** Every model in the catalog fetched during trials ran in code mode (calling `exec_command` and `write_stdin` from JavaScript `exec` cells). Hooks still fire per inner call with `tool_name: "Bash"` for both.

### Which prompts fire `UserPromptSubmit`

| Prompt path | Fires `UserPromptSubmit`? | Notes |
|---|---|---|
| Terminal, `codex exec`, `app-server` `turn/start` (Paseo) | Yes | Starts a turn. |
| Steered mid-turn (`turn/steer`) | Yes | Carries the running turn's `turn_id`. |
| Terminal queue (`Tab`) | Yes | Sent via `turn/start` at turn end with `turn_trigger: "user"` (identical to an idle prompt). |
| App-server queue (`thread/queue/add`, `codex queue`) | Yes | Uses `turn_trigger: "queue"` both when held behind a turn and when added while idle. |
| Goal continuations, daemon recovery, parent↔subagent messages | No | Verified for `goal` and `spawn_agent` / `followup_task`; background completions start no turn either. |

- **Timing vs. rollout:** `UserPromptSubmit` fires *after* Codex writes the new turn's `task_started` and *before* it writes the prompt. A new turn therefore has no items in the rollout yet, whereas a steered prompt sees earlier items of that turn.
- **No queued-prompt marker:** Neither prompt queue marks held prompts in the hook input; only the gap between previous turn end and `task_started` differs (4–5 ms in trials).

## Background jobs

- **Launch:** `exec_command` returns a session ID (the job ID shown to the agent) when a command exceeds `yield_time_ms` (default 10 s, clamped to 0.25–30 s). Launching fires no `PostToolUse`.
- **Completion:** When a later `write_stdin` poll collects the exit, `PostToolUse` fires with the launching call's `exec-…` ID as `tool_use_id`.
- **Rollout records:** Codex writes an `item_completed` (`CommandExecution`) record with `process_id`, `duration`, and `started_at_ms` when the process ends or is released. Before a model step, changed pollable sessions appear in a `command_sessions` world-state record (commands finishing within `yield_time_ms` never appear there and already show `Wall time`).
- **Duration offset:** Recorded duration begins after process registration, running ~0.13 s short of wall time in trials (e.g. a background `sleep 12` records `11s`).

## Built-in timings

Codex already shows `Wall time` on `exec_command`, `write_stdin`, MCP tools, `apply_patch`, legacy shell, and code-mode `exec` cells / `wait` calls (`wall_time_seconds`). Tool search, collaboration, and subagent tools have no built-in timing and remain unannotated.

## Subagents

Tool hooks fire inside subagents with `agent_id` and `agent_type`, pointing `transcript_path` at the subagent's own rollout—so job notes stay isolated there (verified). Forked subagents start with a copy of the parent rollout.

## Implementation

Lives in `adapters/codex/` (`.codex-plugin/plugin.json`, `hooks/hooks.json`, `hooks/wallclock.py`), listed in `.agents/plugins/marketplace.json` (read by `codex plugin marketplace add hypnotox/agent-wallclock` ahead of `.claude-plugin/marketplace.json`). Both `UserPromptSubmit` and `PostToolUse` (`Bash`) run `python3 -I "$PLUGIN_ROOT/hooks/wallclock.py"` using only the standard library.

### Behavior

- **Stateless:** Reads everything directly from `transcript_path`—walking backwards in 64 KiB chunks (at most 8 MiB) and parsing only lines matching target record types or IDs.
- **Turn reports:** If an `item_completed` or `token_usage_record` already exists for the current `turn_id`, the prompt was steered and gets no report. Otherwise, the preceding turn-end record (`task_complete`, or `turn_aborted` after an interrupt) supplies `duration_ms`, and the reply delay spans from its timestamp to `task_started`. Prompts with `agent_id` omit reply delay (none fired the hook in trials). First prompts (no previous turn) get no report.
- **Background jobs:** On `Bash` `PostToolUse`, locates the `CommandExecution` item for `tool_use_id` (re-reading every 25 ms for up to 0.5 s if not flushed yet). Emits `background job <process_id>: <duration>` if a `command_sessions` record from the job's start onward listed that session and duration ≥ 2 s.

### Development and testing

- **Unit tests:** `python3 -m unittest` in `adapters/codex/` (`tests/test_wallclock.py`) verifies duration vectors and scrubbed trial rollouts (`tests/fixtures/`): first/typed/queued-idle prompts, interrupted turns, missing turn-end records, steering, jobs finishing idle/during poll/during another call, foreground commands, and delayed completion writes.
- **Install verification:** The README's marketplace install lines were verified on 2026-12-09 in a throwaway `CODEX_HOME`.

## Checklist results

- **Environment:** Codex CLI 0.174.0, 2026-12-09, model `gpt-6-luna` (low effort), Python 3.14 (unit tests also pass on 3.12 and 3.13). Isolated `CODEX_HOME`, local marketplace install, hooks trusted via `config/batchWrite`.
- **Session modes:** `codex app-server`, `codex exec` / `codex exec resume`, and terminal UI (`codex --no-daemon` over PTY).
- **Test tools:** `exec_command` (`sleep N`) with `yield_time_ms` 20000–30000 (foreground) or 1000 (background), plus `write_stdin` with empty input to collect.

| # | Status | Details |
|---|---|---|
| 1 | **Pass** | `echo fast` got no note. |
| 2–5, 10, 11 | **Does not arise** | This adapter does not annotate tool calls. |
| 6 | **Pass** | Background `sleep 12` and `sleep 15` got no launch note. `sleep 12` finishing during foreground `sleep 15` got `background job 93973: 11s`; `sleep 15` finishing while idle got `background job 69214: 14s`. Subagent background `sleep 12` got `background job 3816: 11s` in its own rollout only. |
| 7 | **Pass** | Foreground `sleep 4` (`Wall time 4.0 seconds`) and `sleep 8` (split into code-mode cell + `wait`) got no note. |
| 8 | **Pass** | First prompt got none. Typed prompts got `previous turn: 4.1s; user replied after 2.0s`, `22s` / `2.0s`, `3.1s` / `22s`, and post-interrupt `7.0s` / `3.0s`. Steered mid-turn prompt got none. Goal continuation fired no hook; next typed prompt reported it (`4.6s` / `40s`). Durations come from `task_complete` / `turn_aborted`. Background completions start no turn. |
| 9 | **Pass** | `thread/resume` got `previous turn: 0.8s; user replied after 12s` (21,632 / 24,006 input tokens cached); `codex exec resume` got `3.4s` / `4.7s` (21,504 / 27,174 cached). Earlier rollout bytes stayed identical. Deleted-state case does not arise separately (the rollout is the state). |
| 12 | **Deviation** | Prompts queued via terminal `Tab` (~8 s early) and `thread/queue/add` (~11 s early) got `previous turn: 13s; user replied after 0.0s` and `14s` / `0.0s` (see [Gaps](#gaps)). Idle `thread/queue/add` (6 s pause) and idle terminal prompt (22 s pause) kept accurate reply delays (`6.0s`, `22s`). |

### Approval and overhead

- **Approval gate:** Untrusted hooks produced no notes across two `codex exec` turns; trusting enabled notes immediately; reinstalling a changed plugin marked both hooks `modified` until re-trusted.
- **Tool overhead (20 fast `exec_command` calls with records present):** `hook/completed` median **15 ms** (14–17 ms); call-to-output median **44.5 ms** vs. **30.0–31.5 ms** without the adapter (~15 ms added per `Bash` call; other tools start no hook).
- **Prompt overhead (11 prompts):** `UserPromptSubmit` median **15 ms** (14–18 ms).

## Gaps

- **Automatic turns:** Goal continuations, daemon recovery, and subagent turns fire no `UserPromptSubmit` and get no turn report (the next user prompt still reports the automatic turn before it).
- **Unpolled / distant jobs:** Only polled jobs get notes, and jobs whose completion lies more than 8 MiB before the poll are missed.
- **0.13 s duration offset:** Codex's recorded duration starts after process registration, so notes can read one unit below the command's nominal length.
- **Early steer into automatic turn:** Steering into an automatic turn before its first model step finishes looks like a turn start and would emit a report (not run).
- **Queued-prompt reply delay (case 12):** Codex does not mark held prompts, so queued prompts report `user replied after 0.0s`. Filtering by short gap would falsely strip reply delays from fast human replies.
- **Unflushed `item_completed` poll cost:** A `Bash` `PostToolUse` without an `item_completed` record polls the rollout for 0.5 s (525 ms measured with a synthetic ID). Unverified whether legacy shell, direct tool mode, or polling a still-running job hits this wait.
- **Untrialed environments:** Legacy shell tool, direct (non-code) tool mode, `/compact` and `/review` turns (compaction recorded as a turn would be reported as previous turn), Guardian review threads, interactive `/hooks` UI (trials used `config/batchWrite`), Windows (no `commandWindows`), and non-local session stores (`transcript_path: null`).
