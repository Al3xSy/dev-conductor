import { promises as fs } from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { createDefaultRegistry } from "../adapters/register-defaults";
import { loadRuntimeConfig } from "../core/config/config";
import { WorkflowEngine } from "../core/engine/workflow-engine";
import { scanPathForSecrets } from "../core/security/redaction";
import { JsonStateStore } from "../core/state/json-state-store";
import { WorkflowState } from "../core/types";
import { fileExists, readText, runProcess } from "../core/utils";
import { loadWorkflowFile, stateById } from "../core/workflow/loader";
import { formatRunSummary } from "./format";
import { askText } from "./prompts";

interface CliRuntimeOptions {
  readonly config?: string;
  readonly workspaceRoot?: string;
  readonly runsRoot?: string;
  readonly baseBranch?: string;
}

export async function main(argv: readonly string[] = process.argv): Promise<void> {
  const program = new Command();

  program
    .name("devconductor")
    .description("Dev Conductor - a human-guided workflow engine for AI coding agents.")
    .version("0.1.0")
    .option("--config <file>", "runtime config YAML file")
    .option("--workspace-root <path>", "override generated workspace root")
    .option("--runs-root <path>", "override run artifact root")
    .option("--base-branch <branch>", "override SCM base branch");

  program.command("doctor").description("Check local tool availability.").action(async () => runDoctor(cliOptions(program)));

  const workflow = program.command("workflow").description("Workflow utilities.");
  workflow
    .command("validate")
    .argument("<file>", "workflow YAML file")
    .description("Validate a workflow YAML file.")
    .action(async (file: string) => validateWorkflow(file));

  const adapters = program.command("adapters").description("Adapter utilities.");
  adapters.command("list").description("List registered adapters.").action(async () => listAdapters(cliOptions(program)));

  const security = program.command("security").description("Security utilities.");
  security.command("scan").description("Scan the repository for possible secrets or private data.").action(scanCurrentRepository);

  const runs = program.command("runs").description("Run utilities.");
  runs.command("list").description("List recorded workflow runs, most recent first.").action(async () => listRuns(cliOptions(program)));

  program
    .command("run")
    .requiredOption("--workflow <file>", "workflow YAML file")
    .requiredOption("--task <ref>", "task reference, such as local:examples/tasks/demo.md")
    .requiredOption("--repo <path>", "repository path")
    .option("--agent <adapter>", "override all workflow agents with an adapter")
    .description("Start a workflow run.")
    .action(async (options: { workflow: string; task: string; repo: string; agent?: string }) => {
      await runWorkflow(options, cliOptions(program));
    });

  program
    .command("resume")
    .argument("<run-id>", "run id")
    .option("--choice <choice>", "gate choice")
    .description("Resume a paused workflow run.")
    .action(async (runId: string, options: { choice?: string }) => resumeWorkflow(runId, options.choice, cliOptions(program)));

  program
    .command("approve")
    .argument("<run-id>", "run id")
    .description("Resume a paused workflow using the approve choice.")
    .action(async (runId: string) => resumeWorkflow(runId, "approve", cliOptions(program)));

  program
    .command("reject")
    .argument("<run-id>", "run id")
    .description("Resume a paused workflow using request_changes when available, otherwise stop.")
    .action(async (runId: string) => {
      const choice = await inferRejectChoice(runId, cliOptions(program));
      await resumeWorkflow(runId, choice, cliOptions(program));
    });

  program.command("status").argument("<run-id>", "run id").description("Show run status.").action(async (runId: string) => {
    await showStatus(runId, cliOptions(program));
  });
  program.command("logs").argument("<run-id>", "run id").description("Print run event log.").action(async (runId: string) => {
    await showLogs(runId, cliOptions(program));
  });
  program.command("stop").argument("<run-id>", "run id").description("Stop a paused/running workflow.").action(async (runId: string) => {
    await stopRun(runId, cliOptions(program));
  });

  await program.parseAsync(argv);
}

function cliOptions(program: Command): CliRuntimeOptions {
  return program.opts<CliRuntimeOptions>();
}

async function runtime(options: CliRuntimeOptions = {}) {
  const cwd = process.cwd();
  const config = await loadRuntimeConfig({
    cwd,
    configPath: options.config,
    workspaceRoot: options.workspaceRoot,
    runsRoot: options.runsRoot,
    baseBranch: options.baseBranch,
  });
  const registry = await createDefaultRegistry(cwd);
  const store = new JsonStateStore(config);
  const engine = new WorkflowEngine(cwd, config, registry, store);
  return { cwd, config, registry, store, engine };
}

async function runDoctor(options: CliRuntimeOptions): Promise<void> {
  const { config, registry } = await runtime(options);
  console.log("Dev Conductor doctor");
  console.log(`Node: ${process.version}`);
  console.log(`Runs root: ${config.runsRoot}`);
  console.log(`Workspace root: ${config.workspaceRoot}`);
  console.log(`State path: ${config.databasePath}`);
  console.log("Telemetry: disabled by default");

  await printCheck("git", async () => {
    const result = await runProcess("git", ["--version"], { cwd: process.cwd() });
    if (result.exitCode !== 0) {
      throw new Error(result.stderr || result.stdout || "git unavailable");
    }
    return result.stdout.trim();
  });

  for (const adapter of registry.listAgentAdapters()) {
    const capabilities = adapter.capabilities();
    console.log(
      `agent ${adapter.id}: ${capabilities.unavailableReason ? `unavailable (${capabilities.unavailableReason})` : "available"}`,
    );
  }
}

async function validateWorkflow(file: string): Promise<void> {
  const result = await loadWorkflowFile(path.resolve(file));
  if (!result.valid) {
    console.log("Workflow invalid");
    console.log(result.errors.join("\n"));
    process.exitCode = 1;
    return;
  }

  console.log(`Workflow valid: ${result.workflow?.name}@${result.workflow?.version}`);
}

async function listAdapters(options: CliRuntimeOptions): Promise<void> {
  const { registry } = await runtime(options);
  console.log("Agent adapters");
  for (const adapter of registry.listAgentAdapters()) {
    const capabilities = adapter.capabilities();
    console.log(`- ${adapter.id}: ${adapter.displayName} (${capabilities.riskLevel})`);
  }
  console.log("\nTask source adapters");
  for (const adapter of registry.listTaskSourceAdapters()) {
    console.log(`- ${adapter.id}`);
  }
  console.log("\nSCM adapters");
  for (const adapter of registry.listScmAdapters()) {
    console.log(`- ${adapter.id}`);
  }
}

async function runWorkflow(options: {
  readonly workflow: string;
  readonly task: string;
  readonly repo: string;
  readonly agent?: string;
}, runtimeOptions: CliRuntimeOptions): Promise<void> {
  const { cwd, engine } = await runtime(runtimeOptions);
  const run = await engine.start({
    workflowPath: options.workflow,
    taskRef: options.task,
    repoPath: options.repo,
    agentOverride: options.agent,
  });
  console.log(formatRunSummary(run, cwd));
  await printCurrentGate(run.id, runtimeOptions);
}

async function resumeWorkflow(
  runId: string,
  providedChoice: string | undefined,
  runtimeOptions: CliRuntimeOptions,
): Promise<void> {
  const { cwd, engine } = await runtime(runtimeOptions);
  const choice = providedChoice ?? (await askChoice(runId, runtimeOptions));
  const run = await engine.resume({ runId, choice });
  console.log(formatRunSummary(run, cwd));
  await printCurrentGate(run.id, runtimeOptions);
}

async function listRuns(runtimeOptions: CliRuntimeOptions): Promise<void> {
  const { store } = await runtime(runtimeOptions);
  const entries = await store.list();
  if (entries.length === 0) {
    console.log("No runs found.");
    return;
  }
  console.log("RUN ID\tSTATUS\tUPDATED\tTASK");
  for (const entry of entries) {
    console.log(`${entry.id}\t${entry.status}\t${entry.updatedAt}\t${entry.taskTitle}`);
  }
}

async function showStatus(runId: string, runtimeOptions: CliRuntimeOptions): Promise<void> {
  const { cwd, store } = await runtime(runtimeOptions);
  const run = await store.read(runId);
  if (!run) {
    console.log(`Run not found: ${runId}`);
    process.exitCode = 1;
    return;
  }
  console.log(formatRunSummary(run, cwd));
}

async function showLogs(runId: string, runtimeOptions: CliRuntimeOptions): Promise<void> {
  const { store } = await runtime(runtimeOptions);
  const logPath = path.join(store.runDir(runId), "events.jsonl");
  if (!(await fileExists(logPath))) {
    console.log(`No event log found for run ${runId}.`);
    process.exitCode = 1;
    return;
  }
  console.log(await readText(logPath));
}

async function stopRun(runId: string, runtimeOptions: CliRuntimeOptions): Promise<void> {
  const { cwd, store } = await runtime(runtimeOptions);
  const run = await store.read(runId);
  if (!run) {
    console.log(`Run not found: ${runId}`);
    process.exitCode = 1;
    return;
  }
  if (run.status !== "running" && run.status !== "paused") {
    console.log(`Run ${runId} is ${run.status}; only running or paused runs can be stopped.`);
    process.exitCode = 1;
    return;
  }
  const updated = await store.update(run, { status: "stopped" });
  console.log(formatRunSummary(updated, cwd));
}

async function inferRejectChoice(runId: string, runtimeOptions: CliRuntimeOptions): Promise<string> {
  const gate = await currentGate(runId, runtimeOptions);
  const options = gate ? gateOptions(gate) : [];
  if (options.includes("request_changes")) {
    return "request_changes";
  }
  return "stop";
}

async function askChoice(runId: string, runtimeOptions: CliRuntimeOptions): Promise<string> {
  const gate = await currentGate(runId, runtimeOptions);
  if (!gate) {
    return askText("Choice", "stop");
  }
  const options = gateOptions(gate);
  if (options.length === 0) {
    return askText("Choice", "stop");
  }

  console.log(`\nGate: ${gate.id}`);
  if (gate.message) {
    console.log(gate.message);
  }
  options.forEach((option, index) => {
    const defaultMarker = option === "stop" ? " default" : "";
    console.log(`  ${index + 1}. ${option}${defaultMarker}`);
  });

  const answer = await askText("Choose", options.includes("stop") ? "stop" : options[0]);
  const numeric = Number(answer);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= options.length) {
    return options[numeric - 1];
  }
  return answer;
}

async function printCurrentGate(runId: string, runtimeOptions: CliRuntimeOptions): Promise<void> {
  const gate = await currentGate(runId, runtimeOptions);
  if (!gate) {
    return;
  }
  console.log(`\nPaused at gate: ${gate.id}`);
  if (gate.message) {
    console.log(gate.message);
  }
  console.log(`Choices: ${gateOptions(gate).join(", ") || "(none)"}`);
}

async function currentGate(runId: string, runtimeOptions: CliRuntimeOptions): Promise<WorkflowState | null> {
  const { store } = await runtime(runtimeOptions);
  const run = await store.read(runId);
  if (!run || run.status !== "paused") {
    return null;
  }
  const workflow = await loadWorkflowFile(run.workflowPath);
  if (!workflow.valid || !workflow.workflow) {
    return null;
  }
  const state = stateById(workflow.workflow, run.currentStateId);
  return state?.type === "gate.human" || state?.type === "scm.create_pr" ? state : null;
}

function gateOptions(gate: WorkflowState): readonly string[] {
  if (gate.type === "scm.create_pr") {
    return ["approve", "stop"];
  }
  return gate.options ?? [];
}

async function printCheck(label: string, check: () => Promise<string>): Promise<void> {
  try {
    console.log(`ok - ${label}: ${await check()}`);
  } catch (error) {
    console.log(`fail - ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function scanCurrentRepository(): Promise<void> {
  const findings = await scanPathForSecrets(process.cwd());
  if (findings.length === 0) {
    console.log("No possible secrets or private data found.");
    return;
  }

  for (const finding of findings) {
    console.log(`${finding.file}:${finding.line} ${finding.reason}`);
  }
}

export async function removeGeneratedRunData(): Promise<void> {
  for (const dir of [".agent-runs", ".agent-workspaces", ".agent-workflow"]) {
    await fs.rm(path.resolve(dir), { recursive: true, force: true });
  }
}
