import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MockAgentAdapter } from "../src/adapters/agents/mock-agent-adapter";
import { ShellCommandAgentAdapter } from "../src/adapters/agents/shell-command-agent-adapter";
import { LocalMarkdownTaskAdapter } from "../src/adapters/tasks/local-markdown-task-adapter";
import { WorkflowEngine } from "../src/core/engine/workflow-engine";
import { AdapterRegistry } from "../src/core/registry/adapter-registry";
import { JsonStateStore } from "../src/core/state/json-state-store";
import {
  AgentAdapter,
  AgentCapabilities,
  AgentRunInput,
  AgentRunResult,
  RuntimeConfig,
  ScmAdapter,
} from "../src/core/types";

describe("workflow engine", () => {
  it("runs to a human gate and resumes with mock agents", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-engine-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(
      path.join(cwd, "prompt.md"),
      "Task: {{taskTitle}}\n{{taskContext}}\n",
      "utf8",
    );
    await writeFile(
      path.join(cwd, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  architect:
    provider: mock
    role: architect
  worker:
    provider: mock
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: plan
    type: agent.run
    agent: architect
    prompt: prompt.md
  - id: approve
    type: gate.human
    message: approve?
    options:
      - approve
      - stop
  - id: work
    type: agent.run
    agent: worker
    prompt: prompt.md
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: plan
  plan:
    default: approve
  approve:
    approve: work
    stop: paused
  work:
    default: done
`,
      "utf8",
    );

    const { engine } = createTestEngine(cwd);

    const paused = await engine.start({
      workflowPath: "workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
      agentOverride: "mock",
    });

    expect(paused.status).toBe("paused");
    expect(paused.currentStateId).toBe("approve");

    const done = await engine.resume({ runId: paused.id, choice: "approve" });
    expect(done.status).toBe("success");
    expect(done.currentStateId).toBe("done");
  });

  it("fails the run when an agent adapter reports failure", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-agent-fail-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(path.join(cwd, "prompt.md"), "Task: {{taskTitle}}\n", "utf8");
    await writeFile(
      path.join(cwd, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  worker:
    provider: failing
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: work
    type: agent.run
    agent: worker
    prompt: prompt.md
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: work
  work:
    default: done
`,
      "utf8",
    );

    const { engine } = createTestEngine(cwd, [new FailingAgentAdapter()]);

    const result = await engine.start({
      workflowPath: "workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
    });

    expect(result.status).toBe("failed");
    expect(result.currentStateId).toBe("work");
    expect(result.error).toContain("completed with status");
  });

  it("fails the run when a required verification command fails", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-command-fail-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(
      path.join(cwd, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  worker:
    provider: mock
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: verify
    type: command.run
    commands:
      - name: required-test
        run: node -e "process.exit(2)"
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: verify
  verify:
    default: done
`,
      "utf8",
    );

    const { engine } = createTestEngine(cwd);

    const result = await engine.start({
      workflowPath: "workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
    });

    expect(result.status).toBe("failed");
    expect(result.verificationResults).toHaveLength(1);
    expect(result.error).toContain("required-test exited with 2");
  });

  it("continues when an optional verification command fails", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-command-optional-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(
      path.join(cwd, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  worker:
    provider: mock
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: verify
    type: command.run
    commands:
      - name: optional-test
        run: node -e "process.exit(2)"
        optional: true
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: verify
  verify:
    default: done
`,
      "utf8",
    );

    const { engine } = createTestEngine(cwd);

    const result = await engine.start({
      workflowPath: "workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
    });

    expect(result.status).toBe("success");
    expect(result.verificationResults[0]?.results[0]?.exitCode).toBe(2);
  });

  it("redacts configured secrets from persisted agent and verification output", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-redaction-"));
    const secretKey = "DEV_CONDUCTOR_TEST_TOKEN";
    const secretValue = "do-not-persist-this-token";
    const previousSecret = process.env[secretKey];
    process.env[secretKey] = secretValue;

    try {
      await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
      await writeFile(path.join(cwd, "prompt.md"), "Task: {{taskTitle}}\n", "utf8");
      await writeFile(
        path.join(cwd, "workflow.yaml"),
        `
name: demo
version: 1
agents:
  worker:
    provider: shell-leak
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: work
    type: agent.run
    agent: worker
    prompt: prompt.md
  - id: verify
    type: command.run
    commands:
      - name: echo-secret
        run: node -e "console.log(process.env.${secretKey})"
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: work
  work:
    default: verify
  verify:
    default: done
`,
        "utf8",
      );

      const shellAgent = new ShellCommandAgentAdapter({
        id: "shell-leak",
        displayName: "Shell Leak",
        commandTemplate: `node -e "console.log(process.env.${secretKey})"`,
        available: true,
      });
      const { engine } = createTestEngine(cwd, [shellAgent]);

      const result = await engine.start({
        workflowPath: "workflow.yaml",
        taskRef: "local:task.md",
        repoPath: cwd,
      });

      expect(result.status).toBe("success");
      const persistedArtifacts = await Promise.all(result.artifacts.map((artifact) => readFile(artifact, "utf8")));
      expect(persistedArtifacts.join("\n")).not.toContain(secretValue);
      expect(persistedArtifacts.join("\n")).toContain("[REDACTED]");
      expect(result.verificationResults[0]?.results[0]?.output).toBe("[REDACTED]\n");
    } finally {
      if (previousSecret === undefined) {
        delete process.env[secretKey];
      } else {
        process.env[secretKey] = previousSecret;
      }
    }
  });

  it("does not resume stopped runs", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-stopped-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(path.join(cwd, "prompt.md"), "Task: {{taskTitle}}\n", "utf8");
    await writeFile(
      path.join(cwd, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  worker:
    provider: mock
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: approve
    type: gate.human
    options:
      - approve
      - stop
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: approve
  approve:
    approve: done
    stop: paused
`,
      "utf8",
    );
    const { engine, store } = createTestEngine(cwd);
    const paused = await engine.start({
      workflowPath: "workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
    });
    await store.update(paused, { status: "stopped" });

    await expect(engine.resume({ runId: paused.id, choice: "approve" })).rejects.toThrow("only paused");
  });

  it("resolves prompt paths relative to the workflow file before falling back to cwd", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-prompt-path-"));
    const workflowDir = path.join(cwd, "flows");
    await mkdir(workflowDir);
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(path.join(cwd, "prompt.md"), "cwd prompt", "utf8");
    await writeFile(path.join(workflowDir, "prompt.md"), "workflow prompt: {{taskTitle}}", "utf8");
    await writeFile(
      path.join(workflowDir, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  worker:
    provider: capturing
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: work
    type: agent.run
    agent: worker
    prompt: prompt.md
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: work
  work:
    default: done
`,
      "utf8",
    );
    const adapter = new CapturingAgentAdapter();
    const { engine } = createTestEngine(cwd, [adapter]);

    const result = await engine.start({
      workflowPath: "flows/workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
    });

    expect(result.status).toBe("success");
    expect(adapter.prompts[0]).toContain("workflow prompt: Demo");
  });

  it("pauses before confirmed pull request creation and continues after approval", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-pr-confirm-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nTask body.\n", "utf8");
    await writeFile(
      path.join(cwd, "workflow.yaml"),
      `
name: demo
version: 1
agents:
  worker:
    provider: mock
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: create_pr
    type: scm.create_pr
    requires_confirmation: true
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: create_pr
  create_pr:
    default: done
`,
      "utf8",
    );
    const { engine } = createTestEngine(cwd);

    const paused = await engine.start({
      workflowPath: "workflow.yaml",
      taskRef: "local:task.md",
      repoPath: cwd,
    });
    expect(paused.status).toBe("paused");
    expect(paused.currentStateId).toBe("create_pr");

    const result = await engine.resume({ runId: paused.id, choice: "approve" });
    expect(result.status).toBe("success");
    expect(result.currentStateId).toBe("done");
    expect(result.humanDecisions).toContainEqual(
      expect.objectContaining({
        stateId: "create_pr",
        choice: "approve",
      }),
    );
    expect(result.artifacts.map((artifact) => path.basename(artifact))).toContain("create-pr-stub.md");
  });
});

function createTestEngine(cwd: string, agents: readonly AgentAdapter[] = [new MockAgentAdapter()]) {
  const config: RuntimeConfig = {
    workspaceRoot: path.join(cwd, ".agent-workspaces"),
    runsRoot: path.join(cwd, ".agent-runs"),
    databasePath: path.join(cwd, ".agent-workflow", "state.json"),
    branchPrefix: "agent/",
    baseBranch: "main",
    verification: {
      lint: "",
      test: "",
      build: "",
    },
    security: {
      redactEnvPatterns: ["TOKEN"],
      requireConfirmationFor: ["create_pr"],
    },
  };
  const registry = new AdapterRegistry();
  for (const agent of agents) {
    registry.registerAgentAdapter(agent);
  }
  registry.registerTaskSourceAdapter(new LocalMarkdownTaskAdapter(cwd));
  registry.registerScmAdapter(new FakeScmAdapter(cwd));
  const store = new JsonStateStore(config);
  const engine = new WorkflowEngine(cwd, config, registry, store);
  return { config, engine, registry, store };
}

class FakeScmAdapter implements ScmAdapter {
  public readonly id = "local-git";

  public constructor(private readonly cwd: string) {}

  public async prepareWorkspace() {
    return {
      repoPath: this.cwd,
      workspacePath: this.cwd,
      baseBranch: "main",
      branchName: "agent/test",
      prepared: true,
    };
  }

  public async getDiff() {
    return {
      stat: "(empty)",
      patch: "",
      changedFiles: [],
    };
  }

  public async getStatus() {
    return {
      branchName: "agent/test",
      statusText: "clean",
      changedFiles: [],
    };
  }
}

class FailingAgentAdapter implements AgentAdapter {
  public readonly id = "failing";
  public readonly displayName = "Failing Agent";

  public capabilities(): AgentCapabilities {
    return {
      freshSessions: true,
      resumeSessions: true,
      structuredOutput: false,
      fileEditing: false,
      readOnly: true,
      riskLevel: "low",
    };
  }

  public async startSession(input: AgentRunInput): Promise<AgentRunResult> {
    return this.failedResult(input);
  }

  public async resumeSession(_sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    return this.failedResult(input);
  }

  public async runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    return this.failedResult(input);
  }

  private async failedResult(input: AgentRunInput): Promise<AgentRunResult> {
    const logsPath = path.join(input.outputDirectory, "failing-agent.log");
    await writeFile(logsPath, "Agent failed.", "utf8");
    const timestamp = new Date().toISOString();
    return {
      provider: this.id,
      runId: "failing-agent-run",
      status: "failed",
      textOutput: "Agent failed.",
      filesChanged: [],
      logsPath,
      startedAt: timestamp,
      completedAt: timestamp,
    };
  }
}

class CapturingAgentAdapter extends MockAgentAdapter {
  public override readonly id = "capturing";
  public readonly prompts: string[] = [];

  public override async startSession(input: AgentRunInput): Promise<AgentRunResult> {
    this.prompts.push(input.prompt);
    return super.startSession(input);
  }

  public override async resumeSession(sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    this.prompts.push(input.prompt);
    return super.resumeSession(sessionId, input);
  }

  public override async runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    this.prompts.push(input.prompt);
    return super.runFresh(input);
  }
}
