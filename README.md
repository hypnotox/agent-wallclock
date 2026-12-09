# agent-wallclock

Coding agents have no sense of elapsed time. agent-wallclock adds short, factual timings to the agent's context: how long a slow tool call took, how long a background job ran, and at the start of each turn how long the previous turn took and how long you took to reply.

```text
<inserted-context source="agent-wallclock">3.2s</inserted-context>
<inserted-context source="agent-wallclock">2: Bash 5m32s</inserted-context>
<inserted-context source="agent-wallclock">background job bx7k2: 11m20s</inserted-context>
<inserted-context source="agent-wallclock">previous turn: 12m04s; user replied after 3h10m</inserted-context>
```

The tag marks each note as agent-wallclock's, so the agent never mistakes it for tool output or for your words. Notes are only appended and are stored by the harness, so they never invalidate the model's prompt cache. They state durations only: no advice, no judgments.

## Harnesses

| Harness | Status | Tool calls | Background jobs | Turn report |
|---|---|---|---|---|
| Claude Code | available | yes | yes | yes |
| OpenCode | available | yes | yes | yes |
| omp | available | yes | yes | yes |
| Codex | available | no (built-in `Wall time` on most tools) | yes | at prompts you send |
| Antigravity CLI | available | — | built-in | yes |

The [annotation contract](docs/topics/annotations.md) defines the format and what each adapter covers.

## Install

### Claude Code

At the prompt of a Claude Code session:

```text
/plugin install agent-wallclock --marketplace hypnotox/agent-wallclock
```

Answer `y` to add the marketplace, then choose a scope. From a shell:

```sh
claude plugin install agent-wallclock --marketplace hypnotox/agent-wallclock
```

Claude Code's docs say that under managed settings or a Team or Enterprise login, it skips the hooks that time tool calls and background launches for user-installed plugins, which would leave only the turn report. This has not been tried.

### Codex

Needs Python 3. From a shell:

```sh
codex plugin marketplace add hypnotox/agent-wallclock
codex plugin add agent-wallclock@agent-wallclock
```

Then open `/hooks` in a Codex session and trust the two agent-wallclock hooks; until then they do nothing. Codex asks again after every plugin update.

### OpenCode

From a shell, then restart OpenCode:

```sh
opencode plugin add git+https://github.com/hypnotox/agent-wallclock.git
```

### omp

From a shell, then restart omp:

```sh
omp plugin install github:hypnotox/agent-wallclock
```

### Antigravity CLI

Needs Python 3. From a shell:

```sh
agy plugin install https://github.com/hypnotox/agent-wallclock/tree/main/adapters/antigravity
```

Or from a clone, `agy plugin install <clone>/adapters/antigravity`. Only the `agy` CLI is supported; hooks are not known to run in the Antigravity IDE or desktop app.

## Development

[AGENTS.md](AGENTS.md) holds the repository rules. Each adapter lives under `adapters/<harness>/`, and its topic under `docs/topics/adapters/` records how it meets the contract and its checklist results. The root `package.json` points OpenCode and omp at their adapters, so both install from this repository. For the Claude Code adapter:

```sh
claude plugin validate adapters/claude-code
claude plugin test adapters/claude-code
claude --plugin-dir adapters/claude-code
```

All adapters share one version. To release, set the same `version` in the root `package.json`, `adapters/opencode/package.json`, `adapters/omp/package.json`, `adapters/claude-code/.claude-plugin/plugin.json`, `adapters/codex/.codex-plugin/plugin.json`, and `adapters/antigravity/plugin.json`, then tag `v<version>`.

## License

[AGPL-3.0-only](LICENSE).
