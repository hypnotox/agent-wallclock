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
| Codex | no: built-in `Wall time` | yes | yes |
| Antigravity | no | no: built-in `Duration` | yes |

## What the agent sees

| Event | Annotation |
|---|---|
| Tool call, annotation inside its result | `[3.2s]` |
| Tool call, separate note, alone in its batch | `[3.2s]` |
| Tool call, separate note, batch of several | `[2: Bash 5m32s]` |
| Approval wait included in the time | `[3m12s incl. approval]`, or `[2: Bash 3m12s incl. approval]` |
| Background job completed | `[background job: 11m20s]` |
| Several jobs, or a note apart from its completion | `[background job bx7k2: 11m20s]` |
| Prompt typed by the user that starts a turn | `[previous turn: 12m04s; user replied after 3h10m]` |
| Automatic prompt that starts a turn | `[previous turn: 10m02s]` |

Tool calls and background jobs are annotated only when the reported value is 2 s or more. Annotations state durations and nothing else: no advice, no comparison with earlier durations, no judgment such as "slow".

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
| 1999 | not shown (below threshold) |
| 2000 | `2.0s` |
| 9999 | `9.9s` |
| 10000 | `10s` |
| 59999 | `59s` |
| 60000 | `1m00s` |
| 3599999 | `59m59s` |
| 3600000 | `1h00m` |
| 86399999 | `23h59m` |
| 86400000 | `1d00h` |

The threshold applies to tool calls and background jobs only; the turn report formats any value, including `0.4s`.

### Labels for parallel calls

An annotation inside the tool result needs no label. A separate note carries a label only when the batch has more than one call:

- The position is 1-based, in the order the agent issued the calls, and counts every call in the batch, including those below the threshold. Hiding a call never renumbers the others.
- The tool name is the name the agent used to call it.
- An adapter that emits one note per batch joins entries with `, `: `[1: Bash 3.2s, 3: Read 2.1s]`. An adapter that emits one note per call writes one entry per note.

### Background jobs

A background job is any work that returns at once and reports completion later: a backgrounded command, or a subagent that runs in the background. The job ID is the identifier the harness's completion message shows to the agent. Include it whenever the note does not sit directly with a single completion.

### Turns

A turn runs from the prompt that starts it until the harness stops and waits, whether for the user, a background job, or another agent.

- Every prompt that starts a turn carries the report for the turn immediately before it: its duration, and for a prompt typed by the user also the time from that turn's end to the prompt.
- A prompt typed while a turn runs (steering) starts no turn and gets no report.
- The first prompt of a session gets no report.
- After a resume, report from state the adapter stored, keyed by session; omit the report when that state is missing. Do not rebuild it from in-memory state that a restart lost.
- Prompts from a parent agent to its subagent count as automatic.

## Measuring

- **Tool duration** is the time the tool itself ran. Exclude approval waits where the harness allows it. Where a wait is known to be included and cannot be removed, mark `incl. approval`. Where the adapter cannot tell whether a wait occurred, its topic records the deviation.
- **Built-in timings win.** Do not annotate a tool or background job whose result already shows the agent its duration. A background total is not a duplicate when the built-in timing covers only part of the job.
- **Background launches** return at once, so the launching call is never annotated.
- **Failed calls** are annotated like successful ones when the harness reports them.
- **Subagents** follow the same rules inside their own context. A parent's call that waited on a foreground subagent is an ordinary call, unless its result already shows the duration.
- Keep state per session, persisted where the turn report needs it after a restart. Some harnesses share one module instance across sessions and subagents.

## Placement and persistence

The model's KV cache must survive every annotation:

- Only append. Never rewrite earlier content and never keep a running block in the system prompt.
- Prefer putting the annotation inside the new tool result, on its own line at the end, or at the start where the harness truncates long results from the end. Otherwise use a stored note directly after the result or its batch, or as close after the call as the harness allows.
- Put the turn report in stored context that accompanies the prompt. Do not edit the text of the user's prompt where the harness offers a separate stored context or message.
- Compute an annotation once and let the harness store it. Do not use hooks that rebuild the context on every request, because their output is not stored.

## Adapter checklist

Each adapter must pass every case that its coverage includes, in a real session of its harness, and record the results with the date and harness version in its topic. Use a threshold-crossing command such as `sleep 3`.

1. A call under 2 s gets no annotation.
2. A single 3 s call gets `[3.0s]` or more, in its specified place.
3. A batch of three calls issued in this order: a fast `Read`, a 3 s `Bash`, a 3 s call to a different slow tool. Separate-note adapters label exactly the second and third calls with positions `2` and `3` and their tool names. In-result adapters put an unlabeled annotation in the second and third results.
4. A 3 s call that fails (for example `sleep 3; exit 1`) is annotated, unless the harness gives no hook for that failure; then the topic says so.
5. A call that waits at least 10 s on an approval prompt reports the tool's own time without the wait, or carries `incl. approval`.
6. A 3 s background command gets no annotation at launch, and its completion carries its full duration, unless the harness already shows it.
7. A tool the harness already times gets no annotation.
8. Turn reports: the first prompt of a session gets none; after a turn, a typed prompt gets the duration and reply delay of that turn; an automatic prompt after a background completion gets the duration of the turn that waited; a steering prompt typed mid-turn gets none.
9. After quitting and resuming the session, the first typed prompt gets a correct turn report (or none, as specified), and the stored annotations of earlier turns are byte-identical in the harness's session file before and after the resume.
10. A subagent's 3 s call is annotated in the subagent's context and not in the parent's.
11. Overhead: the median added latency per tool call over 20 fast calls, against the same session without the adapter, is recorded.
