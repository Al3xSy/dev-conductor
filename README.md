# Dev Conductor

Dev Conductor - a human-guided workflow engine for AI coding agents.

Dev Conductor is a local-first CLI for orchestrating configurable software delivery workflows across AI coding agents. It is model-agnostic by design: the workflow engine knows about interfaces, gates, state, artifacts, and adapters, while provider-specific behavior lives behind adapters.

The MVP runs without real model credentials by using a mock agent adapter, local markdown tasks, local git context, durable JSON state, and append-only event logs.

## Quickstart

```bash
npm install
npm run build
npm test
npm run start -- doctor
npm run start -- security scan
npm run start -- workflow validate examples/workflows/architect-worker-reviewer.yaml
npm run start -- run --workflow examples/workflows/architect-worker-reviewer.yaml --task local:examples/tasks/demo.md --repo . --agent mock
```

The first `run` pauses at the plan approval gate. Resume it with the run id printed by the command:

```bash
npm run start -- resume <run-id> --choice approve
npm run start -- status <run-id>
npm run start -- logs <run-id>
npm run start -- runs list
```

## Architecture

- `src/core/workflow`: YAML loading, JSON Schema validation, and semantic workflow checks.
- `src/core/engine`: workflow execution, transitions, gates, verification, and artifacts.
- `src/core/state`: durable JSON state and run index.
- `src/core/events`: append-only event logging.
- `src/core/registry`: adapter registration.
- `src/adapters`: mock agent, real Codex/Claude CLI adapters, local markdown tasks, and local git context.
- `src/cli`: command-line interface.

## Workflows

A workflow is a YAML file that defines agents, states, transitions, gates, commands, and terminal outcomes. Workflow files are validated with JSON Schema before execution and then checked semantically for duplicate state ids and invalid transition targets.

See `examples/workflows/architect-worker-reviewer.yaml`.

## Configuration

Dev Conductor loads defaults, then user config from `~/.config/dev-conductor/config.yaml`, then project config from `dev-conductor.config.yaml` or `.dev-conductor.yaml`. You can also pass a runtime config explicitly:

```bash
npm run start -- --config examples/configs/dev-conductor.config.yaml doctor
```

The CLI also accepts `--workspace-root`, `--runs-root`, and `--base-branch` overrides.

Notable config keys (see `examples/configs/dev-conductor.config.yaml`):

- `security.environmentAllowlist`: when non-empty, restrict subprocess environment to these names plus a safe base.
- `scm.default.enablePullRequest`: allow `scm.create_pr` to commit and open a real PR via `gh` (default `false`).
- `scm.default.enablePush`: allow pushing the run branch during `scm.create_pr` (default `false`).
- `scm.default.remote`: remote used for pushes (default `origin`).

## Human Gates

Human approval gates are first-class. Gate decisions are persisted, default choices should be safe, and a run can pause indefinitely before resuming later.

## Adapters

Current MVP adapters:

- `mock`: deterministic local agent for tests and demos.
- `local-markdown`: local task source.
- `local-git`: git workspace adapter (worktree prep, diff/status, and optional commit/push/PR).
- `codex-cli`: real `codex exec` adapter (read-only/workspace-write sandbox, JSONL parsing, resume). Falls back to a clear unavailable reason when the CLI is missing.
- `claude-code`: real `claude -p --output-format json` adapter (plan/acceptEdits permission modes, structured output, session resume, usage/cost). Falls back to a clear unavailable reason when the CLI is missing.

See `docs/adapters/claude-code.md` and `docs/adapters/codex-cli.md` for the execution contracts.

## Security Model

- No telemetry by default.
- Secrets are loaded from environment variables or ignored local config.
- Logs and artifacts are redacted using configured secret patterns.
- Agent and verification subprocesses can be restricted to an environment allowlist (`security.environmentAllowlist`); when set, only a minimal safe base plus allowlisted variables are exposed.
- Read-only agent states are enforced: the engine fails the run if a read-only state modifies the workspace, independent of provider sandbox flags.
- The reviewer receives the actual branch diff, changed files, and prior artifacts, so review happens against real changes.
- The default example runs without API keys.
- The engine does not commit, push, create pull requests, merge, or delete branches without explicit confirmation. Commit/push/PR during `scm.create_pr` are additionally opt-in via `scm.enablePullRequest` / `scm.enablePush` and stay a local stub by default.

## Limitations

- State uses durable JSON with atomic writes and a best-effort cross-process index lock. The state layer is intentionally isolated so SQLite can replace it later.
- Real Codex CLI and Claude Code execution depends on the local provider CLIs being installed and on their flag contracts (`codex exec` JSON/sandbox/resume, `claude -p` JSON/permission modes). `doctor` validates the required command flags before reporting an adapter available.
- Pull request creation requires `scm.enablePullRequest` plus the `gh` CLI; otherwise `scm.create_pr` records a local stub artifact.
- The read-only guard compares the workspace diff/status before and after a run; a provider that edits and perfectly reverts within a single run would not be detected.

## Roadmap

- SQLite state store.
- Broader `doctor` checks for provider auth, model access, and runtime readiness.
- GitHub issue and PR adapters beyond the `gh`-based pull request path.
- ClickUp, Linear, Jira, and GitLab adapters.
- Plugin package loading.
- Optional dashboard and webhook listener.

## License

This project is licensed under the GNU Affero General Public License v3.0 or later.

You may use, study, modify, and distribute this software under the terms of the AGPL-3.0-or-later license. If you modify this software and make it available to users over a network, you must make the corresponding source code available under the same license.

See the LICENSE file for details.
