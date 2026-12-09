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
- **Turn start:** `PreInvocation` fires before every model call. `invocationNum` is 0 for a turn's first call, including a turn that a background task or subagent message starts. A prompt sent while a turn runs, with Alt+M in the TUI, joins the running turn without a new `invocationNum` 0. A prompt queued during a turn (Enter in the TUI, or a stream-json line) starts its own turn once the running one stops.
- **Turn end:** `Stop` fires whenever agy stops and waits. `fullyIdle` is false when it waits for background tasks or subagents.
- **Prompt origin:** the payload's `lastUserInput` stays at the last person's prompt and does not tell a repeated prompt apart. The transcript at `transcriptPath` does: it is current when the hooks run. A typed, `-p`, stream-json, or ACP prompt is a `USER_INPUT` step with source `USER_EXPLICIT`, already present at `invocationNum` 0. A background task's or subagent's message is a `SYSTEM` step written after that call's hooks, so the newest step is still the model's last response. Hook-injected steps have source `SYSTEM_SDK`.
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
- When a turn started and agy never reported its stop (it quit mid-turn), the next turn gets no report, because the turn before it has no known end.
- `tests/test_wallclock.py` (`python3 -m unittest` in `adapters/antigravity`) checks the duration vectors, the note text, the turn logic, and the hook against payloads and transcript snapshots recorded in the trials (`tests/fixtures/`), including running the script as agy does.

For development, install from a clone with `agy plugin install <clone>/adapters/antigravity`. The README's GitHub install line was verified on 2026-12-09 in a throwaway `HOME`.

## Checklist results

Antigravity CLI 1.5.27, 2026-12-09, model `gemini-4-neon-low`, with `HOME` set to a throwaway directory and the plugin installed by `agy plugin install` from the local path. Typed prompts went through the TUI; resumed turns through `agy --conversation=<id> --input-format stream-json --output-format stream-json -p=`. Test tools: `run_command` with `echo fast`, foreground `sleep 9` (`WaitMsBeforeAsync` 10000), and background `sleep 6` (`WaitMsBeforeAsync` 0). Results quote each note's entry.

| # | Result |
|---|---|
| 1 | Pass: `echo fast` got no note. |
| 7 | Pass: the background `sleep 6`, whose completion already shows `Duration: 6s`, got no job note; the turn it started got only the turn report. |
| 8 | Pass: the first prompt got none. The background completion started an automatic turn that got `previous turn: 11s`. A typed prompt then got `previous turn: 2.2s; user replied after 12s`, and the model quoted both notes verbatim. A prompt sent mid-turn with Alt+M joined the running turn and got none, while that turn's own prompt got its report. In the main conversation, subagent messages started turns that got `previous turn: 9.4s` and `previous turn: 6.1s`, without a reply delay; the subagent got none (see Gaps). Turn durations agreed with stream-json `result.duration_seconds` (cumulative per process, so later turns are differences): 1.859 s was reported as `previous turn: 1.8s`, and turns of 2.70 s and 2.81 s were measured as 2.653 s and 2.742 s. |
| 9 | Pass: after quitting the TUI, the resumed conversation's first prompt got `previous turn: 14s; user replied after 13s`. Steps 0–17 of the conversation database, including three earlier notes, had identical rows before and after the resume, and so did the transcript. With the state file deleted, the first prompt after a resume got none, and the next got `previous turn: 2.7s`. |

Cases 2–6 and 10 cover tool calls and background jobs, which this adapter does not annotate.

Overhead: run as agy runs it (`sh -c "python3 -I ./wallclock.py"`, payload on stdin), the median over 20 runs was 17.7 ms for a follow-up model call, 17.9 ms for a turn start that reads the transcript, and 19.7 ms for `Stop`; a bare `python3 -I` took 9.5 ms. Every model call pays one run.

## Gaps

- A `Stop` hook of another plugin that keeps the agent going starts a new turn for this adapter, which reports the stopped part as the previous turn; agy did not wait in between.
- Whether `Stop` fires when the user cancels a turn (`USER_CANCELED`) is unverified. If it does not, the next turn gets no report.
- Timer wake-ups and harness prompts with source `USER_IMPLICIT` are assumed to be automatic; neither was trialed.
- A prompt queued during a turn gets a reply delay measured from that turn's end, though the person sent it earlier.
- State files are never deleted; each conversation leaves one small file.
- In case 8 the subagent's own conversation got no report. Either it ran only one turn, or `Stop` does not fire in subagent conversations; in the latter case no later subagent turn gets a report. The trial logs are gone, so this is unsettled.
