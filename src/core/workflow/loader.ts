import path from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { ErrorObject } from "ajv";
import YAML from "yaml";
import { WorkflowDefinition, WorkflowState } from "../types";
import { isRecord, readText } from "../utils";
import { workflowJsonSchema } from "./schema";

export interface WorkflowValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly workflow?: WorkflowDefinition;
}

const terminalTargets = new Set(["done", "paused", "failed"]);

export async function loadWorkflowFile(filePath: string): Promise<WorkflowValidationResult> {
  const raw = await readText(filePath);
  return validateWorkflowYaml(raw, filePath);
}

export function validateWorkflowYaml(raw: string, source = "workflow.yaml"): WorkflowValidationResult {
  let parsed: unknown;
  try {
    parsed = YAML.parse(raw) as unknown;
  } catch (error) {
    return {
      valid: false,
      errors: [`${source}: YAML parse failed: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  return validateWorkflowObject(parsed, source);
}

export function validateWorkflowObject(value: unknown, source = "workflow.yaml"): WorkflowValidationResult {
  const ajv = new Ajv2020({ allErrors: true });
  const validate = ajv.compile(workflowJsonSchema);
  const valid = validate(value);

  if (!valid) {
    return {
      valid: false,
      errors: formatAjvErrors(source, validate.errors ?? []),
    };
  }

  const workflow = value as WorkflowDefinition;
  const semanticErrors = validateWorkflowSemantics(workflow, source);

  return {
    valid: semanticErrors.length === 0,
    errors: semanticErrors,
    workflow: semanticErrors.length === 0 ? workflow : undefined,
  };
}

export function firstState(workflow: WorkflowDefinition): WorkflowState {
  const state = workflow.states[0];
  if (!state) {
    throw new Error("Workflow has no states.");
  }
  return state;
}

export function stateById(workflow: WorkflowDefinition, stateId: string): WorkflowState | undefined {
  return workflow.states.find((state) => state.id === stateId);
}

function validateWorkflowSemantics(workflow: WorkflowDefinition, source: string): string[] {
  const errors: string[] = [];
  const stateIds = new Set<string>();

  for (const state of workflow.states) {
    if (stateIds.has(state.id)) {
      errors.push(`${source}: duplicate state id "${state.id}"`);
    }
    stateIds.add(state.id);

    if (state.type === "agent.run") {
      if (!state.agent) {
        errors.push(`${source}: agent.run state "${state.id}" must define agent`);
      } else if (!workflow.agents[state.agent]) {
        errors.push(`${source}: agent.run state "${state.id}" references unknown agent "${state.agent}"`);
      }
      if (!state.prompt) {
        errors.push(`${source}: agent.run state "${state.id}" must define prompt`);
      }
    }

    if (state.type === "gate.human" && (!state.options || state.options.length === 0)) {
      errors.push(`${source}: gate.human state "${state.id}" must define options`);
    }

    if (state.type === "command.run" && (!state.commands || state.commands.length === 0)) {
      errors.push(`${source}: command.run state "${state.id}" must define commands`);
    }
  }

  for (const [fromState, transition] of Object.entries(workflow.transitions)) {
    if (!stateIds.has(fromState)) {
      errors.push(`${source}: transitions include unknown source state "${fromState}"`);
    }

    const targets = typeof transition === "string" ? [transition] : Object.values(transition);
    for (const target of targets) {
      if (!stateIds.has(target) && !terminalTargets.has(target)) {
        errors.push(`${source}: transition from "${fromState}" points to unknown state "${target}"`);
      }
    }
  }

  return errors;
}

function formatAjvErrors(source: string, errors: readonly ErrorObject[]): string[] {
  return errors.map((error) => {
    const location = error.instancePath || "/";
    const message = error.message ?? "invalid value";
    const details = isRecord(error.params) ? ` ${JSON.stringify(error.params)}` : "";
    return `${source}: ${location} ${message}${details}`;
  });
}

export function workflowNameFromPath(filePath: string): string {
  return path.basename(filePath, path.extname(filePath));
}
