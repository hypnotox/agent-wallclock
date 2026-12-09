---
type: Project Topic
title: Claude Code adapter
description: Claude Code's hook points for timing annotations, researched and trialed on 2.1.339; read before changing the Claude Code adapter.
paths: ['adapters/claude-code/**']
---

# Claude Code adapter

**Coverage:** Tool calls (separate note), background jobs, and turn reports.

Researched on Claude Code 2.1.339 from the [hooks docs](https://code.claude.com/docs/en/hooks), [mod events docs](https://code.claude.com/docs/en/plugins/mods/events.md), built-in plugin-authoring mod types, and headless `claude -p --plugin-dir` probe sessions.

## Mechanism

Ships as an in-process mod (`hooks/hooks.json` with `{"modules": ["./register.ts"]}`), so no subprocess starts per call. Streaming events such as `turn.step` use async generator hooks (`yield* next(e)`).

### Tool timing routes

| Route | How it works | Trade-offs |
|---|---|---|
| `classic.PostToolUse` / `classic.PostToolUseFailure` | Reads harness `duration_ms` (excludes permission prompts and `PreToolUse` hooks) and returns `{ ...r, additionalContext: [text] }` (verified). | Skipped under `sec-default` guard (managed settings or Team/Enterprise login). |
| `tool.run` | Wraps tool execution around `next(e)` (same exclusion) and adds `{ ...result, context: [text] }` (verified to preserve side outputs like Skill text). | Any matching `tool.run` hook disables backgrounding for web fetch/search, live output on served calls, and Code Mode waits for stopped results. |

The adapter uses `classic.PostToolUse` and `classic.PostToolUseFailure`.

### Placement, batches, turns, and persistence

- **Tool placement:** Both routes store notes as `hook_additional_context` attachments sent as system messages after tool results (prefixed `PostToolUse:<tool> hook additional context:` or `tool.call hook additional context:`). Parallel calls arrive in completion order and therefore require labels.
- **Batch position:** `turn.step` sees `toolUses` in call order (resolving before calls ≥ 1 s finish in trials); alternatively, `$.session.messages({ as: 'api', last: 20 })` keeps each model message whole (the transcript view splits parallel calls into separate rows).
- **Turn reports:** `turn.start` and `turn.complete` (with `durationMs`) bound every turn, including automatic ones. `prompt.submit` adds stored `context` entries sent after the prompt.
  - `e.origin.kind` identifies the source (`composer` terminal, `bridge` Remote Control, `sdk` for `claude -p` / SDK hosts, `task-notification` background completions).
  - `e.turnId` is set when a prompt joins a running turn.
- **Queued prompts:** Over `stream-json` (`claude -p`, SDK hosts), a prompt sent during a turn waits without firing `prompt.submit`. At a tool boundary it fires with `e.turnId` (joining the turn); if the turn ends first, it fires without `e.turnId` right after `turn.complete` while `session.state` stays `busy` (an idle turn transitions to `idle`; verified). In the terminal, `prompt.submit` fires on Enter with the running turn's ID (doc-stated; unverified whether it re-fires if still queued at turn end).
- **Persistence:** On `--resume`, earlier transcript rows stay byte-identical, stored note messages are reused by hash, and tool hooks do not replay (verified). `$.state.set(..., { lasts: 'transcript' })` persists per-conversation state across resumes and resets on `/clear`.

## Background jobs

No hook fires directly when a background task finishes, but Claude Code queues its notification immediately:

- `session.append` (`door: "queue"`) fires when the notification is queued and again on delivery (verified). Timing to the first queue event avoids overstating jobs delivered after a running tool call finishes.
- The delivered notification arrives at `prompt.submit` with `origin.kind: "task-notification"`, carrying `<task-id>` (job ID) and `<tool-use-id>` (launching call). Background shells include no duration (verified); subagent notifications already include `duration_ms` and are skipped.

## Subagents

Tool hooks fire inside subagents (`agentId` on `tool.run`, `agent_id` on classic events), and their context lands only in the subagent's transcript.

## Code Mode

Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, experimental) exposes a `REPL` tool whose JavaScript makes nested tool calls—the only source of nested calls found. Per the [Code Mode docs](https://code.claude.com/docs/en/code-mode) and mod API types (not trialed):

- Tool hooks (including `classic.*`) fire for each nested call under its tool name. A hook sees the outer `REPL` call only with an exact matcher (`{ tool: "REPL" }`). `PostToolUse` on `REPL` also runs when background code finishes.
- In permission modes that ask, each nested call that needs approval prompts; whether `REPL`'s `duration_ms` excludes those waits is unknown.
- OpenTelemetry marks nested calls with `tool_use_id` prefixes `repl_` and `toolu_cc_`; whether hook inputs carry those prefixes is unknown.
- Requires an interactive terminal session and a first-run confirmation saved to global config. Headless `claude -p` listed no `REPL` tool (verified).

## Caveats

Under managed settings or a Team/Enterprise login, Claude Code's `sec-default` guard skips `classic.*`, `prompt.attachment`, and some `session.append` doors for user-installed mods. `tool.run`, `turn.*`, and `prompt.submit` are unaffected.

## Implementation

Lives in `adapters/claude-code/` (listed in `.claude-plugin/marketplace.json` for `/plugin install`).

### Layout and behavior

- **`hooks/format.ts`:** Contract formatting and task-notification parsing (`hooks/format.test.ts` covers the duration vectors).
- **`hooks/register.ts`:** Mod hook wiring (`hooks/register.test.ts` tests with `claude-code/testing` and a mock clock):
  - **`classic.PostToolUse` / `classic.PostToolUseFailure`:** Annotates from `duration_ms`, skipping `Agent` (already shows `duration_ms`). Calls returning `backgroundTaskId` record a background launch started `duration_ms` before return, preserving foreground time for commands backgrounded mid-run.
  - **Batch lookup:** Reads `$.session.messages({ as: 'api', last: 20 })` only for calls ≥ 2 s.
  - **Background end (`session.append`, `door: "queue"`):** Stamps when each launched job's notification is first queued.
  - **Turns (`turn.complete`):** Stores `{ durationMs, endedAt }` for main-loop turns via `$.state.set(..., { lasts: 'transcript' })`, and sets a `busySinceTurnEnd` flag cleared when `session.state` leaves `busy`.
  - **Prompts (`prompt.submit`):** Adds the turn report unless `e.turnId` is set, omitting the reply delay when `busySinceTurnEnd` is still set (queued prompt) or the origin is automatic. Origins `composer`, `bridge`, `sdk`, `slack-ping`, and `channel` count as user-sent (note: `sdk` includes Paseo and other SDK hosts, so agent-to-agent Paseo prompts also get a reply delay). On `task-notification`, appends job entries for launched background shells.

### Development and testing

```sh
claude plugin validate adapters/claude-code
claude plugin test adapters/claude-code
claude --plugin-dir adapters/claude-code
```

## Checklist results

- **Environment:** Claude Code 2.1.339, 2026-12-09, headless `claude -p --model haiku --plugin-dir adapters/claude-code`. Cases 11, 12, and deleted-state case 9 used `--input-format stream-json` with a companion probe mod; cases 3, 6, and 8 were also re-verified with `<inserted-context>` tags (quoted verbatim by the model).
- **Test tools:** `Bash` (`sleep N`) and a stdio MCP test server (`sleep`, plus `approve` as `--permission-prompt-tool` waiting 10 s).

| # | Status | Details |
|---|---|---|
| 1 | **Pass** | `echo fast` got no note. |
| 2 | **Pass** | `sleep 3` got `3.0s`. |
| 3 | **Pass** | Parallel `Read`, `Bash` (`sleep 4`), and MCP `sleep` (3 s) got `2: Bash 4.0s` and `3: mcp__wc__sleep 3.0s`. |
| 4 | **Pass** | `sleep 3; exit 1` got `3.0s` via `PostToolUseFailure`. |
| 5 | **Pass** | 10 s approval in `--permission-mode default`: total session 14.8 s, note `3.0s`. |
| 6 | **Pass** | Idle: background `sleep 6` got no launch note and `background job bb64nu1lx: 6.0s` on completion. Mid-turn: background `sleep 3` and `sleep 4` finishing during foreground `sleep 9` got `3.0s` and `4.0s` without a turn report. |
| 7 | **Pass** | Foreground `Agent` call got no note. |
| 8 | **Pass** | First prompt got none; notification got `previous turn: 1.9s` before job note; resumed typed prompt got `previous turn: 0.7s; user replied after 5.7s`; mid-turn streamed prompt (`absorbed_mid_turn`) got none. Durations come directly from `turn.complete`. |
| 9 | **Pass** | After `--resume`, earlier transcript lines stayed byte-identical and kept state produced the turn report. Removing agent-wallclock's `pluginRow` entries from a copied session suppressed the report on resume. |
| 10 | **Pass** | Subagent `sleep 3` got `3.0s` in its own transcript only; subagent prompts fired no `prompt.submit` and got no turn report. |
| 11 | **Not run** | Headless `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` listed no `REPL` tool, and interactive runs write to global user config (see [Code Mode](#code-mode) and [Gaps](#gaps)). |
| 12 | **Pass** | Prompt streamed 3 s into a 10 s tool-less turn waited for turn end and got `previous turn: 10s` (no reply delay); prompt 1.8 s after the next turn got `previous turn: 0.9s; user replied after 1.8s`. Terminal queuing not run (see [Gaps](#gaps)). |

### Overhead

Debug log `classic.PostToolUse settled in` over 20 fast calls: **0.8 ms** median, **2.4 ms** max (worker hop included).

## Gaps

- **`sec-default` guard:** Under managed settings or Team/Enterprise login, `classic.*` hooks are skipped—leaving only the turn report (doc-stated, not run). If `session.state` is also skipped, `busySinceTurnEnd` never clears and every subsequent typed prompt loses its reply delay (unknown).
- **Non-shell background tasks:** Workflow and Monitor background tasks lack `backgroundTaskId` and get no job note; whether their notifications include durations is unverified.
- **Streaming batch race:** Calls start while the assistant message is still streaming. A slow call finishing before later tool blocks stream may see a smaller batch and drop its label (seen once without a label check).
- **Batch lookup cost:** The API view reads back to the turn's last prompt without tool results, so in a long autonomous turn it may read many messages; its cost for slow calls is unmeasured.
- **Rewinds:** Restoring an earlier checkpoint restores its `lastTurn`, so the next reply delay measures from that turn's end.
- **Code Mode:** Per docs, the adapter would annotate nested calls instead of the outer `REPL` call and miss nested approval waits (see [Code Mode](#code-mode)). Deferred until hook inputs can be trialed.
- **Terminal-queued prompts:** Typing during a turn fires `prompt.submit` on Enter with `e.turnId` (skipped). If it does not re-fire when the turn ends, that prompt gets no report at all (unverified).
- **`session.state` scope:** Stays `busy` while a background agent runs (dropping reply delay for idle prompts during that run) and reflects the whole process (another conversation that is busy or ends a turn can suppress a reply delay, though never fabricate one; both doc-stated, not run). A plugin reload between turn end and a queued prompt resets `busySinceTurnEnd`, yielding a `~0.0s` reply delay.
