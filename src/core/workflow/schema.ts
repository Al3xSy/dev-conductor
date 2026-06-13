export const workflowJsonSchema: Record<string, unknown> = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["name", "version", "agents", "states", "transitions"],
  properties: {
    name: { type: "string", minLength: 1 },
    version: { anyOf: [{ type: "string", minLength: 1 }, { type: "number" }] },
    inputs: { type: "object", additionalProperties: true },
    agents: {
      type: "object",
      minProperties: 1,
      additionalProperties: {
        type: "object",
        required: ["provider", "role"],
        additionalProperties: true,
        properties: {
          provider: { type: "string", minLength: 1 },
          role: { type: "string", minLength: 1 },
          mode: { type: "string" },
        },
      },
    },
    states: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["id", "type"],
        additionalProperties: true,
        properties: {
          id: { type: "string", minLength: 1 },
          type: {
            enum: [
              "task.fetch",
              "agent.run",
              "command.run",
              "gate.human",
              "scm.create_pr",
              "terminal.success",
              "terminal.paused",
              "terminal.failed",
            ],
          },
          agent: { type: "string" },
          prompt: { type: "string" },
          fresh_session: { type: "boolean" },
          resume_session: { type: "boolean" },
          read_only: { type: "boolean" },
          message: { type: "string" },
          options: {
            type: "array",
            minItems: 1,
            items: { type: "string", minLength: 1 },
          },
          commands: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "run"],
              additionalProperties: false,
              properties: {
                name: { type: "string", minLength: 1 },
                run: { type: "string" },
                optional: { type: "boolean" },
              },
            },
          },
          requires_confirmation: { type: "boolean" },
        },
      },
    },
    transitions: {
      type: "object",
      minProperties: 1,
      additionalProperties: {
        anyOf: [
          { type: "string", minLength: 1 },
          {
            type: "object",
            minProperties: 1,
            additionalProperties: { type: "string", minLength: 1 },
          },
        ],
      },
    },
  },
};
