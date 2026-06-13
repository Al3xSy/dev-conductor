# State And Runs

The first implementation stores durable JSON state and human-readable artifacts under ignored local folders:

- `.agent-runs/<run-id>/`
- `.agent-workflow/state.json`
- `.agent-workspaces/`

State files are written atomically (write-to-temp then rename) and the shared run index is updated under a best-effort cross-process lock, so concurrent runs do not produce torn or clobbered state.

`devconductor runs list` prints the recorded runs, most recent first.

The state layer is intentionally isolated so SQLite can replace JSON storage later.
