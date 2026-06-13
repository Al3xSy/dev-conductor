import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonStateStore } from "../src/core/state/json-state-store";
import { RuntimeConfig, WorkflowRun } from "../src/core/types";

function makeConfig(cwd: string): RuntimeConfig {
  return {
    workspaceRoot: path.join(cwd, ".agent-workspaces"),
    runsRoot: path.join(cwd, ".agent-runs"),
    databasePath: path.join(cwd, ".agent-workflow", "state.json"),
    branchPrefix: "agent/",
    baseBranch: "main",
    verification: { lint: "", test: "", build: "" },
    security: { redactEnvPatterns: [], requireConfirmationFor: [] },
  };
}

function makeRun(id: string): WorkflowRun {
  return {
    id,
    workflowName: "demo",
    workflowVersion: "1",
    workflowPath: "/tmp/workflow.yaml",
    taskRef: "local:task.md",
    taskTitle: `Task ${id}`,
    taskSource: "local",
    currentStateId: "fetch",
    status: "running",
    previousStates: [],
    agentSessions: {},
    artifacts: [],
    humanDecisions: [],
    verificationResults: [],
    workspacePath: "/tmp/ws",
    branchName: "agent/demo",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("json state store", () => {
  it("returns an empty list before any runs are written", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-store-empty-"));
    const store = new JsonStateStore(makeConfig(cwd));
    expect(await store.list()).toEqual([]);
  });

  it("records all runs in the index even under concurrent writes", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-store-concurrent-"));
    const store = new JsonStateStore(makeConfig(cwd));
    const ids = ["a", "b", "c", "d", "e"];

    await Promise.all(ids.map((id) => store.write(makeRun(id))));

    const list = await store.list();
    expect(list.map((entry) => entry.id).sort()).toEqual(ids);
    expect(list.every((entry) => entry.status === "running")).toBe(true);
  });

  it("round-trips a single run", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-store-roundtrip-"));
    const store = new JsonStateStore(makeConfig(cwd));
    await store.write(makeRun("only"));
    const read = await store.read("only");
    expect(read?.id).toBe("only");
    expect(read?.taskTitle).toBe("Task only");
  });
});
