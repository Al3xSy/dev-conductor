import path from "node:path";
import {
  AgentAdapter,
  AgentCapabilities,
  AgentRunInput,
  AgentRunResult,
  JsonValue,
} from "../../core/types";
import {
  ProcessResult,
  buildAllowlistedEnv,
  isRecord,
  nowIso,
  parseGitPorcelain,
  runProcess,
  writeText,
} from "../../core/utils";

export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly input?: string; readonly env?: NodeJS.ProcessEnv },
) => Promise<ProcessResult>;

export interface ClaudeCodeAdapterOptions {
  readonly command?: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
  /** Injectable process runner; defaults to the real spawn-based runner. */
  readonly runner?: ProcessRunner;
}

/**
 * Real Claude Code (`claude`) agent adapter.
 *
 * Execution contract (see docs/adapters/claude-code.md):
 *   claude -p --output-format json --permission-mode <plan|acceptEdits> [--resume <id>]
 * with the rendered prompt passed on stdin to avoid shell interpolation.
 *
 * Read-only states map to `--permission-mode plan` so the provider cannot edit
 * files; the workflow engine still applies an independent read-only guard as
 * defense in depth.
 */
export class ClaudeCodeAdapter implements AgentAdapter {
  public readonly id = "claude-code";
  public readonly displayName = "Claude Code";
  private readonly command: string;
  private readonly runner: ProcessRunner;

  public constructor(private readonly options: ClaudeCodeAdapterOptions) {
    this.command = options.command ?? "claude";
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

  private buildArgs(input: AgentRunInput, resumeSessionId: string | undefined): string[] {
    const args = ["-p", "--output-format", "json"];
    args.push("--permission-mode", input.readOnly ? "plan" : "acceptEdits");
    if (resumeSessionId) {
      args.push("--resume", resumeSessionId);
    }
    return args;
  }

  private async execute(input: AgentRunInput, resumeSessionId: string | undefined): Promise<AgentRunResult> {
    if (!this.options.available) {
      throw new Error(this.options.unavailableReason ?? `${this.displayName} is not available`);
    }

    const startedAt = nowIso();
    const stateId = input.metadata.stateId ?? "agent";
    const logsPath = path.join(input.outputDirectory, `${this.id}-${stateId}.log`);
    const env = buildAllowlistedEnv(input.environmentAllowlist, process.env);

    let result: ProcessResult;
    try {
      result = await this.runner(this.command, this.buildArgs(input, resumeSessionId), {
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

    const parsed = parseClaudeJson(result.stdout);
    const providerError = readBoolean(parsed, "is_error") === true;
    const status: AgentRunResult["status"] = result.exitCode === 0 && !providerError ? "success" : "failed";
    const sessionId = readString(parsed, "session_id") ?? resumeSessionId;
    const textOutput = readString(parsed, "result") ?? (result.stdout || result.stderr);
    const filesChanged =
      status === "success" && !input.readOnly ? await this.detectChangedFiles(input.workingDirectory, env) : [];

    return {
      provider: this.id,
      sessionId,
      runId: `${this.id}-${stateId}`,
      status,
      textOutput,
      structuredOutput: parsed,
      filesChanged,
      logsPath,
      usage: parsed ? extractUsage(parsed) : undefined,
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

function parseClaudeJson(stdout: string): JsonValue | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return undefined;
  }

  const direct = tryParseJson(trimmed);
  if (direct !== undefined) {
    return direct;
  }

  // Fall back to stream-json: prefer the result/session-bearing line, else the
  // last parseable line.
  const lines = trimmed.split("\n").map((line) => line.trim()).filter(Boolean);
  let lastParsed: JsonValue | undefined;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const value = tryParseJson(lines[index]);
    if (value === undefined) {
      continue;
    }
    if (lastParsed === undefined) {
      lastParsed = value;
    }
    if (
      isRecord(value) &&
      (typeof value.result === "string" || typeof value.session_id === "string" || value.type === "result")
    ) {
      return value;
    }
  }
  return lastParsed;
}

function tryParseJson(value: string): JsonValue | undefined {
  try {
    return JSON.parse(value) as JsonValue;
  } catch {
    return undefined;
  }
}

function readString(value: JsonValue | undefined, key: string): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function readBoolean(value: JsonValue | undefined, key: string): boolean | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const field = value[key];
  return typeof field === "boolean" ? field : undefined;
}

function extractUsage(value: JsonValue): AgentRunResult["usage"] {
  if (!isRecord(value)) {
    return undefined;
  }
  const usage = isRecord(value.usage) ? value.usage : {};
  const inputTokens = typeof usage.input_tokens === "number" ? usage.input_tokens : undefined;
  const outputTokens = typeof usage.output_tokens === "number" ? usage.output_tokens : undefined;
  const costUsd = typeof value.total_cost_usd === "number" ? value.total_cost_usd : undefined;
  if (inputTokens === undefined && outputTokens === undefined && costUsd === undefined) {
    return undefined;
  }
  return { inputTokens, outputTokens, costUsd };
}
