# Agents

Agents are selected through provider adapters. Core workflow logic does not know how Codex, Claude, API providers, or mock agents work internally.

The MVP includes a mock adapter for tests and demos, plus real Codex CLI and Claude Code adapters that normalize provider execution (sandbox/permission mode, structured output, session resume, usage, and changed files) into the shared result contract.

## Sessions

Some providers support persistent sessions. Dev Conductor should treat that as adapter-owned metadata:

- worker states may resume a prior provider session when the workflow asks for it
- reviewer states should usually start fresh read-only sessions
- missing or degraded resume behavior should be recorded in run state
- provider session ids should be persisted only as local run metadata

The engine should not depend on one provider's session model. Adapters should map provider-specific resume behavior into the common run result contract.

## Runtime Policy

Provider adapters execute prompts inside the selected runtime. Local policy files, installed skills, sandbox modes, and runtime-specific hooks should remain owned by that runtime and by the target repository instructions. Dev Conductor should pass clear prompt context and safe execution settings, not hardcode provider-specific skill routing.
