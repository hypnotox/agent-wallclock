# agent-wallclock

Gives coding agents a real-time sense of elapsed time. Native harness adapters inject short, factual durations for slow tool calls, background jobs, previous turns, and user reply delays.

```text
<inserted-context source="agent-wallclock">3.2s</inserted-context>
<inserted-context source="agent-wallclock">2: Bash 5m32s</inserted-context>
<inserted-context source="agent-wallclock">background job bx7k2: 11m20s</inserted-context>
<inserted-context source="agent-wallclock">previous turn: 12m04s; user replied after 3h10m</inserted-context>
```

Supports **Claude Code**, **OpenCode**, **omp**, **Codex**, and **Antigravity CLI** (`agy`).

| Harness | Tool calls | Background jobs | Turn report |
|---|---|---|---|
| **Claude Code** | Yes (separate note) | Yes | Yes |
| **OpenCode** | Yes (in result) | Yes | Yes |
| **omp** | Yes (in result) | Yes | Yes |
| **Codex** | Built-in (`Wall time` on most tools) | Yes | Prompts sent by a user |
| **Antigravity CLI** | — | Built-in (`Duration`) | Yes |

See the [annotation contract](docs/topics/annotations.md) for the full format, thresholds, and placement rules, and [why each harness has its own adapter](docs/decisions/native-adapters-not-paseo.md).

## Requirements

- **No build step or runtime dependencies** for any adapter.
- **Python 3** on `PATH` for the **Codex** and **Antigravity CLI** adapters.

## Installation

Expand the harnesses you use:

<details>
<summary><strong>Claude Code</strong></summary>

Inside a Claude Code session:

```text
/plugin install agent-wallclock --marketplace hypnotox/agent-wallclock
```

Answer `y` to add the marketplace, then choose a scope. Or install from a shell:

```sh
claude plugin install agent-wallclock --marketplace hypnotox/agent-wallclock
```

For one session from a local checkout: `claude --plugin-dir adapters/claude-code`.

**Specifics**

- **Coverage:** Slow tool calls (as separate notes after the batch), background shells, and turn reports.
- **Built-in timings:** Skips the `Agent` tool and subagent completion notifications, which already show `duration_ms`.
- **Managed/Team/Enterprise caveat:** Per Claude Code's docs, managed settings or Team/Enterprise logins skip the `classic.*` hooks of user-installed plugins (unverified), which would leave only the turn report.

</details>

<details>
<summary><strong>OpenCode</strong></summary>

From a shell, then restart OpenCode:

```sh
opencode plugin add git+https://github.com/hypnotox/agent-wallclock.git
```

For development from a local checkout, add `"/absolute/path/to/agent-wallclock/adapters/opencode"` to `"plugins"` in `opencode.json`.

**Specifics**

- **Coverage:** Slow tool calls (prepended inside the result so truncation keeps the note), background shells and subagents, and turn reports.
- **Queued prompts:** Prompts queued during a turn (`delivery: "queue"`) currently receive no turn report.

</details>

<details>
<summary><strong>omp</strong></summary>

From a shell, then restart omp:

```sh
omp plugin install github:hypnotox/agent-wallclock
```

For development from a local checkout: `omp plugin install ./adapters/omp`, then restart omp.

**Specifics**

- **Coverage:** Slow tool calls (appended inside the result), background jobs not timed by omp, and turn reports.
- **Built-in timings:** Skips `bash` (`[took …]`) and `task` (`duration=`) results and completions, which omp already times.

</details>

<details>
<summary><strong>Codex</strong></summary>

Requires **Python 3**. From a shell:

```sh
codex plugin marketplace add hypnotox/agent-wallclock
codex plugin add agent-wallclock@agent-wallclock
```

Then open `/hooks` in a Codex session and trust both `agent-wallclock` hooks. Until trusted, Codex skips them silently; Codex also asks you to re-trust after every plugin update.

**Specifics**

- **Coverage:** Background shell jobs (when polled) and turn reports for user prompts.
- **Tool calls:** Left to Codex's built-in `Wall time` (tools without it, such as collaboration and subagent waits, are unannotated).
- **Automatic turns:** Codex does not fire `UserPromptSubmit` for automatic turns (goal continuations, daemon recovery, subagent turns), so they get no turn report.

</details>

<details>
<summary><strong>Antigravity CLI (<code>agy</code>)</strong></summary>

Requires **Python 3**. From a shell:

```sh
agy plugin install https://github.com/hypnotox/agent-wallclock/tree/main/adapters/antigravity
```

Or from a local checkout: `agy plugin install <clone>/adapters/antigravity`.

**Specifics**

- **CLI only:** Supports the `agy` CLI; hooks are not known to fire in the Antigravity IDE or desktop app.
- **Coverage:** Turn reports only. Background task completions already show `Duration`, and Antigravity's `PreToolUse` hook overrides permission decisions.

</details>

## How it works

Every note is wrapped in `<inserted-context source="agent-wallclock">…</inserted-context>` so the agent distinguishes it from tool output and user messages.

- **KV-cache safe:** Notes are append-only and stored by the harness once—earlier messages are never rewritten and nothing is recomputed per request.
- **Facts only:** Notes report elapsed wall-clock durations with no advice, comparisons, or labels like "slow".
- **2 s threshold:** Tool calls and background jobs are annotated only at 2 s or more. Turn reports have no minimum duration and appear on new turns after the first (where the harness hooks turn starts).
- **Approval waits:** Excluded from tool durations where the harness supports it; otherwise marked `incl. approval`.
- **Built-in timings win:** Tools and jobs whose results already show their duration are skipped.

### Duration format

Durations are measured on the wall clock and truncated (never rounded up):

| Range | Format | Example |
|---|---|---|
| Under 10 s | Seconds, one decimal | `3.2s` |
| 10 s – under 1 min | Whole seconds | `42s` |
| 1 min – under 1 h | Minutes and two-digit seconds | `5m32s` |
| 1 h – under 1 day | Hours and two-digit minutes | `2h05m` |
| 1 day or more | Days and two-digit hours | `3d04h` |

## Development

Each adapter lives under `adapters/<harness>/` with its own unit tests; the root `package.json` wires OpenCode and omp to install directly from this repository.

```sh
# Claude Code
claude plugin validate adapters/claude-code
claude plugin test adapters/claude-code

# OpenCode and omp
(cd adapters/opencode && bun test)
(cd adapters/omp && bun test)

# Codex and Antigravity CLI
(cd adapters/codex && python3 -m unittest)
agy plugin validate adapters/antigravity
(cd adapters/antigravity && python3 -m unittest)

# Knowledge bundle and AWF checks
./awf check
```

See [AGENTS.md](AGENTS.md) for contributor rules, [docs/topics/annotations.md](docs/topics/annotations.md) for the shared contract, and `docs/topics/adapters/` for per-harness implementation details and checklist results.

### Releasing

All adapters share one version. Set the same `version` in these six files, then tag `v<version>`:

- `package.json`
- `adapters/opencode/package.json`
- `adapters/omp/package.json`
- `adapters/claude-code/.claude-plugin/plugin.json`
- `adapters/codex/.codex-plugin/plugin.json`
- `adapters/antigravity/plugin.json`

## License

[AGPL-3.0-only](LICENSE).
