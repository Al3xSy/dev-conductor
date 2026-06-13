import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalMarkdownTaskAdapter } from "../src/adapters/tasks/local-markdown-task-adapter";
import { WorkflowEngine } from "../src/core/engine/workflow-engine";
import { AdapterRegistry } from "../src/core/registry/adapter-registry";
import { JsonStateStore } from "../src/core/state/json-state-store";
import {
  AgentAdapter,
  AgentCapabilities,
  AgentRunInput,
  AgentRunResult,
  CommitInput,
  CommitResult,
  CreatePrInput,
  DiffResult,
  PrepareWorkspaceInput,
  PullRequestResult,
  RuntimeConfig,
  ScmAdapter,
  ScmStatus,
  WorkspaceContext,
} from "../src/core/types";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

function baseConfig(cwd: string, patch: Partial<RuntimeConfig["security"]> = {}, scm?: RuntimeConfig["scm"]): RuntimeConfig {
  return {
    workspaceRoot: path.join(cwd, ".agent-workspaces"),
    runsRoot: path.join(cwd, ".agent-runs"),
    databasePath: path.join(cwd, ".agent-workflow", "state.json"),
    branchPrefix: "agent/",
    baseBranch: "main",
    verification: { lint: "", test: "", build: "" },
    security: { redactEnvPatterns: [], requireConfirmationFor: ["create_pr"], ...patch },
    scm,
  };
}

function makeEngine(cwd: string, config: RuntimeConfig, scm: ScmAdapter, agents: readonly AgentAdapter[]) {
  const registry = new AdapterRegistry();
  for (const agent of agents) {
    registry.registerAgentAdapter(agent);
  }
  registry.registerTaskSourceAdapter(new LocalMarkdownTaskAdapter(cwd));
  registry.registerScmAdapter(scm);
  const store = new JsonStateStore(config);
  return { engine: new WorkflowEngine(cwd, config, registry, store), store };
}

function passthroughWorkspace(cwd: string): WorkspaceContext {
  return { repoPath: cwd, workspacePath: cwd, baseBranch: "main", branchName: "agent/test", prepared: true };
}

class CapturingAgent implements AgentAdapter {
  public readonly id = "capturing";
  public readonly displayName = "Capturing";
  public readonly prompts: string[] = [];

  public capabilities(): AgentCapabilities {
    return { freshSessions: true, resumeSessions: true, structuredOutput: false, fileEditing: true, readOnly: false, riskLevel: "low" };
  }

  private async run(input: AgentRunInput): Promise<AgentRunResult> {
    this.prompts.push(input.prompt);
    return {
      provider: this.id,
      runId: "capturing-run",
      status: "success",
      textOutput: "ok",
      filesChanged: [],
      logsPath: path.join(input.outputDirectory, "capturing.log"),
      startedAt: TIMESTAMP,
      completedAt: TIMESTAMP,
    };
  }

  public startSession(input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(input);
  }

  public resumeSession(_sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(input);
  }

  public runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(input);
  }
}

class ReadOnlyAgent extends CapturingAgent {
  public override readonly id = "ro-agent";
}

/** Writes a secret into an extra provider file and reports it via additionalArtifacts. */
class LeakyArtifactAgent implements AgentAdapter {
  public readonly id = "leaky";
  public readonly displayName = "Leaky";
  public constructor(private readonly secretValue: string) {}

  public capabilities(): AgentCapabilities {
    return { freshSessions: true, resumeSessions: true, structuredOutput: false, fileEditing: true, readOnly: false, riskLevel: "low" };
  }

  private async run(input: AgentRunInput): Promise<AgentRunResult> {
    const extra = path.join(input.outputDirectory, "provider-last-message.txt");
    await writeFile(extra, `final provider message containing ${this.secretValue}\n`, "utf8");
    return {
      provider: this.id,
      runId: "leaky-run",
      status: "success",
      textOutput: "done",
      filesChanged: [],
      logsPath: path.join(input.outputDirectory, "leaky.log"),
      additionalArtifacts: [extra],
      startedAt: TIMESTAMP,
      completedAt: TIMESTAMP,
    };
  }

  public startSession(input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(input);
  }

  public resumeSession(_sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(input);
  }

  public runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    return this.run(input);
  }
}

/** Returns an empty diff first, then a changed diff, to simulate a workspace mutation. */
class ChangingScm implements ScmAdapter {
  public readonly id = "local-git";
  private diffCalls = 0;
  public constructor(private readonly cwd: string, private readonly mutate: boolean) {}

  public async prepareWorkspace(_input: PrepareWorkspaceInput): Promise<WorkspaceContext> {
    return passthroughWorkspace(this.cwd);
  }

  public async getDiff(): Promise<DiffResult> {
    this.diffCalls += 1;
    const changed = this.mutate && this.diffCalls > 1;
    return changed
      ? { stat: "1 file changed", patch: "diff --git a/x b/x\n+changed", changedFiles: ["x"] }
      : { stat: "(empty)", patch: "", changedFiles: [] };
  }

  public async getStatus(): Promise<ScmStatus> {
    return { branchName: "agent/test", statusText: "clean", changedFiles: [] };
  }
}

class DiffScm implements ScmAdapter {
  public readonly id = "local-git";
  public constructor(private readonly cwd: string) {}

  public async prepareWorkspace(): Promise<WorkspaceContext> {
    return passthroughWorkspace(this.cwd);
  }

  public async getDiff(): Promise<DiffResult> {
    return { stat: "1 file changed", patch: "PATCH_BODY_XYZ", changedFiles: ["src/changed.ts"] };
  }

  public async getStatus(): Promise<ScmStatus> {
    return { branchName: "agent/test", statusText: "M src/changed.ts", changedFiles: ["src/changed.ts"] };
  }
}

class RecordingPrScm implements ScmAdapter {
  public readonly id = "local-git";
  public committed = false;
  public pushed = false;
  public constructor(private readonly cwd: string) {}

  public async prepareWorkspace(): Promise<WorkspaceContext> {
    return passthroughWorkspace(this.cwd);
  }

  public async getDiff(): Promise<DiffResult> {
    return { stat: "(empty)", patch: "", changedFiles: [] };
  }

  public async getStatus(): Promise<ScmStatus> {
    return { branchName: "agent/test", statusText: "clean", changedFiles: [] };
  }

  public async commit(_input: CommitInput): Promise<CommitResult> {
    this.committed = true;
    return { sha: "abc123" };
  }

  public async push(): Promise<{ remote: string }> {
    this.pushed = true;
    return { remote: "origin" };
  }

  public async createPullRequest(_input: CreatePrInput): Promise<PullRequestResult> {
    return { url: "https://example.test/pr/1" };
  }
}

async function writeWorkflow(cwd: string, fileName: string, body: string): Promise<void> {
  await writeFile(path.join(cwd, fileName), body, "utf8");
}

const savedEnv: Record<string, string | undefined> = {};
afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
    delete savedEnv[key];
  }
});

describe("engine read-only enforcement", () => {
  const reviewWorkflow = `
name: ro
version: 1
agents:
  reviewer:
    provider: ro-agent
    role: reviewer
states:
  - id: fetch
    type: task.fetch
  - id: review
    type: agent.run
    agent: reviewer
    prompt: prompt.md
    read_only: true
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: review
  review:
    default: done
`;

  it("fails when a read-only state modifies the workspace", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-ro-fail-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeFile(path.join(cwd, "prompt.md"), "Review {{taskTitle}}", "utf8");
    await writeWorkflow(cwd, "workflow.yaml", reviewWorkflow);
    const { engine } = makeEngine(cwd, baseConfig(cwd), new ChangingScm(cwd, true), [new ReadOnlyAgent()]);

    const result = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("modified the workspace");
  });

  it("succeeds when a read-only state leaves the workspace unchanged", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-ro-ok-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeFile(path.join(cwd, "prompt.md"), "Review {{taskTitle}}", "utf8");
    await writeWorkflow(cwd, "workflow.yaml", reviewWorkflow);
    const { engine } = makeEngine(cwd, baseConfig(cwd), new ChangingScm(cwd, false), [new ReadOnlyAgent()]);

    const result = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });

    expect(result.status).toBe("success");
  });
});

describe("engine diff injection", () => {
  it("feeds the branch diff, changed files, and status into the agent prompt", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-diff-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeFile(
      path.join(cwd, "prompt.md"),
      "Files: {{changedFiles}}\nDiff: {{diff}}\nStatus: {{gitStatus}}",
      "utf8",
    );
    await writeWorkflow(
      cwd,
      "workflow.yaml",
      `
name: diff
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
    );
    const agent = new CapturingAgent();
    const { engine } = makeEngine(cwd, baseConfig(cwd), new DiffScm(cwd), [agent]);

    const result = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });

    expect(result.status).toBe("success");
    expect(agent.prompts[0]).toContain("src/changed.ts");
    expect(agent.prompts[0]).toContain("PATCH_BODY_XYZ");
    expect(agent.prompts[0]).toContain("M src/changed.ts");
  });
});

describe("engine additional artifact redaction", () => {
  it("redacts provider additional artifacts such as a last-message file", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-extra-"));
    savedEnv.DC_RA_TOKEN = process.env.DC_RA_TOKEN;
    process.env.DC_RA_TOKEN = "leaked-secret-value";
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeFile(path.join(cwd, "prompt.md"), "Work {{taskTitle}}", "utf8");
    await writeWorkflow(
      cwd,
      "workflow.yaml",
      `
name: extra
version: 1
agents:
  worker:
    provider: leaky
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
    );
    const config = baseConfig(cwd, { redactEnvPatterns: ["TOKEN"] });
    const { engine } = makeEngine(cwd, config, new DiffScm(cwd), [new LeakyArtifactAgent("leaked-secret-value")]);

    const result = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });

    expect(result.status).toBe("success");
    const extra = result.artifacts.find((artifact) => artifact.endsWith("provider-last-message.txt"));
    expect(extra).toBeDefined();
    const content = await readFile(extra as string, "utf8");
    expect(content).not.toContain("leaked-secret-value");
    expect(content).toContain("[REDACTED]");
  });
});

describe("engine environment allowlist", () => {
  it("hides non-allowlisted environment variables from verification commands", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-env-"));
    savedEnv.DC_SECRET_VALUE = process.env.DC_SECRET_VALUE;
    process.env.DC_SECRET_VALUE = "supersecret";
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeWorkflow(
      cwd,
      "workflow.yaml",
      `
name: env
version: 1
agents:
  worker:
    provider: capturing
    role: worker
states:
  - id: fetch
    type: task.fetch
  - id: verify
    type: command.run
    commands:
      - name: echo
        run: node -e "console.log(process.env.DC_SECRET_VALUE || 'EMPTY')"
  - id: done
    type: terminal.success
transitions:
  fetch:
    default: verify
  verify:
    default: done
`,
    );
    const config = baseConfig(cwd, { environmentAllowlist: ["DC_ALLOWED"] });
    const { engine } = makeEngine(cwd, config, new DiffScm(cwd), [new CapturingAgent()]);

    const result = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });

    expect(result.status).toBe("success");
    const output = result.verificationResults[0]?.results[0]?.output ?? "";
    expect(output).not.toContain("supersecret");
    expect(output.trim()).toBe("EMPTY");
  });
});

describe("engine create_pr", () => {
  const prWorkflow = `
name: pr
version: 1
agents:
  worker:
    provider: capturing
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
`;

  it("commits and opens a pull request when enabled", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-pr-on-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeWorkflow(cwd, "workflow.yaml", prWorkflow);
    const scm = new RecordingPrScm(cwd);
    const { engine } = makeEngine(
      cwd,
      baseConfig(cwd, {}, { remote: "origin", enablePush: false, enablePullRequest: true }),
      scm,
      [new CapturingAgent()],
    );

    const paused = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });
    expect(paused.status).toBe("paused");

    const done = await engine.resume({ runId: paused.id, choice: "approve" });
    expect(done.status).toBe("success");
    expect(done.prUrl).toBe("https://example.test/pr/1");
    expect(scm.committed).toBe(true);
    // Opening a PR pushes the branch first, even though enablePush is false.
    expect(scm.pushed).toBe(true);
    expect(done.artifacts.map((artifact) => path.basename(artifact))).toContain("create-pr.md");
  });

  it("falls back to a stub when pull requests are not enabled", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dc-pr-off-"));
    await writeFile(path.join(cwd, "task.md"), "# Demo\n\nBody.\n", "utf8");
    await writeWorkflow(cwd, "workflow.yaml", prWorkflow);
    const scm = new RecordingPrScm(cwd);
    const { engine } = makeEngine(
      cwd,
      baseConfig(cwd, {}, { remote: "origin", enablePush: false, enablePullRequest: false }),
      scm,
      [new CapturingAgent()],
    );

    const paused = await engine.start({ workflowPath: "workflow.yaml", taskRef: "local:task.md", repoPath: cwd });
    const done = await engine.resume({ runId: paused.id, choice: "approve" });

    expect(done.status).toBe("success");
    expect(done.prUrl).toBeUndefined();
    expect(scm.committed).toBe(false);
    expect(done.artifacts.map((artifact) => path.basename(artifact))).toContain("create-pr-stub.md");
  });
});
