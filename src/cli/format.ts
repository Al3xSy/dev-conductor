import path from "node:path";
import { WorkflowRun } from "../core/types";

export function formatRunSummary(run: WorkflowRun, cwd: string): string {
  return [
    `Run: ${run.id}`,
    `Workflow: ${run.workflowName}@${run.workflowVersion}`,
    `Status: ${run.status}`,
    `Current state: ${run.currentStateId}`,
    `Task: ${run.taskTitle} (${run.taskSource})`,
    `Workspace: ${path.relative(cwd, run.workspacePath) || run.workspacePath}`,
    `Branch: ${run.branchName}`,
    `Artifacts: ${run.artifacts.length}`,
    `Decisions: ${run.humanDecisions.length}`,
    `Verification runs: ${run.verificationResults.length}`,
    run.error ? `Error: ${run.error}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
