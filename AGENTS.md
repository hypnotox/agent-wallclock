# Agent guide

agent-wallclock tells coding agents how long their tool calls and turns took in real time, through one native adapter per harness (Claude Code, Codex, OpenCode, omp, Antigravity). It is pre-1.0 and public. Own both the requested change and the project's long-term health.

Annotations must respect the model's KV cache: only append (to the tool result they belong to, or the next user turn), never rewrite earlier content, and store an annotation once instead of recomputing it. Annotations state facts only, never instructions. Adapters share the spec and test checklist, not a binary launched per call.

This repository uses the AWF workflow skills (or `./awf docs <page>` when native skills are unavailable): at the start of work, run `./awf resolve` for the paths you work on and read every returned topic; load applicable `awf-*` skills as work enters their scope—including `awf-completion` for every change to tracked files, even small fixes. When authoring Markdown under `docs/`, follow `./awf docs knowledge`.

Use Conventional Commits with one concern per commit.

## Commands

- `./awf render && ./awf check`: refresh fixed AWF outputs and check them plus the knowledge bundle.
