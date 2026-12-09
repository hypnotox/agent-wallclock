---
type: Project Topic
title: Annotation contract
description: The format, thresholds, coverage, placement, and acceptance checklist that every adapter implements; read before changing any adapter's output.
paths: ['**']
---

# Annotation contract

Every adapter presents the same facts in the same format. Adapters share this contract and its checklist, not code. Each [adapter topic](adapters/) records how its harness meets the contract, any deviation with its reason, and its checklist results. See [native adapters, trimmed per harness](../decisions/native-adapters-not-paseo.md) for why coverage differs per harness.

## Coverage

| Harness | Tool calls | Background jobs | Turn report |
|---|---|---|---|
| Claude Code | Yes (separate note) | Yes | Yes |
| OpenCode | Yes (inside the result) | Yes | Yes |
| omp | Yes (inside the result) | Yes | Yes |
| Codex | No (built-in `Wall time` on most tools) | Yes | User prompts only (no hook for automatic turns) |
| Antigravity | No | No (built-in `Duration`) | Yes |

## Note format

Every note is wrapped in `<inserted-context source="agent-wallclock">…</inserted-context>` so the agent distinguishes it from tool output and user messages.

- **Single entry:** one line.

```text
<inserted-context source="agent-wallclock">2: Bash 5m32s</inserted-context>
```

- **Multiple entries:** opening tag, each entry, and closing tag on separate lines.

```text
<inserted-context source="agent-wallclock">
previous turn: 1.9s
background job bb64nu1lx: 6.0s
</inserted-context>
```

### Entries

| Event | Entry |
|---|---|
| Tool call (in-result note) | `3.2s` |
| Tool call (separate note, batch of 1) | `3.2s` |
| Tool call (separate note, batch of 2+) | `2: Bash 5m32s` |
| Tool call including approval wait | `3m12s incl. approval` or `2: Bash 3m12s incl. approval` |
| Background job completed | `background job bx7k2: 11m20s` |
| User prompt starting a turn | `previous turn: 12m04s; user replied after 3h10m` |
| Automatic or queued prompt starting a turn | `previous turn: 10m02s` |

- **2 s threshold:** Annotate tool calls and background jobs only when the reported duration is **2 s or more**.
- **Facts only:** State durations with no advice, no comparison with earlier calls, and no judgments such as "slow".

### Durations

Measure on the wall clock in milliseconds so gaps survive suspend and restart. Truncate instead of rounding up so a value never crosses a unit boundary it has not reached.

| Duration | Format | Example |
|---|---|---|
| Under 10 s | Seconds, one decimal | `3.2s` |
| 10 s – under 1 min | Whole seconds | `42s` |
| 1 min – under 1 h | Minutes and two-digit seconds | `5m32s` |
| 1 h – under 1 day | Hours and two-digit minutes | `2h05m` |
| 1 day or more | Days and two-digit hours | `3d04h` |

- The formatter formats any value; the 2 s threshold is checked separately for tool calls and background jobs.
- A negative duration (from a backward clock jump) counts as `0`.

Every adapter's formatter must pass these vectors in a unit test:

| Input (ms) | Output |
|---|---|
| `0` | `0.0s` |
| `1999` | `1.9s` |
| `2000` | `2.0s` |
| `9999` | `9.9s` |
| `10000` | `10s` |
| `59999` | `59s` |
| `60000` | `1m00s` |
| `3599999` | `59m59s` |
| `3600000` | `1h00m` |
| `86399999` | `23h59m` |
| `86400000` | `1d00h` |

### Labels for parallel calls

In-result notes need no label. Separate notes carry a label only when the batch has more than one call:

- **Position:** 1-based in the order the agent issued the calls, counting every call in the batch (including calls below 2 s). Skipping a call never renumbers the rest.
- **Tool name:** The exact name the agent used to call the tool.
- **Per-batch vs. per-call:** An adapter emitting one note per batch puts each entry on its own line; an adapter emitting one note per call puts one entry in each note.

### Background jobs

A background job is work that returns immediately and reports completion later—such as a backgrounded shell command or background subagent.

- Every job entry carries the job ID shown by the harness's completion message, because notes and completions sit differently across harnesses.
- Launching calls return immediately and are never annotated.

### Turns

A turn runs from the prompt that starts it until the harness stops and waits (for the user, a background job, or another agent).

- **First prompt:** Gets no report.
- **User prompt starting a turn:** Reports the previous turn's duration and the reply delay (time from that turn's end to the prompt).
- **Automatic prompt starting a turn:** Reports the previous turn's duration with no reply delay. Prompts from a parent agent to a subagent count as automatic.
- **Queued prompt:** A user prompt held until the running turn ends starts the next turn with the previous turn's duration and **no reply delay** (the user wrote it before that turn ended).
- **Mid-turn prompt:** A typed (steered) or automatic prompt joining a running turn starts no turn and gets no report.
- **Background completion starting a turn:** Carries one note—the previous turn's report first, then each job entry on its own line.
- **Session resume:** Read the previous turn from persisted per-session state. Omit the report if that state is missing; never reconstruct it from lost in-memory state.

## Measuring

- **Tool duration:** Measure the tool's own execution time, excluding approval waits where the harness allows it. If a wait cannot be removed, append `incl. approval`. If the adapter cannot tell whether a wait occurred, document the deviation in its topic.
- **Built-in timings win:** Skip any tool or background job whose result already shows the agent its duration. A full background total is not a duplicate when the built-in timing covers only part of the job.
- **Failed calls:** Annotate like successful calls whenever the harness reports them.
- **Nested calls:** Do not annotate calls made by a running call (Code Mode programs, eval cells, tool commands inside a shell)—their results go to the calling program, not the model. Annotate the model's outer call as usual, marking it `incl. approval` if a nested approval wait cannot be excluded. Keep the harness's built-in timing when the outer call is already timed.
- **Subagents:** Apply the same rules inside the subagent's own context. A parent call waiting on a foreground subagent is an ordinary call unless its result already shows the duration.
- **Per-session isolation:** Key state by session (and persist it where turn reports need it across restarts). Some harnesses share one module instance across sessions and subagents.

## Placement and persistence

Every annotation must preserve the model's KV cache:

- **Append-only and stored once:** Never rewrite earlier content, never keep a running block in the system prompt, and never use per-request hooks that rebuild context without storing it.
- **Tool calls:** Prefer placing the note inside the new tool result. Otherwise, store a note directly after the result or batch (or as close after the call as the harness allows).
- **Inside a tool result:** Put the note on its own line.
  - *At the end:* append `\n` + note (skip `\n` if the text already ends with one) in the last text part.
  - *At the start* (when the harness truncates long results from the end): prepend note + `\n` to the first text part.
  - *No text parts:* add a new text part containing the note.
- **Turn reports:** Store the report in context accompanying the prompt without editing the user's prompt text when the harness offers separate stored context. Where no stored context is available after the turn-starting message (background completions in omp and Antigravity; every prompt in OpenCode), store the note directly before that message in the same request—job entries still name their job ID.

## Adapter checklist

Every adapter must verify each applicable case in a real session of its harness and record the results—with date and harness version—in its topic.

- **Test setup:** Each adapter topic names its test tools (a controllable slow tool not already timed by the harness, and a background command long enough to go to the background) and how to isolate the session from user configuration.
- **Approvals:** Force the harness's default permission mode for case 5 so user settings that skip approvals do not hide the prompt.
- **Recorded verdicts:** Mark each case **Pass** (every sub-case passed), **Fail**, **Deviation** (linking to the `Gaps` entry), **Not run**, or **Does not arise**.
- **Overhead:** Also measure and record the median added latency per tool call over 20 fast calls compared against the same session without the adapter (measurement only, not pass/fail).

| # | Case | Applies to |
|---|---|---|
| 1 | A call under 2 s gets no annotation. | All |
| 2 | A single 3 s call gets a note of at least `3.0s` and under `4.0s` in its specified place. | Tool calls |
| 3 | A batch of three calls—fast, 4 s, and 3 s (different tool)—annotates only the 2nd and 3rd. Separate-note adapters label them `2: <tool> 4.…s` and `3: <tool> 3.…s`; in-result adapters omit labels. | Tool calls |
| 4 | A 3 s call that fails is annotated (or the topic documents that the harness has no failure hook). | Tool calls |
| 5 | A 3 s call behind a ≥ 10 s approval wait reports `< 4.0s` when waits can be excluded; otherwise reports the total with `incl. approval` (or follows a documented deviation). | Tool calls |
| 6 | A background job gets no note at launch; its completion gets a note with its job ID and full duration (unless already shown), both when finishing idle and during another call of a running turn. | Background jobs |
| 7 | A tool the harness already times gets no annotation. | All |
| 8 | Turn reports: none on the first prompt; turn duration + reply delay on a typed prompt; turn duration only on a background completion; none on a mid-turn prompt. Durations agree within 1 s with the harness's own record where available. | Turn report |
| 9 | After quit and resume, the first typed prompt gets the correct turn report and earlier stored annotations are byte-identical in session storage. With persisted adapter state deleted before resume, it gets no report. | All |
| 10 | A subagent's 3 s call is annotated in the subagent's context only, not the parent's. | Tool calls |
| 11 | An outer call whose program makes a 3 s nested call gets one note on the outer call and none on the nested call. Where nested calls can prompt for approval, a ≥ 10 s nested wait marks the outer call `incl. approval` unless excluded. | Tool calls (harnesses with nested calls) |
| 12 | A prompt queued during a turn starts the next turn with that turn's report and no reply delay. | Turn report (harnesses that queue prompts) |
