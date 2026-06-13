# Codex CLI Adapter

The Codex CLI adapter drives `codex exec` behind the shared agent adapter
contract. It checks local CLI availability and the specific `exec`/`resume`
flags needed by the runtime before reporting the adapter as usable.

Provider-specific behavior stays behind the agent adapter boundary: the workflow
engine receives normalized `AgentRunResult` data, persisted artifacts, changed
files, and session metadata without knowing Codex CLI internals.

## Expected Command Shape

The adapter uses this command shape for fresh sessions:

```bash
codex exec --json -C <worktree> -s <sandbox> -o <last-message-file> -
```

Where:

- `--json` emits machine-readable JSONL suitable for parsing.
- `-C <worktree>` runs Codex in the prepared workspace.
- `-s <sandbox>` maps workflow mode to `read-only` or `workspace-write`.
- `-o <last-message-file>` writes the final assistant message to a durable artifact.
- `-` reads the rendered prompt from stdin, avoiding shell interpolation of prompt text.

Reviewer states use a read-only sandbox. Worker states that are allowed to edit
files use `workspace-write` unless a workflow explicitly restricts them further.

## Resume Behavior

Persistent worker sessions resume by explicit session id when the provider
returns one:

```bash
codex exec resume --json -o <last-message-file> <session-id> -
```

If the previous turn did not yield a usable session id, the workflow starts a
fresh provider session on the next agent state instead of guessing a fallback.
Future support for `--last` should be explicitly recorded as a degraded resume
strategy so users can understand what happened.

Fresh reviewer sessions should not reuse worker session state.

## Output Contract

The adapter normalizes Codex output into the shared `AgentRunResult` contract
and persists enough metadata for audit and resume:

- raw JSONL log path
- last message path
- parsed final assistant message
- provider session id, when available
- files changed, derived from `git status --porcelain` after editing runs
- process exit code behavior mapped to `success`, `failed`, or `cancelled`
- provider-reported errors discovered in JSONL output, even if the process exits with code `0`

Any configured secret values must be redacted before persisted output is written to run artifacts or logs.

## Doctor Checks

`doctor` validates more than command availability. Codex-specific checks include:

- `codex --help` or `codex --version` runs successfully.
- `codex exec --help` exposes JSON output support.
- `codex exec --help` exposes worktree/cwd selection.
- `codex exec --help` exposes sandbox selection.
- `codex exec --help` exposes final-message output.
- `codex exec resume --help` exposes JSON output and final-message output.

When a required capability is missing, the adapter reports a clear unavailable
reason and the workflow fails before starting provider work.
