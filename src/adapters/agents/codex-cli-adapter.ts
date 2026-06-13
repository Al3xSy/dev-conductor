import path from "node:path";
import { AgentAdapter, AgentCapabilities, AgentRunInput, AgentRunResult, JsonValue } from "../../core/types";
import {
  ProcessResult,
  buildAllowlistedEnv,
  fileExists,
  isRecord,
  nowIso,
  parseGitPorcelain,
  readText,
  runProcess,
  writeText,
} from "../../core/utils";
import { ProcessRunner } from "./claude-code-adapter";

export interface CodexCliAdapterOptions {
  readonly command?: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
  /** Injectable process runner; defaults to the real spawn-based runner. */
  readonly runner?: ProcessRunner;
}

/**
 * Real Codex CLI (`codex`) agent adapter.
 *
 * Execution contract (see docs/adapters/codex-cli.md):
 *   codex exec --json -C <worktree> -s <sandbox> -o <last-message-file> -
 *   codex exec resume --json -o <last-message-file> <session-id> -
 *
 * The rendered prompt is provided on stdin (`-`). Read-only states map to the
 * `read-only` sandbox; editing states map to `workspace-write`. Provider errors
 * reported in the JSONL stream are treated as failures even when the process
 * exits with code 0.
 */
export class CodexCliAdapter implements AgentAdapter {
  public readonly id = "codex-cli";
  public readonly displayName = "Codex CLI";
  private readonly command: string;
  private readonly runner: ProcessRunner;

  public constructor(private readonly options: CodexCliAdapterOptions) {
    this.command = options.command ?? "codex";
    this.runner = options.runner ?? runProcess;
  }

  public capabilities(): AgentCapabilities {
    return {
      freshSessions: this.options.available,
      resumeSessions: this.options.available,
      structuredOutput: true,
      fileEditing: true,
      readOnly: true,
      riskLevel: "high",
      unavailableReason: this.options.unavailableReason,
    };
  }

  public async startSession(input: AgentRunInput): Promise<AgentRunResult> {
    return this.execute(input, undefined);
  }

  public async resumeSession(sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    return this.execute(input, sessionId || undefined);
  }

  public async runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    return this.execute(input, undefined);
  }

  private buildArgs(input: AgentRunInput, lastMessagePath: string, resumeSessionId: string | undefined): string[] {
    const sandbox = input.readOnly ? "read-only" : "workspace-write";
    if (resumeSessionId) {
      return ["exec", "resume", "--json", "-o", lastMessagePath, resumeSessionId, "-"];
    }
    return ["exec", "--json", "-C", input.workingDirectory, "-s", sandbox, "-o", lastMessagePath, "-"];
  }

  private async execute(input: AgentRunInput, resumeSessionId: string | undefined): Promise<AgentRunResult> {
    if (!this.options.available) {
      throw new Error(this.options.unavailableReason ?? `${this.displayName} is not available`);
    }

    const startedAt = nowIso();
    const stateId = input.metadata.stateId ?? "agent";
    const lastMessagePath = path.join(input.outputDirectory, `${this.id}-${stateId}-last-message.txt`);
    const logsPath = path.join(input.outputDirectory, `${this.id}-${stateId}.jsonl`);
    const env = buildAllowlistedEnv(input.environmentAllowlist, process.env);

    let result: ProcessResult;
    try {
      result = await this.runner(this.command, this.buildArgs(input, lastMessagePath, resumeSessionId), {
        cwd: input.workingDirectory,
        input: input.prompt,
        env,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeText(logsPath, message);
      return {
        provider: this.id,
        runId: `${this.id}-${stateId}`,
        status: "failed",
        textOutput: message,
        filesChanged: [],
        logsPath,
        startedAt,
        completedAt: nowIso(),
      };
    }

    await writeText(logsPath, [result.stdout, result.stderr].filter(Boolean).join("\n"));

    const events = parseJsonl(result.stdout);
    const providerError = findProviderError(events);
    const status: AgentRunResult["status"] = result.exitCode === 0 && !providerError ? "success" : "failed";
    const sessionId = findSessionId(events) ?? resumeSessionId;
    // The codex -o file holds the final assistant message verbatim. Report it as
    // an additional artifact so the engine redacts and tracks it like logsPath.
    const hasLastMessage = await fileExists(lastMessagePath);
    const lastMessage = hasLastMessage ? await readText(lastMessagePath) : "";
    const textOutput = lastMessage.trim() || findLastMessage(events) || result.stdout || result.stderr;
    const filesChanged =
      status === "success" && !input.readOnly ? await this.detectChangedFiles(input.workingDirectory, env) : [];

    return {
      provider: this.id,
      sessionId,
      runId: `${this.id}-${stateId}`,
      status,
      textOutput,
      structuredOutput: events.length > 0 ? (events as unknown as JsonValue) : undefined,
      filesChanged,
      logsPath,
      additionalArtifacts: hasLastMessage ? [lastMessagePath] : [],
      startedAt,
      completedAt: nowIso(),
    };
  }

  private async detectChangedFiles(cwd: string, env: NodeJS.ProcessEnv): Promise<readonly string[]> {
    try {
      const status = await this.runner("git", ["-c", "core.quotepath=false", "status", "--porcelain"], { cwd, env });
      if (status.exitCode !== 0) {
        return [];
      }
      return parseGitPorcelain(status.stdout);
    } catch {
      return [];
    }
  }
}

function parseJsonl(stdout: string): JsonValue[] {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as JsonValue];
      } catch {
        return [];
      }
    });
}

function findSessionId(events: readonly JsonValue[]): string | undefined {
  for (const event of events) {
    if (isRecord(event)) {
      const direct = event.session_id ?? event.sessionId ?? event.thread_id;
      if (typeof direct === "string" && direct.length > 0) {
        return direct;
      }
    }
  }
  return undefined;
}

function findProviderError(events: readonly JsonValue[]): boolean {
  return events.some((event) => {
    if (!isRecord(event)) {
      return false;
    }
    if (event.is_error === true) {
      return true;
    }
    // Only treat a non-empty string or an object error payload as a failure, so
    // benign fields like `error: false`, `error: ""`, or `error: null` do not
    // produce false positives.
    const error = event.error;
    if (typeof error === "string" ? error.length > 0 : isRecord(error)) {
      return true;
    }
    return typeof event.type === "string" && event.type.toLowerCase().includes("error");
  });
}

function findLastMessage(events: readonly JsonValue[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!isRecord(event)) {
      continue;
    }
    const text = event.text ?? event.message ?? event.last_agent_message;
    if (typeof text === "string" && text.trim().length > 0) {
      return text;
    }
  }
  return "";
}
