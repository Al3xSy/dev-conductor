import path from "node:path";
import { AgentAdapter, AgentCapabilities, AgentRunInput, AgentRunResult } from "../../core/types";
import { nowIso, writeText } from "../../core/utils";

export class MockAgentAdapter implements AgentAdapter {
  public readonly id = "mock";
  public readonly displayName = "Mock Agent";

  public capabilities(): AgentCapabilities {
    return {
      freshSessions: true,
      resumeSessions: true,
      structuredOutput: true,
      fileEditing: false,
      readOnly: true,
      riskLevel: "low",
    };
  }

  public async startSession(input: AgentRunInput): Promise<AgentRunResult> {
    return this.run("session-mock", input);
  }

  public async resumeSession(sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(sessionId || "session-mock", input);
  }

  public async runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(undefined, input);
  }

  private async run(sessionId: string | undefined, input: AgentRunInput): Promise<AgentRunResult> {
    const startedAt = nowIso();
    const stateId = input.metadata.stateId ?? "agent";
    const runId = `mock-${stateId}-${Date.now()}`;
    const textOutput = this.outputFor(input.role, stateId);
    const logsPath = path.join(input.outputDirectory, `${runId}.log`);
    await writeText(logsPath, textOutput);

    return {
      provider: this.id,
      sessionId,
      runId,
      status: "success",
      textOutput,
      structuredOutput: input.role === "reviewer" ? mockReviewJson() : undefined,
      filesChanged: [],
      logsPath,
      startedAt,
      completedAt: nowIso(),
    };
  }

  private outputFor(role: string, stateId: string): string {
    if (role === "architect") {
      return `# Mock Architect Plan

State: ${stateId}

## Task understanding

Create a safe local-first workflow orchestration CLI.

## Proposed approach

- Validate the workflow.
- Fetch local task context.
- Pause at human gates.
- Run mock worker and reviewer steps.

## Verification plan

Run build and tests.

## Ready for approval

Approve to continue to implementation.`;
    }

    if (role === "reviewer") {
      return `${JSON.stringify(mockReviewJson(), null, 2)}

Mock reviewer found no blocking issues.`;
    }

    return `# Mock Worker Output

State: ${stateId}

## Summary

Mock implementation completed without editing files.

## Files changed

No files changed by the mock adapter.

## Next recommended action

Run review or continue the workflow.`;
  }
}

function mockReviewJson() {
  return {
    approved: true,
    blocking_issues: [],
    non_blocking_issues: [],
    recommended_tests: ["npm test"],
    summary: "Mock review approved the generated workflow run.",
  };
}
