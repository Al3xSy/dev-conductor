import path from "node:path";
import {
  AgentRunInput,
  DiffResult,
  RuntimeConfig,
  ScmAdapter,
  ScmStatus,
  TaskContext,
  VerificationCommandResult,
  VerificationResult,
  WorkflowDefinition,
  WorkflowRun,
  WorkflowState,
  WorkspaceContext,
} from "../types";
import { EventLog } from "../events/event-log";
import { AdapterRegistry } from "../registry/adapter-registry";
import { buildRedactor, commandLooksDestructive } from "../security/redaction";
import { JsonStateStore } from "../state/json-state-store";
import {
  buildAllowlistedEnv,
  compactLines,
  createRunId,
  ensureDir,
  fileExists,
  hashString,
  nowIso,
  readText,
  renderTemplate,
  resolveFrom,
  runShellCommand,
  writeText,
} from "../utils";

const SCM_ADAPTER_ID = "local-git";
const EMPTY_DIFF: DiffResult = { stat: "(empty)", patch: "", changedFiles: [] };
const EMPTY_STATUS: ScmStatus = { branchName: "", statusText: "clean", changedFiles: [] };
import { firstState, loadWorkflowFile, stateById } from "../workflow/loader";

export interface EngineRunOptions {
  readonly workflowPath: string;
  readonly taskRef: string;
  readonly repoPath: string;
  readonly agentOverride?: string;
}

export interface EngineResumeOptions {
  readonly runId: string;
  readonly choice?: string;
}

export class WorkflowEngine {
  public constructor(
    private readonly cwd: string,
    private readonly config: RuntimeConfig,
    private readonly registry: AdapterRegistry,
    private readonly store: JsonStateStore,
  ) {}

  public async start(options: EngineRunOptions): Promise<WorkflowRun> {
    const workflowResult = await loadWorkflowFile(resolveFrom(this.cwd, options.workflowPath));
    if (!workflowResult.valid || !workflowResult.workflow) {
      throw new Error(`Workflow is invalid:\n${workflowResult.errors.join("\n")}`);
    }

    const workflow = workflowResult.workflow;
    const workflowPath = resolveFrom(this.cwd, options.workflowPath);
    const runId = createRunId("dc");
    const runDir = this.store.runDir(runId);
    await ensureDir(runDir);

    const task = await this.fetchTask(options.taskRef);
    await writeText(path.join(runDir, "task.md"), formatTaskMarkdown(task));
    await writeText(path.join(runDir, "workflow.yaml"), await readText(workflowPath));

    const scm = this.registry.getScmAdapter("local-git");
    const workspace = await scm.prepareWorkspace({
      repoPath: resolveFrom(this.cwd, options.repoPath),
      runId,
      baseBranch: this.config.baseBranch,
      branchPrefix: this.config.branchPrefix,
      workspaceRoot: this.config.workspaceRoot,
    });

    const createdAt = nowIso();
    const run: WorkflowRun = {
      id: runId,
      workflowName: workflow.name,
      workflowVersion: String(workflow.version),
      workflowPath,
      taskRef: options.taskRef,
      taskTitle: task.title,
      taskSource: task.source,
      agentProviderOverride: options.agentOverride,
      currentStateId: firstState(workflow).id,
      status: "running",
      previousStates: [],
      agentSessions: {},
      artifacts: [path.join(runDir, "task.md"), path.join(runDir, "workflow.yaml")],
      humanDecisions: [],
      verificationResults: [],
      workspacePath: workspace.workspacePath,
      branchName: workspace.branchName,
      createdAt,
      updatedAt: createdAt,
    };

    const persisted = await this.store.write(run);
    await this.eventLog(runId).append({
      type: "run.started",
      runId,
      message: `Started workflow ${workflow.name}`,
      timestamp: nowIso(),
    });

    return this.executeUntilPause(persisted, workflow, workspace, {
      agentOverride: options.agentOverride,
    });
  }

  public async resume(options: EngineResumeOptions): Promise<WorkflowRun> {
    const run = await this.store.read(options.runId);
    if (!run) {
      throw new Error(`Run not found: ${options.runId}`);
    }
    if (run.status !== "paused") {
      throw new Error(`Run ${options.runId} is ${run.status}; only paused runs can be resumed.`);
    }

    const workflowResult = await loadWorkflowFile(run.workflowPath);
    if (!workflowResult.valid || !workflowResult.workflow) {
      throw new Error(`Saved workflow is invalid:\n${workflowResult.errors.join("\n")}`);
    }

    const workspace: WorkspaceContext = {
      repoPath: run.workspacePath,
      workspacePath: run.workspacePath,
      baseBranch: this.config.baseBranch,
      branchName: run.branchName,
      prepared: true,
    };

    return this.executeUntilPause(
      {
        ...run,
        status: "running",
      },
      workflowResult.workflow,
      workspace,
      {
        agentOverride: run.agentProviderOverride,
        choice: options.choice,
      },
    );
  }

  private async executeUntilPause(
    initialRun: WorkflowRun,
    workflow: WorkflowDefinition,
    workspace: WorkspaceContext,
    options: { readonly agentOverride?: string; readonly choice?: string },
  ): Promise<WorkflowRun> {
    let run = await this.store.write(initialRun);
    let nextChoice = options.choice;

    for (;;) {
      if (run.status !== "running") {
        return run;
      }

      const state = stateById(workflow, run.currentStateId);
      if (!state) {
        return this.fail(run, `Unknown workflow state: ${run.currentStateId}`);
      }

      await this.eventLog(run.id).append({
        type: "state.entered",
        runId: run.id,
        stateId: state.id,
        timestamp: nowIso(),
      });

      if (state.type === "terminal.success") {
        return this.finish(run, "success");
      }
      if (state.type === "terminal.paused") {
        return this.pause(run, state.id, "Workflow paused.");
      }
      if (state.type === "terminal.failed") {
        return this.fail(run, "Workflow entered failure terminal state.");
      }

      if (state.type === "gate.human") {
        if (!nextChoice) {
          return this.pause(run, state.id, state.message ?? "Human decision required.");
        }
        if (!state.options?.includes(nextChoice)) {
          return this.fail(run, `Invalid choice "${nextChoice}" for gate "${state.id}".`);
        }
        run = await this.recordDecision(run, state, nextChoice);
        const transitionTarget = resolveTransition(workflow, state, nextChoice);
        nextChoice = undefined;
        run = await this.moveTo(run, state.id, transitionTarget);
        continue;
      }

      if (state.type === "task.fetch") {
        const target = resolveTransition(workflow, state, "default");
        run = await this.moveTo(run, state.id, target);
        continue;
      }

      if (state.type === "agent.run") {
        run = await this.runAgentState(run, workflow, state, workspace, options.agentOverride);
        if (run.status !== "running") {
          return run;
        }
        run = await this.moveTo(run, state.id, resolveTransition(workflow, state, "default"));
        continue;
      }

      if (state.type === "command.run") {
        run = await this.runCommandState(run, state, workspace);
        if (run.status !== "running") {
          return run;
        }
        run = await this.moveTo(run, state.id, resolveTransition(workflow, state, "default"));
        continue;
      }

      if (state.type === "scm.create_pr") {
        if (state.requires_confirmation && nextChoice !== "approve") {
          if (nextChoice === "stop" || nextChoice === "reject") {
            run = await this.recordDecision(run, state, nextChoice);
            return this.stop(run, state.id, "Pull request creation rejected.");
          }
          return this.pause(run, state.id, "Pull request creation requires explicit confirmation.");
        }
        if (state.requires_confirmation && nextChoice === "approve") {
          run = await this.recordDecision(run, state, nextChoice);
        }
        nextChoice = undefined;
        run = await this.performPullRequest(run, workspace);
        run = await this.moveTo(run, state.id, resolveTransition(workflow, state, "default"));
        continue;
      }

      return this.fail(run, `Unhandled state type: ${state.type}`);
    }
  }

  private async fetchTask(taskRef: string): Promise<TaskContext> {
    const source = taskRef.includes(":") ? taskRef.split(":", 1)[0] : "local";
    return this.registry.getTaskSourceAdapter(source).getTask(taskRef);
  }

  private async runAgentState(
    run: WorkflowRun,
    workflow: WorkflowDefinition,
    state: WorkflowState,
    workspace: WorkspaceContext,
    agentOverride: string | undefined,
  ): Promise<WorkflowRun> {
    if (!state.agent) {
      return this.fail(run, `Agent state ${state.id} does not define an agent.`);
    }

    const agentDefinition = workflow.agents[state.agent];
    if (!agentDefinition) {
      return this.fail(run, `Agent definition not found: ${state.agent}`);
    }

    const provider = agentOverride ?? agentDefinition.provider;
    const adapter = this.registry.getAgentAdapter(provider);
    const readOnly = state.read_only ?? agentDefinition.mode === "read-only";
    const redactor = buildRedactor(this.config.security.redactEnvPatterns);
    const scm = this.scmAdapter();

    // Snapshot the workspace before the agent runs. The diff is injected into
    // the prompt so reviewers actually see the worker's changes, and the
    // snapshot is the baseline for read-only enforcement.
    const diffBefore = await safeDiff(scm, workspace);
    const statusBefore = await safeStatus(scm, workspace);
    const diffArtifactPath = path.join(this.store.runDir(run.id), `${state.id}-diff.patch`);
    await writeText(diffArtifactPath, redactor(diffBefore.patch || "(no changes)"));

    const taskMarkdownPath = path.join(this.store.runDir(run.id), "task.md");
    const prompt = await this.renderPrompt(
      run,
      workflow,
      state,
      agentDefinition.role,
      workspace,
      diffBefore,
      statusBefore,
    );
    const input: AgentRunInput = {
      role: agentDefinition.role,
      prompt,
      contextFiles: [taskMarkdownPath, diffArtifactPath, ...run.artifacts],
      workingDirectory: workspace.workspacePath,
      sandboxMode: readOnly ? "read-only" : "workspace-write",
      readOnly,
      environmentAllowlist: this.config.security.environmentAllowlist ?? [],
      previousArtifacts: run.artifacts,
      outputDirectory: this.store.runDir(run.id),
      metadata: {
        runId: run.id,
        stateId: state.id,
        agentId: state.agent,
      },
    };

    const existingSession = run.agentSessions[state.agent] ?? "";
    const result = state.fresh_session
      ? await adapter.runFresh(input)
      : state.resume_session && existingSession
        ? await adapter.resumeSession(existingSession, input)
        : await adapter.startSession(input);

    const artifactName = artifactNameFor(agentDefinition.role, state.id, run.artifacts);
    const artifactPath = path.join(this.store.runDir(run.id), artifactName);
    await writeText(artifactPath, redactor(result.textOutput));
    await redactFileIfPresent(result.logsPath, redactor);
    const additionalArtifacts = result.additionalArtifacts ?? [];
    for (const extra of additionalArtifacts) {
      await redactFileIfPresent(extra, redactor);
    }

    const nextSessions = result.sessionId
      ? {
          ...run.agentSessions,
          [state.agent]: result.sessionId,
        }
      : run.agentSessions;

    await this.eventLog(run.id).append({
      type: "agent.completed",
      runId: run.id,
      stateId: state.id,
      message: `${provider} completed with status ${result.status}`,
      data: {
        artifactPath,
        logsPath: result.logsPath,
        filesChanged: result.filesChanged.length,
        usage: result.usage ?? null,
      },
      timestamp: nowIso(),
    });

    const updated = await this.store.update(run, {
      agentSessions: nextSessions,
      artifacts: [...run.artifacts, diffArtifactPath, artifactPath, result.logsPath, ...additionalArtifacts],
    });

    if (result.status !== "success") {
      return this.fail(updated, `Agent state "${state.id}" completed with status "${result.status}".`);
    }

    // Defense-in-depth: a read-only state must not change the workspace, even if
    // the provider ignored its sandbox/permission flag.
    if (readOnly) {
      const diffAfter = await safeDiff(scm, workspace);
      const statusAfter = await safeStatus(scm, workspace);
      if (workspaceSignature(diffBefore, statusBefore) !== workspaceSignature(diffAfter, statusAfter)) {
        await this.eventLog(run.id).append({
          type: "read_only.violation",
          runId: run.id,
          stateId: state.id,
          message: `Read-only agent state "${state.id}" modified the workspace.`,
          timestamp: nowIso(),
        });
        return this.fail(updated, `Read-only agent state "${state.id}" modified the workspace.`);
      }
    }

    return updated;
  }

  private scmAdapter(): ScmAdapter {
    return this.registry.getScmAdapter(SCM_ADAPTER_ID);
  }

  private async performPullRequest(run: WorkflowRun, workspace: WorkspaceContext): Promise<WorkflowRun> {
    const scm = this.scmAdapter();
    const scmConfig = this.config.scm ?? {};

    // Safe default: unless pull-request creation is explicitly enabled and the
    // SCM adapter supports it, scm.create_pr stays a local stub. The human
    // confirmation gate has already been recorded by the caller.
    if (!scmConfig.enablePullRequest || !scm.createPullRequest) {
      return this.writeArtifact(
        run,
        "create-pr-stub.md",
        "Pull request creation is not configured for this run. Set scm.enablePullRequest to enable it.",
      );
    }

    const env = buildAllowlistedEnv(this.config.security.environmentAllowlist ?? [], process.env);

    try {
      if (scm.commit) {
        const commit = await scm.commit({ workspace, message: `Dev Conductor: ${run.taskTitle}`, env });
        await this.eventLog(run.id).append({
          type: "scm.committed",
          runId: run.id,
          message: `Committed ${commit.sha}`,
          timestamp: nowIso(),
        });
      }

      // Opening a pull request requires the branch to exist on the remote, so we
      // push when creating a PR even if enablePush was not set explicitly.
      if ((scmConfig.enablePush || scmConfig.enablePullRequest) && scm.push) {
        const push = await scm.push({ workspace, remote: scmConfig.remote, env });
        await this.eventLog(run.id).append({
          type: "scm.pushed",
          runId: run.id,
          message: `Pushed to ${push.remote}`,
          timestamp: nowIso(),
        });
      }

      const pr = await scm.createPullRequest({
        workspace,
        title: `Dev Conductor: ${run.taskTitle}`,
        body: prBody(run),
        env,
      });
      await this.eventLog(run.id).append({
        type: "pr.created",
        runId: run.id,
        message: `Pull request created: ${pr.url}`,
        data: { url: pr.url },
        timestamp: nowIso(),
      });
      const withArtifact = await this.writeArtifact(run, "create-pr.md", `Pull request created: ${pr.url}\n`);
      return this.store.update(withArtifact, { prUrl: pr.url });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.eventLog(run.id).append({
        type: "pr.failed",
        runId: run.id,
        message: `Pull request creation failed: ${reason}`,
        timestamp: nowIso(),
      });
      return this.writeArtifact(run, "create-pr-stub.md", `Pull request creation failed: ${reason}\n`);
    }
  }

  private async renderPrompt(
    run: WorkflowRun,
    workflow: WorkflowDefinition,
    state: WorkflowState,
    role: string,
    workspace: WorkspaceContext,
    diff: DiffResult,
    status: ScmStatus,
  ): Promise<string> {
    const promptPath = state.prompt ? await resolvePromptPath(this.cwd, run.workflowPath, state.prompt) : "";
    const template = promptPath ? await readText(promptPath) : "";
    const taskMarkdown = await readText(path.join(this.store.runDir(run.id), "task.md"));
    // Redact secrets before they are interpolated into the prompt that is handed
    // to the provider, mirroring the redaction applied to on-disk artifacts.
    const redactor = buildRedactor(this.config.security.redactEnvPatterns);
    return renderTemplate(template, {
      runId: run.id,
      taskTitle: run.taskTitle,
      taskContext: taskMarkdown,
      workflowName: workflow.name,
      stateId: state.id,
      role,
      workspacePath: workspace.workspacePath,
      branchName: workspace.branchName,
      baseBranch: workspace.baseBranch,
      diff: redactor(diff.patch || "(no changes yet)"),
      diffStat: redactor(diff.stat || "(empty)"),
      changedFiles: diff.changedFiles.length > 0 ? redactor(diff.changedFiles.join("\n")) : "(none)",
      gitStatus: redactor(status.statusText || "clean"),
      previousArtifacts:
        run.artifacts.length > 0
          ? run.artifacts.map((artifact) => path.basename(artifact)).join("\n")
          : "(none)",
    });
  }

  private async runCommandState(run: WorkflowRun, state: WorkflowState, workspace: WorkspaceContext): Promise<WorkflowRun> {
    const iteration = run.verificationResults.length + 1;
    const results: VerificationCommandResult[] = [];
    const requiredFailures: string[] = [];
    const redactor = buildRedactor(this.config.security.redactEnvPatterns);
    const commandEnv = buildAllowlistedEnv(this.config.security.environmentAllowlist ?? [], process.env);

    for (const commandDefinition of state.commands ?? []) {
      const command = renderTemplate(commandDefinition.run, {
        "config.verification.lint": this.config.verification.lint,
        "config.verification.test": this.config.verification.test,
        "config.verification.build": this.config.verification.build,
      }).trim();

      if (!command) {
        results.push({
          name: commandDefinition.name,
          command,
          skipped: true,
          output: "Command is not configured.",
        });
        if (!commandDefinition.optional) {
          requiredFailures.push(`${commandDefinition.name} was not configured`);
        }
        continue;
      }

      if (commandLooksDestructive(command)) {
        results.push({
          name: commandDefinition.name,
          command: redactor(command),
          skipped: true,
          output: "Skipped because the command matched a destructive safety pattern.",
        });
        if (!commandDefinition.optional) {
          requiredFailures.push(`${commandDefinition.name} matched a destructive safety pattern`);
        }
        continue;
      }

      const result = await runShellCommand(command, workspace.workspacePath, { env: commandEnv });
      results.push({
        name: commandDefinition.name,
        command: redactor(command),
        skipped: false,
        exitCode: result.exitCode,
        output: redactor([result.stdout, result.stderr].filter(Boolean).join("\n")),
      });
      if (result.exitCode !== 0 && !commandDefinition.optional) {
        requiredFailures.push(`${commandDefinition.name} exited with ${result.exitCode}`);
      }
    }

    const logPath = path.join(this.store.runDir(run.id), `verification-${String(iteration).padStart(3, "0")}.log`);
    await writeText(logPath, formatVerificationLog(results));

    const verification: VerificationResult = {
      iteration,
      logPath,
      results,
    };

    await this.eventLog(run.id).append({
      type: "verification.completed",
      runId: run.id,
      stateId: state.id,
      data: {
        logPath,
      },
      timestamp: nowIso(),
    });

    const updated = await this.store.update(run, {
      verificationResults: [...run.verificationResults, verification],
      artifacts: [...run.artifacts, logPath],
    });

    if (requiredFailures.length > 0) {
      return this.fail(updated, `Required verification command failed: ${requiredFailures.join("; ")}.`);
    }

    return updated;
  }

  private async recordDecision(run: WorkflowRun, state: WorkflowState, choice: string): Promise<WorkflowRun> {
    await this.eventLog(run.id).append({
      type: "gate.decided",
      runId: run.id,
      stateId: state.id,
      message: `Human gate choice: ${choice}`,
      timestamp: nowIso(),
    });

    return this.store.update(run, {
      humanDecisions: [
        ...run.humanDecisions,
        {
          stateId: state.id,
          choice,
          decidedAt: nowIso(),
        },
      ],
    });
  }

  private async moveTo(run: WorkflowRun, fromStateId: string, targetStateId: string): Promise<WorkflowRun> {
    if (targetStateId === "paused") {
      return this.pause(run, fromStateId, "Workflow paused by transition.");
    }
    if (targetStateId === "failed") {
      return this.fail(run, "Workflow failed by transition.");
    }
    if (targetStateId === "done") {
      const atTerminal = await this.store.update(run, {
        currentStateId: targetStateId,
        previousStates: [...run.previousStates, fromStateId],
        status: "running",
      });
      return this.finish(atTerminal, "success");
    }

    return this.store.update(run, {
      currentStateId: targetStateId,
      previousStates: [...run.previousStates, fromStateId],
      status: "running",
    });
  }

  private async writeArtifact(run: WorkflowRun, fileName: string, content: string): Promise<WorkflowRun> {
    const artifactPath = path.join(this.store.runDir(run.id), fileName);
    await writeText(artifactPath, content);
    return this.store.update(run, {
      artifacts: [...run.artifacts, artifactPath],
    });
  }

  private async pause(run: WorkflowRun, stateId: string, message: string): Promise<WorkflowRun> {
    await this.eventLog(run.id).append({
      type: "run.paused",
      runId: run.id,
      stateId,
      message,
      timestamp: nowIso(),
    });
    return this.store.update(run, {
      currentStateId: stateId,
      status: "paused",
    });
  }

  private async finish(run: WorkflowRun, status: "success"): Promise<WorkflowRun> {
    await this.eventLog(run.id).append({
      type: "run.completed",
      runId: run.id,
      message: `Run completed with status ${status}`,
      timestamp: nowIso(),
    });
    return this.store.update(run, {
      status,
    });
  }

  private async stop(run: WorkflowRun, stateId: string, message: string): Promise<WorkflowRun> {
    await this.eventLog(run.id).append({
      type: "run.stopped",
      runId: run.id,
      stateId,
      message,
      timestamp: nowIso(),
    });
    return this.store.update(run, {
      currentStateId: stateId,
      status: "stopped",
    });
  }

  private async fail(run: WorkflowRun, error: string): Promise<WorkflowRun> {
    await this.eventLog(run.id).append({
      type: "run.failed",
      runId: run.id,
      message: error,
      timestamp: nowIso(),
    });
    return this.store.update(run, {
      status: "failed",
      error,
    });
  }

  private eventLog(runId: string): EventLog {
    return new EventLog(this.store.runDir(runId));
  }
}

async function safeDiff(scm: ScmAdapter, workspace: WorkspaceContext): Promise<DiffResult> {
  try {
    return await scm.getDiff({ workspace });
  } catch {
    return EMPTY_DIFF;
  }
}

async function safeStatus(scm: ScmAdapter, workspace: WorkspaceContext): Promise<ScmStatus> {
  try {
    return await scm.getStatus(workspace);
  } catch {
    return EMPTY_STATUS;
  }
}

function workspaceSignature(diff: DiffResult, status: ScmStatus): string {
  return hashString(`${diff.patch} ${[...diff.changedFiles].sort().join(",")} ${status.statusText}`);
}

function prBody(run: WorkflowRun): string {
  return compactLines(`Automated pull request opened by Dev Conductor.

- Run: ${run.id}
- Task: ${run.taskTitle}
- Branch: ${run.branchName}
- Verification runs: ${run.verificationResults.length}
- Human decisions: ${run.humanDecisions.length}

Review the run artifacts before merging.`);
}

function resolveTransition(workflow: WorkflowDefinition, state: WorkflowState, key: string): string {
  const transition = workflow.transitions[state.id];
  if (!transition) {
    throw new Error(`No transition defined for state "${state.id}".`);
  }
  if (typeof transition === "string") {
    return transition;
  }
  return transition[key] ?? transition.default ?? "failed";
}

async function resolvePromptPath(cwd: string, workflowPath: string, promptPath: string): Promise<string> {
  if (path.isAbsolute(promptPath)) {
    return promptPath;
  }

  const workflowRelative = path.resolve(path.dirname(workflowPath), promptPath);
  if (await fileExists(workflowRelative)) {
    return workflowRelative;
  }

  return resolveFrom(cwd, promptPath);
}

function artifactNameFor(role: string, stateId: string, artifacts: readonly string[]): string {
  if (role === "architect") {
    return "architect-plan.md";
  }
  if (role === "reviewer") {
    return `reviewer-output-${String(nextArtifactSequence(artifacts, "reviewer-output-")).padStart(3, "0")}.md`;
  }
  if (role === "worker") {
    return `worker-output-${String(nextArtifactSequence(artifacts, "worker-output-")).padStart(3, "0")}.md`;
  }
  return `${stateId}-${String(nextArtifactSequence(artifacts, `${stateId}-`)).padStart(3, "0")}.md`;
}

function nextArtifactSequence(artifacts: readonly string[], prefix: string): number {
  return artifacts.filter((artifact) => path.basename(artifact).startsWith(prefix)).length + 1;
}

function formatTaskMarkdown(task: TaskContext): string {
  return compactLines(`# ${task.title}

- Source: ${task.source}
- ID: ${task.id}
- URL: ${task.url ?? "not available"}
- Status: ${task.status ?? "unknown"}

## Description

${task.description || "No description."}
`);
}

function formatVerificationLog(results: readonly {
  readonly name: string;
  readonly command: string;
  readonly skipped: boolean;
  readonly exitCode?: number;
  readonly output: string;
}[]): string {
  return results
    .map((result) => {
      const status = result.skipped ? "skipped" : `exit ${result.exitCode}`;
      return `# ${result.name} (${status})

Command:
${result.command || "(not configured)"}

Output:
${result.output || "(no output)"}
`;
    })
    .join("\n---\n");
}

async function redactFileIfPresent(filePath: string, redactor: (value: string) => string): Promise<void> {
  if (!(await fileExists(filePath))) {
    return;
  }

  const raw = await readText(filePath);
  const redacted = redactor(raw);
  if (redacted !== raw) {
    await writeText(filePath, redacted);
  }
}
