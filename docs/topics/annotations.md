---
type: Project Topic
title: Annotation contract
description: The format, thresholds, coverage, placement, and acceptance checklist that every adapter implements; read before changing any adapter's output.
paths: ['**']
---

# Annotation contract

Every adapter shows the agent the same facts in the same format. Adapters share this contract and its checklist, not code. Each [adapter topic](adapters/) records how its harness meets the contract, any deviation with its reason, and its checklist results. Why coverage differs per harness is recorded in [native adapters, trimmed per harness](../decisions/native-adapters-not-paseo.md).

## Coverage

| Harness | Tool calls | Background jobs | Turn report |
|---|---|---|---|
| Claude Code | yes, separate note | yes | yes |
| OpenCode | yes, inside the result | yes | yes |
| omp | yes, inside the result | yes | yes |
| Codex | no: built-in `Wall time` on most tools | yes | at prompts a person sends: Codex fires no prompt hook for automatic turns |
| Antigravity | no | no: built-in `Duration` | yes |

## What the agent sees

Each note is wrapped in a tag that names agent-wallclock as its source, so the agent can tell it from tool output and from what the user wrote. A note with one entry is one line:

```text
<inserted-context source="agent-wallclock">2: Bash 5m32s</inserted-context>
```

A note with several entries puts the tags and each entry on lines of their own:

```text
<inserted-context source="agent-wallclock">
previous turn: 1.9s
background job bb64nu1lx: 6.0s
</inserted-context>
```

The entries:

| Event | Entry |
|---|---|
| Tool call, note inside its result | `3.2s` |
| Tool call, separate note, alone in its batch | `3.2s` |
| Tool call, separate note, batch of several | `2: Bash 5m32s` |
| Approval wait included in the time | `3m12s incl. approval`, or `2: Bash 3m12s incl. approval` |
| Background job completed | `background job bx7k2: 11m20s` |
| Prompt typed by the user that starts a turn | `previous turn: 12m04s; user replied after 3h10m` |
| Automatic prompt that starts a turn | `previous turn: 10m02s` |

Tool calls and background jobs are annotated only when the reported value is 2 s or more. Entries state durations and nothing else: no advice, no comparison with earlier durations, no judgment such as "slow".

### Durations

Measure with the wall clock in milliseconds, so gaps survive suspend and restart. Truncate, never round up, so a value never shows a unit boundary it has not reached:

| Duration | Format | Example |
|---|---|---|
| under 10 s | seconds, one decimal | `3.2s` |
| 10 s to under 1 min | whole seconds | `42s` |
| 1 min to under 1 h | minutes and two-digit seconds | `5m32s` |
| 1 h to under 1 day | hours and two-digit minutes | `2h05m` |
| 1 day or more | days and two-digit hours | `3d04h` |

Every adapter's formatter must pass these vectors in a unit test:

| Input (ms) | Output |
|---|---|
| 0 | `0.0s` |
| 1999 | `1.9s` |
| 2000 | `2.0s` |
| 9999 | `9.9s` |
| 10000 | `10s` |
| 59999 | `59s` |
| 60000 | `1m00s` |
| 3599999 | `59m59s` |
| 3600000 | `1h00m` |
| 86399999 | `23h59m` |
| 86400000 | `1d00h` |

The formatter formats any value; the 2 s threshold is a separate check that applies to tool calls and background jobs only. A negative duration, from a clock that jumped backwards, counts as 0.

### Labels for parallel calls

An annotation inside the tool result needs no label. A separate note carries a label only when the batch has more than one call:

- The position is 1-based, in the order the agent issued the calls, and counts every call in the batch, including those below the threshold. Hiding a call never renumbers the others.
- The tool name is the name the agent used to call it.
- An adapter that emits one note per batch writes one entry per call on its own line. An adapter that emits one note per call writes one entry per note.

### Background jobs

A background job is any work that returns at once and reports completion later: a backgrounded command, or a subagent that runs in the background. The job ID is the identifier the harness's completion message shows to the agent, and every job note carries it, because notes and completions do not sit together the same way in every harness.

### Turns

A turn runs from the prompt that starts it until the harness stops and waits, whether for the user, a background job, or another agent.

- Every prompt that starts a turn carries the report for the turn immediately before it: its duration, and for a prompt typed by the user also the time from that turn's end to the prompt.
- A prompt that joins a running turn, typed (steering) or automatic, starts no turn and gets no report.
- A prompt the user sends during a turn that the harness holds until the turn ends (a queued prompt) starts the next turn. It gets the report for the turn before it without the reply delay, because the user wrote it before that turn ended.
- The first prompt of a session gets no report.
- After a resume, report from state the adapter stored, keyed by session; omit the report when that state is missing. Do not rebuild it from in-memory state that a restart lost.
- Prompts from a parent agent to its subagent count as automatic.

When a background completion starts a turn, its prompt carries one note: the previous turn's report first, then the job entries, each on its own line. The launching call finished inside the previous turn, and the completion is the first event of the new one.

## Measuring

- **Tool duration** is the time the tool itself ran. Exclude approval waits where the harness allows it. Where a wait is known to be included and cannot be removed, mark `incl. approval`. Where the adapter cannot tell whether a wait occurred, its topic records the deviation.
- **Built-in timings win.** Do not annotate a tool or background job whose result already shows the agent its duration. A background total is not a duplicate when the built-in timing covers only part of the job.
- **Background launches** return at once, so the launching call is never annotated.
- **Failed calls** are annotated like successful ones when the harness reports them.
- **Nested calls**, which a running call makes itself (a call from a Code Mode program or an eval cell, a tool command inside a shell), are not annotated: their results go to the calling program, not to the model. The outer call that the model made is annotated as usual. When a nested call's approval wait cannot be removed from the outer call's duration, the outer call is marked `incl. approval`. An outer call that the harness already times keeps its built-in timing.
- **Subagents** follow the same rules inside their own context. A parent's call that waited on a foreground subagent is an ordinary call, unless its result already shows the duration.
- Keep state per session, persisted where the turn report needs it after a restart. Some harnesses share one module instance across sessions and subagents.

## Placement and persistence

The model's KV cache must survive every annotation:

- Only append. Never rewrite earlier content and never keep a running block in the system prompt.
- Prefer putting the annotation inside the new tool result. Otherwise use a stored note directly after the result or its batch, or as close after the call as the harness allows.
- Inside a result, the note is its own line. At the end, append `\n` and the note, omitting the `\n` when the text already ends with one. At the start, used where the harness truncates long results from the end, put the note and `\n` before the text. A result with several content parts gets it in its last text part (at the end) or first text part (at the start), or in a new text part when it has none.
- Put the turn report in stored context that accompanies the prompt. Do not edit the text of the user's prompt where the harness offers a separate stored context or message. Where the harness offers no stored context after the message that starts a turn (a background completion in omp and Antigravity, every prompt in OpenCode), store the note directly before that message, in the same request; job entries still name the job they belong to.
- Compute an annotation once and let the harness store it. Do not use hooks that rebuild the context on every request, because their output is not stored.

## Adapter checklist

Each adapter must pass every case that applies to its coverage, in a real session of its harness, and record the results with the date and harness version in its topic. Each adapter topic names its test tools: a slow tool the harness does not already time, which can be made to run a chosen number of seconds, and a background command long enough to actually go to the background, plus how to run a real session isolated from the user's own configuration.

Record each case as one of: **Pass** (every part of the case passed), **Fail**, **Deviation** (pointing to the Gaps entry that explains it), **Not run**, or **Does not arise**. A case with several parts, such as idle and mid-turn completions, passes only when all of them do. Run the approval case with the harness's default permission mode forced, since a user setting that skips approvals hides the prompt.

| # | Case | Applies to |
|---|---|---|
| 1 | A call under 2 s gets no annotation. | all |
| 2 | A single slow call of 3 s gets a note whose entry is at least `3.0s` and under `4.0s`, in its specified place. | tool calls |
| 3 | A batch of three calls in this order: a fast call, a slow call of 4 s, and a slow call of 3 s to a different tool. Separate-note adapters label exactly the second and third calls, as `2: <tool> 4.…s` and `3: <tool> 3.…s`. In-result adapters annotate the second and third results without labels. | tool calls |
| 4 | A slow call of 3 s that fails is annotated. Where the harness gives no hook for that failure, the topic says so. | tool calls |
| 5 | A slow call of 3 s that first waits at least 10 s on an approval prompt reports under `4.0s` where the harness allows excluding the wait, and otherwise reports the total with `incl. approval`, or follows the deviation its topic records. | tool calls |
| 6 | A background command gets no annotation at launch, and its completion carries a note with its job ID and its full duration, unless the harness already shows the full duration. This holds for a job that finishes while the session is idle and for one that finishes during another call of a running turn. | background jobs |
| 7 | A tool the harness already times gets no annotation. | all |
| 8 | The first prompt of a session gets no report. After a turn, a typed prompt gets that turn's duration and the reply delay. After a background completion, the automatic prompt gets the duration of the turn that waited and no reply delay. A prompt typed mid-turn gets none. Turn durations agree within 1 s with the harness's own record of the turn, where it has one. | turn report |
| 9 | After quitting and resuming the session, the first typed prompt gets the correct turn report, and stored annotations of earlier turns are byte-identical in the harness's session storage before and after the resume. With the adapter's stored state deleted before resuming, it gets no report. | all |
| 10 | A subagent's slow call of 3 s is annotated in the subagent's context and not in the parent's. | tool calls |
| 11 | A call whose program makes a nested call of 3 s gets one note, on the outer call, and the nested call gets none. Where nested calls can wait on approval, a nested call that waits at least 10 s marks the outer call `incl. approval`, unless the wait is excluded. | tool calls, where the harness has nested calls |
| 12 | A prompt queued during a turn starts the next turn with that turn's report and no reply delay. | turn report, where the harness queues prompts |

Also measure and record the median added latency per tool call over 20 fast calls, against the same session without the adapter. This is a measurement, not a pass/fail case.
