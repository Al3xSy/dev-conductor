import { describe, expect, it } from "vitest";
import { validateWorkflowYaml } from "../src/core/workflow/loader";

describe("workflow validation", () => {
  it("accepts a minimal valid workflow", () => {
    const result = validateWorkflowYaml(`
name: demo
version: 1
agents:
  architect:
    provider: mock
    role: architect
states:
  - id: fetch
    type: task.fetch
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: done
`);

    expect(result.valid).toBe(true);
    expect(result.workflow?.name).toBe("demo");
  });

  it("rejects unknown transition targets", () => {
    const result = validateWorkflowYaml(`
name: demo
version: 1
agents:
  architect:
    provider: mock
    role: architect
states:
  - id: fetch
    type: task.fetch
transitions:
  fetch:
    default: missing
`);

    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("unknown state");
  });
});
