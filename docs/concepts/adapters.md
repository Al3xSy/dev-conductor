# Adapters

Adapters plug external systems into Dev Conductor:

- agent adapters run model or CLI providers
- task source adapters load task context
- SCM adapters prepare workspaces and inspect diffs

Adapters declare capabilities and risk levels so workflows and doctor checks can explain what is available.

## Agent Adapter Contract

Agent adapters hide provider-specific CLI/API behavior behind a shared result shape. A provider adapter should normalize:

- rendered prompt input
- working directory or workspace path
- sandbox/read-only mode
- provider session id
- raw provider log path
- final assistant message path
- parsed final assistant message
- changed files, when the provider can report them
- provider failures, including structured error output that may appear even when a process exits `0`

The workflow engine should reason about adapter results, not provider flags. Provider-specific flags such as Codex `exec` options or Claude permission modes belong inside their adapters and docs.

## Doctor And Capability Checks

Adapters should expose enough capability metadata for `doctor` to explain whether the local runtime is usable. For CLI-backed adapters, command availability is only the first check. Real provider execution should also verify required flags and fail early with a clear unavailable reason when the local CLI version does not support the expected execution contract.

## Safe Task Writes

Task source adapters that can write back to external systems must validate write targets before changing state. For status updates, the adapter should discover the valid statuses for the task's List or project first and skip the write if the desired status is not available.
