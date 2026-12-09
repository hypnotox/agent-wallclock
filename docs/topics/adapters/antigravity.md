---
type: Project Topic
title: Antigravity adapter
description: Antigravity CLI (agy) hook points for the turn report, how the adapter uses them, and its checklist results on 1.5.27; read before changing the Antigravity adapter.
paths: ['adapters/antigravity/**']
---

# Antigravity adapter

**Coverage:** Turn report only (see [native adapters, trimmed per harness](../../decisions/native-adapters-not-paseo.md)).

Researched on `agy` CLI 1.5.26 and trialed on 1.5.27 from the bundled docs (`~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md` and `plugins.md`), the [hooks docs](https://antigravity.google/docs/hooks.md), and throwaway-`HOME` probe sessions. `agy` is a Go binary, not Gemini CLI; Gemini CLI hooks do not apply. Forum reports indicate hooks do not fire in the Antigravity IDE.

## Mechanism

Plugins define `command` hooks in `hooks.json` beside `plugin.json` and install via `agy plugin install`. Hooks run in the plugin directory with `PLUGIN_ROOT` and `PLUGIN_DATA` (`~/.gemini/antigravity-cli/plugin_data/<plugin>`) set. Any output containing an unknown top-level key is discarded.

### Hooks and lifecycle

- **Do not register `PreToolUse`:** It must return a permission `decision`; returning `{}` denied every tool call in trials.
- **No native `UserPromptSubmit`:** Exists in the binary only for Agent Plugins 1.1.0 portable hooks; `agy plugin validate` ignores it in a native `hooks.json`.
- **Turn start (`PreInvocation`):** Fires before every model call; `invocationNum: 0` marks a turn's first call (including background-task and subagent wake-ups).
  - *Mid-turn steering (`Alt+M` in the TUI):* Joins the running turn without a new `invocationNum: 0`.
  - *Queued prompts (TUI `Enter` or a `stream-json` line):* Start a new turn once the running turn stops. The TUI joins multiple prompts queued during one turn with newlines. Its `USER_INPUT` step (and local timestamp) is written when that turn starts, not when the user pressed Enter.
- **Turn end (`Stop`):** Fires whenever `agy` stops and waits, including in subagent conversations. `fullyIdle` is `false` while waiting on background tasks or subagents.
- **Subagents:** Each subagent has its own `conversationId` while `rootConversationId` points to the main conversation (there is no `parentConversationId` field).

### Prompt origin and history

- **Transcript (`transcriptPath`):** Always current when hooks run (unlike `lastUserInput`, which retains the previous user prompt and cannot distinguish repeats).
  - User prompts (TUI, `-p`, `stream-json`, ACP) appear as a `USER_INPUT` step with source `USER_EXPLICIT` already present at `invocationNum: 0`.
  - Background-task and subagent wake-ups write a `SYSTEM` step *after* that call's hooks, so the newest step is still the model's last response.
  - Hook-injected steps carry source `SYSTEM_SDK`.
- **TUI prompt history (`~/.gemini/antigravity-cli/history.jsonl`):** Appends `{display, timestamp, conversationId, workspace}` (ms `timestamp`) when the user presses Enter, including for queued prompts. A conversation's first prompt is also written once without `conversationId`, and slash commands carry `"type": "slash_command"`. `stream-json` adds no entry; `-p` and ACP were not checked.

### Injection and persistence

- **Injection:** `PreInvocation` returns `{"injectSteps": [{"systemMessage": {"systemMessage": text}}]}`. `agy` stores the step immediately—after the prompt and before any background completion message—and wraps it for the model in a fixed ~40-word `<SYSTEM_MESSAGE>` block. Subsequent hooks on the same event already see it in the transcript.
- **Persistence:** Injected steps live in `~/.gemini/antigravity-cli/conversations/<id>.db` (`steps` table) and replay unchanged on resume.

## Built-in timings

- User messages carry the current local time, but not the previous turn's duration (which the turn report adds).
- Background task completions already show `Duration: Ns`.

## Implementation

Lives in `adapters/antigravity/` (`plugin.json`, `hooks.json`, `wallclock.py`). Both `PreInvocation` and `Stop` run `python3 -I ./wallclock.py`, using only the standard library and avoiding slow imports like `dataclasses` because it runs before every model call.

### Behavior

- **`PreInvocation`:** On `invocationNum: 0`, records turn start and injects the previous turn's report. All other invocations print `{}`.
- **`Stop`:** Records `{durationMs, endedAt}` for the finished turn. If `agy` quit mid-turn without firing `Stop`, the next turn gets no report.
- **State:** One JSON file per conversation in `$PLUGIN_DATA/conversations/` (survives restarts/resumes). Without `PLUGIN_DATA` (e.g. a manually copied plugin), the hook is a no-op.
- **User vs. automatic prompts:** Scans the transcript backwards from the end; a `USER_EXPLICIT` `USER_INPUT` step after the model's last response counts as user-sent. Everything else—including subagent turns (`rootConversationId != conversationId`) and unreadable transcripts—is treated as automatic (no reply delay).
- **Queued TUI prompt detection:** Looks two directories above `PLUGIN_DATA` for `history.jsonl` and scans up to 200 lines back for the newest run of the conversation's entries whose newline-joined texts match the prompt's `USER_REQUEST` text. If sent before the previous turn ended, the reply delay is omitted. State tracks `historyUsedUntil` so an entry matches at most one turn (preventing false matches on repeated text sent outside the TUI). Prompts with no matching history entry keep the reply delay.

### Development and testing

- **Unit tests:** `python3 -m unittest` in `adapters/antigravity/` (`tests/test_wallclock.py`) verifies duration vectors, note formatting, turn logic, and recorded trial payloads/transcripts (`tests/fixtures/`), including single and merged queued TUI prompts and subprocess execution.
- **Validation:** `agy plugin validate adapters/antigravity`.
- **Local install:** `agy plugin install <clone>/adapters/antigravity`. The README's GitHub install command was verified on 2026-12-09 in a throwaway `HOME`.

## Checklist results

- **Environment:** Antigravity CLI 1.5.27, 2026-12-09, model `gemini-4-neon-low`, throwaway `HOME`, local `agy plugin install`.
- **Session modes:** TUI for typed/queued prompts; `agy --conversation=<id> --input-format stream-json --output-format stream-json -p=` for resumed turns.
- **Test tools:** `run_command` with `echo fast`, foreground `sleep 9` (`WaitMsBeforeAsync: 10000`), and background `sleep 6` (`WaitMsBeforeAsync: 0`).

| # | Status | Details |
|---|---|---|
| 1 | **Pass** | `echo fast` got no note. |
| 2–6, 10, 11 | **Does not arise** | This adapter annotates no tool calls or background jobs. |
| 7 | **Pass** | Background `sleep 6` (built-in `Duration: 6s`) got no job note; its turn got only the turn report. |
| 8 | **Pass** | First prompt got none. Background completion got `previous turn: 11s`; typed prompt got `previous turn: 2.2s; user replied after 12s` (both quoted verbatim). Mid-turn `Alt+M` prompt got none. Subagent messages in main got `previous turn: 9.4s` and `6.1s` (no reply delay); subagent's second turn got `previous turn: 6.7s`. Durations agreed with `stream-json` `result.duration_seconds` (cumulative per process: `1.859s` → `1.8s`; `2.70s` / `2.81s` measured as `2.653s` / `2.742s`). |
| 9 | **Pass** | After quitting TUI and resuming, first prompt got `previous turn: 14s; user replied after 13s`; DB steps 0–17 (including 3 earlier notes) and transcript were byte-identical. With state deleted, first resumed prompt got none and the next got `previous turn: 2.7s`. |
| 12 | **Deviation** | TUI (`--dangerously-skip-permissions`): single queued prompt during `sleep 10` got `previous turn: 17s`; two queued prompts merged and got `previous turn: 23s`; idle prompts before/after kept reply delays (`3.1s`, `4.1s`); all quoted verbatim. A `stream-json` prompt queued 2 s into a turn got `previous turn: 16s; user replied after 0.0s` (see [Gaps](#gaps)). |

### Overhead

Measured via `sh -c "python3 -I ./wallclock.py"` with payload on stdin (median over 20 runs; bare `python3 -I` took **9.5 ms**). Every model call runs the hook once:

- **Follow-up model call:** 17.7 ms
- **Turn start (reads transcript):** 17.9 ms (18.3 ms with prompt-history lookup vs. 17.6 ms baseline, within run-to-run noise)
- **`Stop`:** 19.7 ms

## Gaps

- **Continuing `Stop` hooks:** If another plugin's `Stop` hook keeps the agent going, this adapter treats the next call as a new turn and reports the stopped segment as the previous turn.
- **Canceled turns (`USER_CANCELED`):** Unverified whether `Stop` fires on user cancellation; if not, the next turn gets no report.
- **Untrialed automatic sources:** Timer wake-ups and `USER_IMPLICIT` prompts are assumed automatic but not trialed.
- **Queued `stream-json` / ACP / edited TUI prompts:** `agy` records no send time for `stream-json` prompts, so queued ones show a reply delay from turn end (checklist case 12). ACP was not trialed. Unverified whether editing a queued TUI prompt before it runs breaks history matching (if so, it keeps the reply delay).
- **State cleanup:** Conversation state files in `$PLUGIN_DATA/conversations/` are never deleted (one small file per conversation).
