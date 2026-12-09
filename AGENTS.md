# Agent guide

`agent-wallclock` tells coding agents how long their tool calls, background jobs, and turns took in real time, through one native adapter per harness (Claude Code, Codex, OpenCode, omp, Antigravity). It is pre-1.0 and public. Own both the requested change and the project's long-term health.

## Core constraints

- **Protect the KV cache:** Only append annotations, never rewrite earlier content, and let the harness store each annotation once instead of recomputing it per request.
- **Facts only:** Annotations state elapsed durations and never include instructions, advice, or judgments.
- **Shared contract, independent adapters:** Adapters share the [annotation contract](docs/topics/annotations.md), not code or a shared binary.

## Workflow

This repository uses the AWF workflow skills (or `./awf docs <page>` when native skills are unavailable):

- At the start of work, run `./awf resolve` for the paths you work on and read every returned topic.
- Load applicable `awf-*` skills as work enters their scope—including `awf-completion` for every change to tracked files, even small fixes.
- When authoring Markdown under `docs/`, follow `./awf docs knowledge`.

Use Conventional Commits with one concern per commit.

## Commands

- `./awf render && ./awf check`: refresh fixed AWF outputs and validate them plus the `docs/` knowledge bundle.
- `claude plugin validate adapters/claude-code && claude plugin test adapters/claude-code`: validate and test the Claude Code adapter.
- `(cd adapters/opencode && bun test)`: test the OpenCode adapter.
- `(cd adapters/omp && bun test)`: test the omp adapter.
- `(cd adapters/codex && python3 -m unittest)`: test the Codex adapter.
- `agy plugin validate adapters/antigravity && (cd adapters/antigravity && python3 -m unittest)`: validate and test the Antigravity adapter.

## References

- [README.md](README.md): user-facing overview, installation, and release steps.
- `docs/topics/`: current path-routed project knowledge (shared annotation contract and per-harness adapter topics).
- `docs/decisions/`: enduring architectural decision records.
