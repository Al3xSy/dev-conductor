import { AgentAdapter } from "../../core/types";
import { runProcess } from "../../core/utils";
import { ClaudeCodeAdapter } from "./claude-code-adapter";
import { CodexCliAdapter } from "./codex-cli-adapter";

interface CapabilityCheck {
  readonly available: boolean;
  readonly unavailableReason?: string;
}

export async function createCodexCliAdapter(command = "codex"): Promise<AgentAdapter> {
  const check = await checkCodexCli(command);
  return new CodexCliAdapter({
    command,
    available: check.available,
    unavailableReason: check.unavailableReason,
  });
}

export async function createClaudeCodeAdapter(command = "claude"): Promise<AgentAdapter> {
  const check = await checkClaudeCode(command);
  return new ClaudeCodeAdapter({
    command,
    available: check.available,
    unavailableReason: check.unavailableReason,
  });
}

async function checkCodexCli(command: string): Promise<CapabilityCheck> {
  const rootHelp = await commandOutput(command, ["--help"]);
  if (!rootHelp.available) {
    return rootHelp;
  }

  const execHelp = await commandOutput(command, ["exec", "--help"]);
  if (!execHelp.available) {
    return unavailable(`Command found, but ${command} exec --help is not runnable.`);
  }

  const missingExec = missingCapabilities(execHelp.output, [
    { name: "JSON event output", flags: ["--json"] },
    { name: "working directory selection", flags: ["-C", "--cd"] },
    { name: "sandbox selection", flags: ["-s", "--sandbox"] },
    { name: "last-message output", flags: ["-o", "--output-last-message"] },
    { name: "resume subcommand", flags: ["resume"] },
  ]);
  if (missingExec.length > 0) {
    return unavailable(`Missing required Codex exec support: ${missingExec.join(", ")}.`);
  }

  const resumeHelp = await commandOutput(command, ["exec", "resume", "--help"]);
  if (!resumeHelp.available) {
    return unavailable(`Command found, but ${command} exec resume --help is not runnable.`);
  }

  const missingResume = missingCapabilities(resumeHelp.output, [
    { name: "JSON event output", flags: ["--json"] },
    { name: "last-message output", flags: ["-o", "--output-last-message"] },
  ]);
  if (missingResume.length > 0) {
    return unavailable(`Missing required Codex resume support: ${missingResume.join(", ")}.`);
  }

  return { available: true };
}

async function checkClaudeCode(command: string): Promise<CapabilityCheck> {
  const help = await commandOutput(command, ["--help"]);
  if (!help.available) {
    return help;
  }

  const missing = missingCapabilities(help.output, [
    { name: "non-interactive print mode", flags: ["-p"] },
    { name: "structured output", flags: ["--output-format"] },
    { name: "permission mode", flags: ["--permission-mode"] },
    { name: "session resume", flags: ["--resume"] },
  ]);
  if (missing.length > 0) {
    return unavailable(`Missing required Claude Code support: ${missing.join(", ")}.`);
  }

  return { available: true };
}

async function commandOutput(command: string, args: readonly string[]): Promise<CapabilityCheck & { readonly output: string }> {
  const result = await runProcess(command, args, { cwd: process.cwd() }).catch(() => null);
  if (!result || result.exitCode !== 0) {
    return {
      available: false,
      unavailableReason: `Command not found or not runnable: ${command}`,
      output: "",
    };
  }

  return {
    available: true,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

function unavailable(unavailableReason: string): CapabilityCheck {
  return {
    available: false,
    unavailableReason,
  };
}

function missingCapabilities(
  helpText: string,
  required: readonly { readonly name: string; readonly flags: readonly string[] }[],
): string[] {
  return required
    .filter((capability) => !capability.flags.some((flag) => helpText.includes(flag)))
    .map((capability) => capability.name);
}
