# Human Gates

Human gates pause workflow execution until a person chooses what happens next.

Gate decisions are persisted in run state and recorded in the append-only event log. The default option should be the safest available choice, usually `stop`.
