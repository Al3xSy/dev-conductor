import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeCodeAdapter, ProcessRunner } from "../src/adapters/agents/claude-code-adapter";
import { ProcessResult } from "../src/core/utils";
import { AgentRunInput } from "../src/core/types";

function makeInput(overrides: Partial<AgentRunInput>, outputDirectory: string): AgentRunInput {
  return {
    role: "worker",
    prompt: "do the thing",
    contextFiles: [],
    workingDirectory: outputDirectory,
    sandboxMode: "workspace-write",
    readOnly: false,
    environmentAllowlist: [],
    previousArtifacts: [],
    outputDirectory,
    metadata: { runId: "r1", stateId: "work", agentId: "worker" },
    ...overrides,
  };
}

interface RecordedCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly input?: string;
}

function recordingRunner(handler: (command: string, args: readonly string[]) => ProcessResult): {
  readonly runner: ProcessRunner;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const runner: ProcessRunner = async (command, args, options) => {
    calls.push({ command, args, input: options.input });
    return handler(command, args);
  };
  return { runner, calls };
}

describe("claude code adapter", () => {
  it("parses json output, passes prompt on stdin, and reports usage and changed files", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-claude-"));
    const { runner, calls } = recordingRunner((command) => {
      if (command === "claude") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: "implemented",
            session_id: "sess-1",
            is_error: false,
            total_cost_usd: 0.012,
            usage: { input_tokens: 100, output_tokens: 20 },
          }),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: " M src/a.ts\n?? src/b.ts\n", stderr: "" };
    });

    const adapter = new ClaudeCodeAdapter({ available: true, runner });
    const result = await adapter.startSession(makeInput({}, out));

    expect(result.status).toBe("success");
    expect(result.textOutput).toBe("implemented");
    expect(result.sessionId).toBe("sess-1");
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20, costUsd: 0.012 });
    expect(result.filesChanged).toEqual(["src/a.ts", "src/b.ts"]);

    const claudeCall = calls.find((call) => call.command === "claude");
    expect(claudeCall?.input).toBe("do the thing");
    expect(claudeCall?.args).toContain("--output-format");
    expect(claudeCall?.args).toContain("json");
    expect(claudeCall?.args).toContain("acceptEdits");
  });

  it("uses plan permission mode and skips change detection for read-only states", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-claude-ro-"));
    const { runner, calls } = recordingRunner(() => ({
      exitCode: 0,
      stdout: JSON.stringify({ result: "reviewed", session_id: "sess-2" }),
      stderr: "",
    }));

    const adapter = new ClaudeCodeAdapter({ available: true, runner });
    const result = await adapter.runFresh(makeInput({ role: "reviewer", readOnly: true, sandboxMode: "read-only" }, out));

    expect(result.status).toBe("success");
    expect(result.filesChanged).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toContain("plan");
    expect(calls[0].args).not.toContain("git");
  });

  it("treats a provider is_error result as a failure even on exit code 0", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-claude-err-"));
    const { runner } = recordingRunner(() => ({
      exitCode: 0,
      stdout: JSON.stringify({ is_error: true, result: "blocked by permissions" }),
      stderr: "",
    }));

    const adapter = new ClaudeCodeAdapter({ available: true, runner });
    const result = await adapter.runFresh(makeInput({ readOnly: true }, out));

    expect(result.status).toBe("failed");
  });

  it("resumes by explicit session id", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-claude-resume-"));
    const { runner, calls } = recordingRunner((command) =>
      command === "claude"
        ? { exitCode: 0, stdout: JSON.stringify({ result: "fixed", session_id: "sess-3" }), stderr: "" }
        : { exitCode: 0, stdout: "", stderr: "" },
    );

    const adapter = new ClaudeCodeAdapter({ available: true, runner });
    await adapter.resumeSession("prev-session", makeInput({}, out));

    const claudeCall = calls.find((call) => call.command === "claude");
    expect(claudeCall?.args).toContain("--resume");
    expect(claudeCall?.args).toContain("prev-session");
  });

  it("throws a clear error when the CLI is unavailable", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-claude-unavail-"));
    const adapter = new ClaudeCodeAdapter({ available: false, unavailableReason: "claude not found" });
    await expect(adapter.runFresh(makeInput({}, out))).rejects.toThrow("claude not found");
  });

  it("returns a failed result when the runner throws", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-claude-throw-"));
    const runner: ProcessRunner = async () => {
      throw new Error("spawn claude ENOENT");
    };
    const adapter = new ClaudeCodeAdapter({ available: true, runner });
    const result = await adapter.runFresh(makeInput({}, out));
    expect(result.status).toBe("failed");
    expect(result.textOutput).toContain("ENOENT");
  });
});
