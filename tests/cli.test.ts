import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/cli";
import { WorkflowRun } from "../src/core/types";

const originalCwd = process.cwd();
const originalExitCode = process.exitCode;

afterEach(() => {
  process.chdir(originalCwd);
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
});

describe("cli", () => {
  it("loads an explicit runtime config file", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-cli-config-"));
    process.chdir(cwd);
    await writeFile(
      path.join(cwd, "custom-config.yaml"),
      `
version: 1
defaults:
  workspaceRoot: custom-workspaces
  runsRoot: custom-runs
  database: custom-state/index.json
scm:
  default:
    baseBranch: trunk
`,
      "utf8",
    );
    const logs = captureLogs();

    await main(["node", "devconductor", "--config", "custom-config.yaml", "doctor"]);

    const output = logs.join("\n");
    expect(output).toContain(`Runs root: ${path.join(cwd, "custom-runs")}`);
    expect(output).toContain(`Workspace root: ${path.join(cwd, "custom-workspaces")}`);
    expect(output).toContain(`State path: ${path.join(cwd, "custom-state", "index.json")}`);
  });

  it("does not stop already terminal runs", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-cli-stop-"));
    process.chdir(cwd);
    process.exitCode = undefined;
    const runId = "run-terminal";
    const runDir = path.join(cwd, ".agent-runs", runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, "state.json"), `${JSON.stringify(workflowRun(runId, "success"), null, 2)}\n`, "utf8");
    const logs = captureLogs();

    await main(["node", "devconductor", "stop", runId]);

    const persisted = JSON.parse(await readFile(path.join(runDir, "state.json"), "utf8")) as WorkflowRun;
    expect(logs.join("\n")).toContain("only running or paused runs can be stopped");
    expect(persisted.status).toBe("success");
    expect(process.exitCode).toBe(1);
  });
});

function captureLogs(): string[] {
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: readonly unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  return logs;
}

function workflowRun(id: string, status: WorkflowRun["status"]): WorkflowRun {
  const timestamp = "2026-05-24T00:00:00.000Z";
  return {
    id,
    workflowName: "demo",
    workflowVersion: "1",
    workflowPath: path.join(process.cwd(), "workflow.yaml"),
    taskRef: "local:task.md",
    taskTitle: "Demo",
    taskSource: "local",
    currentStateId: "done",
    status,
    previousStates: [],
    agentSessions: {},
    artifacts: [],
    humanDecisions: [],
    verificationResults: [],
    workspacePath: process.cwd(),
    branchName: "agent/demo",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}
