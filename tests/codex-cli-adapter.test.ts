import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CodexCliAdapter } from "../src/adapters/agents/codex-cli-adapter";
import { ProcessRunner } from "../src/adapters/agents/claude-code-adapter";
import { ProcessResult } from "../src/core/utils";
import { AgentRunInput } from "../src/core/types";

function makeInput(overrides: Partial<AgentRunInput>, outputDirectory: string): AgentRunInput {
  return {
    role: "worker",
    prompt: "implement the plan",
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

describe("codex cli adapter", () => {
  it("runs exec with json + workspace-write sandbox and parses session id and final message", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-codex-"));
    const { runner, calls } = recordingRunner((command) => {
      if (command === "codex") {
        return {
          exitCode: 0,
          stdout: [
            JSON.stringify({ type: "session.created", session_id: "cx-1" }),
            JSON.stringify({ type: "item.completed", text: "all done" }),
          ].join("\n"),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: " M src/x.ts\n", stderr: "" };
    });

    const adapter = new CodexCliAdapter({ available: true, runner });
    const result = await adapter.startSession(makeInput({}, out));

    expect(result.status).toBe("success");
    expect(result.sessionId).toBe("cx-1");
    expect(result.textOutput).toBe("all done");
    expect(result.filesChanged).toEqual(["src/x.ts"]);

    const codexCall = calls.find((call) => call.command === "codex");
    expect(codexCall?.input).toBe("implement the plan");
    expect(codexCall?.args).toEqual([
      "exec",
      "--json",
      "-C",
      out,
      "-s",
      "workspace-write",
      "-o",
      expect.stringContaining("last-message"),
      "-",
    ]);
  });

  it("maps read-only states to the read-only sandbox", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-codex-ro-"));
    const { runner, calls } = recordingRunner(() => ({
      exitCode: 0,
      stdout: JSON.stringify({ type: "item.completed", text: "review" }),
      stderr: "",
    }));

    const adapter = new CodexCliAdapter({ available: true, runner });
    await adapter.runFresh(makeInput({ role: "reviewer", readOnly: true, sandboxMode: "read-only" }, out));

    const codexCall = calls.find((call) => call.command === "codex");
    expect(codexCall?.args).toContain("read-only");
    // No change detection for read-only runs.
    expect(calls.some((call) => call.command === "git")).toBe(false);
  });

  it("resumes by session id", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-codex-resume-"));
    const { runner, calls } = recordingRunner((command) =>
      command === "codex"
        ? { exitCode: 0, stdout: JSON.stringify({ type: "item.completed", text: "fixed" }), stderr: "" }
        : { exitCode: 0, stdout: "", stderr: "" },
    );

    const adapter = new CodexCliAdapter({ available: true, runner });
    await adapter.resumeSession("cx-prev", makeInput({}, out));

    const codexCall = calls.find((call) => call.command === "codex");
    expect(codexCall?.args.slice(0, 3)).toEqual(["exec", "resume", "--json"]);
    expect(codexCall?.args).toContain("cx-prev");
  });

  it("treats an error event as failure even when the process exits 0", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-codex-err-"));
    const { runner } = recordingRunner(() => ({
      exitCode: 0,
      stdout: [
        JSON.stringify({ type: "session.created", session_id: "cx-9" }),
        JSON.stringify({ type: "error", message: "rate limited" }),
      ].join("\n"),
      stderr: "",
    }));

    const adapter = new CodexCliAdapter({ available: true, runner });
    const result = await adapter.runFresh(makeInput({ readOnly: true }, out));

    expect(result.status).toBe("failed");
  });

  it("does not treat a benign error:false field as a failure", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-codex-benign-"));
    const { runner } = recordingRunner(() => ({
      exitCode: 0,
      stdout: [
        JSON.stringify({ type: "session.created", session_id: "cx-2" }),
        JSON.stringify({ type: "item.completed", text: "ok", error: false }),
      ].join("\n"),
      stderr: "",
    }));

    const adapter = new CodexCliAdapter({ available: true, runner });
    const result = await adapter.runFresh(makeInput({ readOnly: true }, out));

    expect(result.status).toBe("success");
  });

  it("returns a failed result when the runner throws", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "dc-codex-throw-"));
    const runner: ProcessRunner = async () => {
      throw new Error("spawn codex ENOENT");
    };

    const adapter = new CodexCliAdapter({ available: true, runner });
    const result = await adapter.runFresh(makeInput({}, out));

    expect(result.status).toBe("failed");
    expect(result.textOutput).toContain("ENOENT");
  });
});
