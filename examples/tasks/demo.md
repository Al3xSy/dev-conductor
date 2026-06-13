# Demo task: add a safe mock workflow run

Build a local-first workflow run that can execute with the mock agent provider and pause at human approval gates.

The demo must not require API keys or real external services.

Acceptance criteria:

- The workflow validates successfully.
- The mock architect produces a plan.
- The workflow pauses for plan approval.
- After approval, the mock worker and reviewer run.
- The workflow pauses for review decision.
- State and artifacts are written under ignored local run directories.
