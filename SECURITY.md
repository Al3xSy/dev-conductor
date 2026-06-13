# Security

Dev Conductor is local-first and has no telemetry by default.

Report security-sensitive issues privately using the repository security reporting features once the project is hosted.

Security expectations:

- Never commit `.env` files or local config with secrets.
- Keep all examples fake.
- Redact secrets from logs and run artifacts.
- Require explicit confirmation before destructive shell commands, commits, pushes, pull requests, merges, branch deletion, or external task-manager writes.
- Restrict subprocess environments with `security.environmentAllowlist` when running untrusted prompts; only a minimal safe base plus allowlisted variables are exposed to agents and verification commands.
- Read-only agent states must not modify the workspace. The engine enforces this by comparing the workspace diff/status before and after the run and failing on any change.
- Keep commit/push/pull-request behavior opt-in (`scm.enablePullRequest`, `scm.enablePush`); the default `scm.create_pr` only records a local stub.
