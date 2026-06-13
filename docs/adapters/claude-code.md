# Claude Code Adapter

The Claude Code adapter drives the `claude` CLI behind the shared agent adapter
contract. It detects availability with `claude --help` and reports a clear
unavailable reason when the CLI is missing.

Tests and examples do not require Claude Code: the adapter accepts an injectable
process runner, and the default example workflow uses the mock agent.

## Expected Command Shape

```bash
claude -p --output-format json --permission-mode <plan|acceptEdits> [--resume <session-id>]
```

Where:

- `-p` runs Claude Code in non-interactive print mode.
- `--output-format json` returns a machine-readable result object that includes
  `result`, `session_id`, `is_error`, `total_cost_usd`, and token `usage`.
- `--permission-mode plan` is used for read-only states so the model cannot edit
  files; `acceptEdits` is used for editing states so the worker can apply changes
  inside the prepared worktree.
- `--resume <session-id>` continues a persistent worker session.

The rendered prompt is written to the process **stdin** rather than passed as a
shell argument, which avoids shell interpolation and quoting issues with large
prompts.

## Read-Only Enforcement

Read-only states (reviewers, planners) map to `--permission-mode plan`. As
defense in depth, the workflow engine also snapshots the workspace before and
after every read-only agent run and fails the run if the workspace changed,
even if the provider ignored its permission mode.

## Resume Behavior

Persistent worker sessions resume by explicit session id when the provider
returns one in the JSON result (`session_id`). Fresh reviewer sessions never
reuse worker session state; states marked `fresh_session` always start a new
session.

## Output Contract

The adapter normalizes Claude Code output into the shared `AgentRunResult`:

- raw stdout/stderr log path
- parsed final assistant message (`result`)
- structured JSON result (`structuredOutput`)
- provider session id, when available
- token usage and cost, when available
- files changed (derived from `git status --porcelain` after editing runs)
- process exit code and `is_error` mapped to `success` or `failed`
- provider-reported errors (`is_error: true`) treated as failures even when the
  process exits with code `0`

Any configured secret values are redacted before persisted output is written to
run artifacts or logs.

## Doctor Checks

`doctor` reports whether the adapter is available. Command availability
(`claude --help`) is the first check; the adapter factory also verifies that the
local CLI help exposes `-p`, `--output-format`, `--permission-mode`, and
`--resume`. When a required capability is missing, the adapter reports a clear
unavailable reason so the workflow fails before starting provider work.
