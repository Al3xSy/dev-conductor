# Workflows

Workflows are YAML documents that define states, transitions, agents, gates, commands, and terminal outcomes.

Every workflow is validated with JSON Schema before execution. Dev Conductor also performs semantic checks for duplicate state ids, unknown agents, missing prompts, missing gate options, and invalid transition targets.

The first supported workflow shape is `architect -> approve -> worker -> verify -> reviewer -> decision`.
