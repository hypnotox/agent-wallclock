---
type: Project Topic
title: Antigravity adapter
description: Antigravity CLI (agy) hook points for the turn report, how the adapter uses them, and its checklist results on 1.5.27; read before changing the Antigravity adapter.
paths: ['adapters/antigravity/**']
---

# Antigravity adapter

Researched on the `agy` CLI 1.5.26 and trialed on 1.5.27, from the bundled docs (`~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md` and `plugins.md`), the [hooks docs](https://antigravity.google/docs/hooks.md), and sessions in a throwaway `HOME` with probe hooks that logged every payload. `agy` is a Go program, not Gemini CLI; Gemini CLI's hooks do not apply. Forum reports say hooks do not fire in the Antigravity IDE.

Coverage: the turn report only, as the [adapter decision](../../decisions/native-adapters-not-paseo.md) explains.

## Mechanism

Hooks are `command` subprocesses defined in a plugin's `hooks.json` at the plugin root, next to `plugin.json`, and installed with `agy plugin install`. They run in the plugin folder with `PLUGIN_ROOT` and `PLUGIN_DATA` (the plugin's data directory, `~/.gemini/antigravity-cli/plugin_data/<plugin>`) in the environment. Output with an unknown top-level key is discarded.

- **Do not register PreToolUse.** It must return a permission `decision`; printing `{}` denied every call in trials.
- **No UserPromptSubmit.** The binary has one, but only for Agent Plugins 1.1.0 portable hooks; `agy plugin validate` ignores it in a native `hooks.json`.
- **Turn start:** `PreInvocation` fires before every model call. `invocationNum` is 0 for a turn's first call, including a turn that a background task or subagent message starts. A prompt sent while a turn runs, with Alt+M in the TUI, joins the running turn without a new `invocationNum` 0. A prompt queued during a turn (Enter in the TUI, or a stream-json line, which agy reads at once) starts its own turn once the running one stops. The TUI joins all messages queued during one turn with newlines into one prompt. Its `USER_INPUT` step, including the local time in it, is written when that turn starts, so the transcript does not show when the person sent it.
- **Turn end:** `Stop` fires whenever agy stops and waits, in subagent conversations too. `fullyIdle` is false when it waits for background tasks or subagents.
- **Prompt origin:** the payload's `lastUserInput` stays at the last person's prompt and does not tell a repeated prompt apart. The transcript at `transcriptPath` does: it is current when the hooks run. A typed, `-p`, stream-json, or ACP prompt is a `USER_INPUT` step with source `USER_EXPLICIT`, already present at `invocationNum` 0. A background task's or subagent's message is a `SYSTEM` step written after that call's hooks, so the newest step is still the model's last response. Hook-injected steps have source `SYSTEM_SDK`.
- **Prompt history:** when the person presses Enter, the TUI appends `{display, timestamp, conversationId, workspace}` to `~/.gemini/antigravity-cli/history.jsonl`, for a queued message too; `timestamp` is in milliseconds. A conversation's first prompt is also written once without `conversationId`, and slash commands carry `"type": "slash_command"`. stream-json prompts add no entry; `-p` and ACP prompts were not checked.
- **Subagents:** a subagent has its own `conversationId`; its `rootConversationId` names the main conversation. There is no `parentConversationId` in the payload.
- **Injection:** `PreInvocation` returns `{"injectSteps": [{"systemMessage": {"systemMessage": text}}]}`. agy stores the step at once, after the prompt and before any background completion message, and wraps it for the model in a fixed text of about 40 words: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. … The following system message was injected by a PreInvocation hook:` before the note and `</SYSTEM_MESSAGE>` after it. Later hooks of the same event already see the step in the transcript.
- **Persistence:** injected steps live in the conversation database (`~/.gemini/antigravity-cli/conversations/<id>.db`, table `steps`) and are replayed unchanged on resume.

## Built-in timings

Every user message carries the current local time; the turn report still adds the previous turn's duration, which the model cannot derive from it. Background task completions carry `Duration: Ns`.

## Implementation

The plugin lives in `adapters/antigravity/`: `plugin.json`, `hooks.json`, and one script, `wallclock.py`, run as `python3 -I ./wallclock.py` for `PreInvocation` and `Stop`. It uses only the standard library and avoids slow imports such as `dataclasses`, because it runs before every model call.

- `PreInvocation` with `invocationNum` 0 starts a turn: it records the start and injects the report of the turn before. Other `PreInvocation` calls print `{}`.
- `Stop` ends the running turn and stores `{durationMs, endedAt}`.
- State is one JSON file per conversation in `$PLUGIN_DATA/conversations/`, so the report survives a restart and resume. Without `PLUGIN_DATA`, as for a plugin that was copied instead of installed, the hook does nothing.
- A prompt counts as sent by a person when the transcript's steps since the model's last response include a `USER_EXPLICIT` `USER_INPUT` step, read backwards from the end of the file. Every other prompt, any prompt in a subagent (`rootConversationId` differs from `conversationId`), and a prompt whose transcript cannot be read is automatic and gets no reply delay.
- A person's prompt that was sent before the previous turn ended was queued and gets no reply delay. The send time comes from the prompt history: the newest run of the conversation's entries whose texts, joined with newlines, equal the prompt's `USER_REQUEST` text, scanning at most 200 lines back. The history lies two directories above `PLUGIN_DATA`. The state keeps the newest entry that started a turn (`historyUsedUntil`), so an entry starts at most one turn and the same text sent again outside the TUI is not mistaken for it. A prompt with no matching entry keeps the reply delay.
- When a turn started and agy never reported its stop (it quit mid-turn), the next turn gets no report, because the turn before it has no known end.
- `tests/test_wallclock.py` (`python3 -m unittest` in `adapters/antigravity`) checks the duration vectors, the note text, the turn logic, and the hook against payloads and transcript snapshots recorded in the trials (`tests/fixtures/`), including queued TUI prompts, single and merged, and running the script as agy does.

For development, install from a clone with `agy plugin install <clone>/adapters/antigravity`. The README's GitHub install line was verified on 2026-12-09 in a throwaway `HOME`.

## Checklist results

Antigravity CLI 1.5.27, 2026-12-09, model `gemini-4-neon-low`, with `HOME` set to a throwaway directory and the plugin installed by `agy plugin install` from the local path. Typed prompts went through the TUI; resumed turns through `agy --conversation=<id> --input-format stream-json --output-format stream-json -p=`. Test tools: `run_command` with `echo fast`, foreground `sleep 9` (`WaitMsBeforeAsync` 10000), and background `sleep 6` (`WaitMsBeforeAsync` 0). Results quote each note's entry.

| # | Result |
|---|---|
| 1 | Pass: `echo fast` got no note. |
| 2–6, 10, 11 | Does not arise: this adapter annotates no tool calls or background jobs. |
| 7 | Pass: the background `sleep 6`, whose completion already shows `Duration: 6s`, got no job note; the turn it started got only the turn report. |
| 8 | Pass: the first prompt got none. The background completion started an automatic turn that got `previous turn: 11s`. A typed prompt then got `previous turn: 2.2s; user replied after 12s`, and the model quoted both notes verbatim. A prompt sent mid-turn with Alt+M joined the running turn and got none, while that turn's own prompt got its report. In the main conversation, subagent messages started turns that got `previous turn: 9.4s` and `previous turn: 6.1s`, without a reply delay. A subagent that its parent messaged twice ran two turns, `Stop` fired after each, and its second turn got `previous turn: 6.7s`. Turn durations agreed with stream-json `result.duration_seconds` (cumulative per process, so later turns are differences): 1.859 s was reported as `previous turn: 1.8s`, and turns of 2.70 s and 2.81 s were measured as 2.653 s and 2.742 s. |
| 9 | Pass: after quitting the TUI, the resumed conversation's first prompt got `previous turn: 14s; user replied after 13s`. Steps 0–17 of the conversation database, including three earlier notes, had identical rows before and after the resume, and so did the transcript. With the state file deleted, the first prompt after a resume got none, and the next got `previous turn: 2.7s`. |
| 12 | Deviation (see [Gaps](#gaps)): in the TUI, with `--dangerously-skip-permissions`, a prompt typed while a `sleep 10` turn ran was queued and got `previous turn: 17s`. Two prompts queued during one turn ran as one prompt and got `previous turn: 23s`. Prompts typed when idle, before and after, got `previous turn: 6.5s; user replied after 3.1s` and `previous turn: 3.5s; user replied after 4.1s`, and the model quoted all notes verbatim. A stream-json line written 2 s into a turn, which agy had already read from the pipe, got `previous turn: 16s; user replied after 0.0s`. |

Overhead: run as agy runs it (`sh -c "python3 -I ./wallclock.py"`, payload on stdin), the median over 20 runs was 17.7 ms for a follow-up model call, 17.9 ms for a turn start that reads the transcript, and 19.7 ms for `Stop`; a bare `python3 -I` took 9.5 ms. Every model call pays one run. Reading the prompt history at a queued turn start added no measurable time: 18.3 ms against 17.6 ms before the change, in a run where `Stop`, which does not read it, also rose by 1 ms.

## Gaps

- A `Stop` hook of another plugin that keeps the agent going starts a new turn for this adapter, which reports the stopped part as the previous turn; agy did not wait in between.
- Whether `Stop` fires when the user cancels a turn (`USER_CANCELED`) is unverified. If it does not, the next turn gets no report.
- Timer wake-ups and harness prompts with source `USER_IMPLICIT` are assumed to be automatic; neither was trialed.
- A prompt queued through stream-json gets a reply delay measured from the end of the turn it waited for, though it was sent earlier: agy records no send time for it. Prompts queued in the TUI are handled; ACP was not trialed. Whether a queued TUI message edited before it runs still matches its history entry is unverified; if not, it keeps the reply delay.
- State files are never deleted; each conversation leaves one small file.
