export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { readonly [key: string]: JsonValue };

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface AgentCapabilities {
  readonly freshSessions: boolean;
  readonly resumeSessions: boolean;
  readonly structuredOutput: boolean;
  readonly fileEditing: boolean;
  readonly readOnly: boolean;
  readonly riskLevel: "low" | "medium" | "high";
  readonly unavailableReason?: string;
}

export interface AgentRunInput {
  readonly role: string;
  readonly prompt: string;
  readonly contextFiles: readonly string[];
  readonly workingDirectory: string;
  readonly sandboxMode: SandboxMode;
  readonly readOnly: boolean;
  readonly environmentAllowlist: readonly string[];
  readonly previousArtifacts: readonly string[];
  readonly outputDirectory: string;
  readonly timeoutSeconds?: number;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface AgentRunResult {
  readonly provider: string;
  readonly sessionId?: string;
  readonly runId: string;
  readonly status: "success" | "failed" | "cancelled";
  readonly textOutput: string;
  readonly structuredOutput?: JsonValue;
  readonly filesChanged: readonly string[];
  readonly logsPath: string;
  /**
   * Extra provider files (e.g. a Codex last-message file) that the engine must
   * redact and track as run artifacts, in addition to logsPath.
   */
  readonly additionalArtifacts?: readonly string[];
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly costUsd?: number;
  };
  readonly startedAt: string;
  readonly completedAt: string;
}

export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  capabilities(): AgentCapabilities;
  startSession(input: AgentRunInput): Promise<AgentRunResult>;
  resumeSession(sessionId: string, input: AgentRunInput): Promise<AgentRunResult>;
  runFresh(input: AgentRunInput): Promise<AgentRunResult>;
  cancel?(runId: string): Promise<void>;
}

export interface TaskComment {
  readonly id: string;
  readonly author?: string;
  readonly body: string;
  readonly createdAt?: string;
}

export interface TaskContext {
  readonly id: string;
  readonly source: string;
  readonly title: string;
  readonly description: string;
  readonly url?: string;
  readonly status?: string;
  readonly comments: readonly TaskComment[];
  readonly attachments: readonly Record<string, string>[];
  readonly labels: readonly string[];
  readonly assignees: readonly string[];
  readonly rawPayloadRedacted: JsonValue;
}

export interface TaskWatchFilter {
  readonly query?: string;
}

export interface TaskEvent {
  readonly type: string;
  readonly task: TaskContext;
}

export interface TaskSourceAdapter {
  readonly id: string;
  getTask(ref: string): Promise<TaskContext>;
  postComment?(ref: string, body: string): Promise<void>;
  updateStatus?(ref: string, status: string): Promise<void>;
  watch?(filter: TaskWatchFilter): AsyncIterable<TaskEvent>;
}

export interface PrepareWorkspaceInput {
  readonly repoPath: string;
  readonly runId: string;
  readonly baseBranch: string;
  readonly branchPrefix: string;
  readonly workspaceRoot: string;
}

export interface WorkspaceContext {
  readonly repoPath: string;
  readonly workspacePath: string;
  readonly baseBranch: string;
  readonly branchName: string;
  readonly prepared: boolean;
}

export interface DiffInput {
  readonly workspace: WorkspaceContext;
}

export interface DiffResult {
  readonly stat: string;
  readonly patch: string;
  readonly changedFiles: readonly string[];
}

export interface ScmStatus {
  readonly branchName: string;
  readonly statusText: string;
  readonly changedFiles: readonly string[];
}

export interface CreatePrInput {
  readonly workspace: WorkspaceContext;
  readonly title: string;
  readonly body: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface PullRequestResult {
  readonly url: string;
}

export interface CommitInput {
  readonly workspace: WorkspaceContext;
  readonly message: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface CommitResult {
  readonly sha: string;
}

export interface PushInput {
  readonly workspace: WorkspaceContext;
  readonly remote?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface PushResult {
  readonly remote: string;
}

export interface ScmAdapter {
  readonly id: string;
  prepareWorkspace(input: PrepareWorkspaceInput): Promise<WorkspaceContext>;
  getDiff(input: DiffInput): Promise<DiffResult>;
  getStatus(workspace: WorkspaceContext): Promise<ScmStatus>;
  createPullRequest?(input: CreatePrInput): Promise<PullRequestResult>;
  commit?(input: CommitInput): Promise<CommitResult>;
  push?(input: PushInput): Promise<PushResult>;
}

export interface WorkflowAgentDefinition {
  readonly provider: string;
  readonly role: string;
  readonly mode?: string;
}

export type WorkflowStateType =
  | "task.fetch"
  | "agent.run"
  | "command.run"
  | "gate.human"
  | "scm.create_pr"
  | "terminal.success"
  | "terminal.paused"
  | "terminal.failed";

export interface WorkflowCommand {
  readonly name: string;
  readonly run: string;
  readonly optional?: boolean;
}

export interface WorkflowState {
  readonly id: string;
  readonly type: WorkflowStateType;
  readonly agent?: string;
  readonly prompt?: string;
  readonly fresh_session?: boolean;
  readonly resume_session?: boolean;
  readonly read_only?: boolean;
  readonly message?: string;
  readonly options?: readonly string[];
  readonly commands?: readonly WorkflowCommand[];
  readonly requires_confirmation?: boolean;
}

export interface WorkflowDefinition {
  readonly name: string;
  readonly version: string | number;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly agents: Readonly<Record<string, WorkflowAgentDefinition>>;
  readonly states: readonly WorkflowState[];
  readonly transitions: Readonly<Record<string, Readonly<Record<string, string>> | string>>;
}

export interface VerificationCommandResult {
  readonly name: string;
  readonly command: string;
  readonly skipped: boolean;
  readonly exitCode?: number;
  readonly output: string;
}

export interface VerificationResult {
  readonly iteration: number;
  readonly logPath: string;
  readonly results: readonly VerificationCommandResult[];
}

export interface HumanDecision {
  readonly stateId: string;
  readonly choice: string;
  readonly decidedAt: string;
}

export interface WorkflowRun {
  readonly id: string;
  readonly workflowName: string;
  readonly workflowVersion: string;
  readonly workflowPath: string;
  readonly taskRef: string;
  readonly taskTitle: string;
  readonly taskSource: string;
  readonly agentProviderOverride?: string;
  readonly currentStateId: string;
  readonly status: "running" | "paused" | "success" | "failed" | "stopped";
  readonly previousStates: readonly string[];
  readonly agentSessions: Readonly<Record<string, string>>;
  readonly artifacts: readonly string[];
  readonly humanDecisions: readonly HumanDecision[];
  readonly verificationResults: readonly VerificationResult[];
  readonly workspacePath: string;
  readonly branchName: string;
  readonly prUrl?: string;
  readonly error?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ScmRuntimeConfig {
  /** Remote name used for branch pushes. Defaults to "origin". */
  readonly remote?: string;
  /** When true, the engine may push the run branch during scm.create_pr. */
  readonly enablePush?: boolean;
  /**
   * When true, the engine may commit pending changes and open a real pull
   * request during scm.create_pr (still gated by the human confirmation gate).
   * When false (the default) scm.create_pr stays a safe local stub.
   */
  readonly enablePullRequest?: boolean;
}

export interface RuntimeConfig {
  readonly workspaceRoot: string;
  readonly runsRoot: string;
  readonly databasePath: string;
  readonly branchPrefix: string;
  readonly baseBranch: string;
  readonly verification: {
    readonly lint: string;
    readonly test: string;
    readonly build: string;
  };
  readonly security: {
    readonly redactEnvPatterns: readonly string[];
    readonly requireConfirmationFor: readonly string[];
    /**
     * When non-empty, agent and verification subprocesses only receive these
     * environment variables (plus a minimal safe base such as PATH/HOME).
     * Empty or undefined means the full parent environment is inherited.
     */
    readonly environmentAllowlist?: readonly string[];
  };
  /** Optional SCM behavior for the scm.create_pr state. Safe/offline by default. */
  readonly scm?: ScmRuntimeConfig;
}
