import path from "node:path";
import { AgentAdapter, AgentCapabilities, AgentRunInput, AgentRunResult } from "../../core/types";
import { buildAllowlistedEnv, nowIso, runShellCommand, writeText } from "../../core/utils";

export interface ShellCommandAgentOptions {
  readonly id: string;
  readonly displayName: string;
  readonly commandTemplate: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
}

export class ShellCommandAgentAdapter implements AgentAdapter {
  public readonly id: string;
  public readonly displayName: string;

  public constructor(private readonly options: ShellCommandAgentOptions) {
    this.id = options.id;
    this.displayName = options.displayName;
  }

  public capabilities(): AgentCapabilities {
    return {
      freshSessions: this.options.available,
      resumeSessions: false,
      structuredOutput: false,
      fileEditing: true,
      readOnly: false,
      riskLevel: "medium",
      unavailableReason: this.options.unavailableReason,
    };
  }

  public async startSession(input: AgentRunInput): Promise<AgentRunResult> {
    return this.runFresh(input);
  }

  public async resumeSession(_sessionId: string, input: AgentRunInput): Promise<AgentRunResult> {
    return this.runFresh(input);
  }

  public async runFresh(input: AgentRunInput): Promise<AgentRunResult> {
    if (!this.options.available) {
      throw new Error(this.options.unavailableReason ?? `${this.displayName} is not available`);
    }

    const startedAt = nowIso();
    const command = this.options.commandTemplate.replace("{{prompt}}", shellQuote(input.prompt));
    const result = await runShellCommand(command, input.workingDirectory, {
      env: buildAllowlistedEnv(input.environmentAllowlist, process.env),
    });
    const logsPath = path.join(input.outputDirectory, `${this.id}-${Date.now()}.log`);
    await writeText(logsPath, [result.stdout, result.stderr].filter(Boolean).join("\n"));

    return {
      provider: this.id,
      runId: `${this.id}-${Date.now()}`,
      status: result.exitCode === 0 ? "success" : "failed",
      textOutput: result.stdout || result.stderr,
      filesChanged: [],
      logsPath,
      startedAt,
      completedAt: nowIso(),
    };
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
