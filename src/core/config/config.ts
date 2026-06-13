import path from "node:path";
import dotenv from "dotenv";
import YAML from "yaml";
import { RuntimeConfig } from "../types";
import { expandHome, fileExists, isRecord, readText, resolveFrom } from "../utils";

const defaultConfig: RuntimeConfig = {
  workspaceRoot: ".agent-workspaces",
  runsRoot: ".agent-runs",
  databasePath: ".agent-workflow/state.json",
  branchPrefix: "agent/",
  baseBranch: "main",
  verification: {
    lint: "",
    test: "",
    build: "",
  },
  security: {
    redactEnvPatterns: ["TOKEN", "SECRET", "PASSWORD", "API_KEY", "PRIVATE_KEY"],
    requireConfirmationFor: [
      "commit",
      "push",
      "create_pr",
      "merge",
      "delete_branch",
      "destructive_command",
    ],
    environmentAllowlist: [],
  },
  scm: {
    remote: "origin",
    enablePush: false,
    enablePullRequest: false,
  },
};

export interface LoadConfigOptions {
  readonly cwd: string;
  readonly configPath?: string;
  readonly workspaceRoot?: string;
  readonly runsRoot?: string;
  readonly baseBranch?: string;
}

export async function loadRuntimeConfig(options: LoadConfigOptions): Promise<RuntimeConfig> {
  dotenv.config({ path: path.join(options.cwd, ".env") });

  const projectConfigPath = options.configPath
    ? resolveFrom(options.cwd, options.configPath)
    : await findProjectConfig(options.cwd);
  const userConfigPath = expandHome("~/.config/dev-conductor/config.yaml");

  const fromUser = await loadConfigPartial(userConfigPath);
  const fromProject = projectConfigPath ? await loadConfigPartial(projectConfigPath) : {};

  const merged = mergeConfig(defaultConfig, fromUser);
  const withProject = mergeConfig(merged, fromProject);

  return {
    ...withProject,
    workspaceRoot: resolveFrom(options.cwd, options.workspaceRoot ?? withProject.workspaceRoot),
    runsRoot: resolveFrom(options.cwd, options.runsRoot ?? withProject.runsRoot),
    databasePath: resolveFrom(options.cwd, withProject.databasePath),
    baseBranch: options.baseBranch ?? withProject.baseBranch,
  };
}

async function findProjectConfig(cwd: string): Promise<string> {
  for (const name of ["dev-conductor.config.yaml", ".dev-conductor.yaml"]) {
    const candidate = path.join(cwd, name);
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return "";
}

async function loadConfigPartial(filePath: string): Promise<Partial<RuntimeConfig>> {
  if (!filePath || !(await fileExists(filePath))) {
    return {};
  }

  const parsed = YAML.parse(await readText(filePath)) as unknown;
  if (!isRecord(parsed)) {
    return {};
  }

  const defaults = isRecord(parsed.defaults) ? parsed.defaults : {};
  const verification = isRecord(parsed.verification) ? parsed.verification : {};
  const scm = isRecord(parsed.scm) && isRecord(parsed.scm.default) ? parsed.scm.default : {};
  const security = isRecord(parsed.security) ? parsed.security : {};

  return {
    workspaceRoot: getString(defaults.workspaceRoot),
    runsRoot: getString(defaults.runsRoot),
    databasePath: getString(defaults.database),
    baseBranch: getString(scm.baseBranch),
    branchPrefix: getString(scm.branchPrefix),
    verification: {
      lint: getString(verification.lint) ?? "",
      test: getString(verification.test) ?? "",
      build: getString(verification.build) ?? "",
    },
    security: {
      redactEnvPatterns: getStringArray(security.redactEnvPatterns) ?? defaultConfig.security.redactEnvPatterns,
      requireConfirmationFor:
        getStringArray(security.requireConfirmationFor) ?? defaultConfig.security.requireConfirmationFor,
      environmentAllowlist:
        getStringArray(security.environmentAllowlist) ?? defaultConfig.security.environmentAllowlist,
    },
    scm: {
      remote: getString(scm.remote) ?? defaultConfig.scm?.remote,
      enablePush: getBoolean(scm.enablePush) ?? defaultConfig.scm?.enablePush,
      enablePullRequest: getBoolean(scm.enablePullRequest) ?? defaultConfig.scm?.enablePullRequest,
    },
  };
}

function mergeConfig(base: RuntimeConfig, patch: Partial<RuntimeConfig>): RuntimeConfig {
  return {
    workspaceRoot: patch.workspaceRoot ?? base.workspaceRoot,
    runsRoot: patch.runsRoot ?? base.runsRoot,
    databasePath: patch.databasePath ?? base.databasePath,
    baseBranch: patch.baseBranch ?? base.baseBranch,
    branchPrefix: patch.branchPrefix ?? base.branchPrefix,
    verification: {
      lint: patch.verification?.lint ?? base.verification.lint,
      test: patch.verification?.test ?? base.verification.test,
      build: patch.verification?.build ?? base.verification.build,
    },
    security: {
      redactEnvPatterns: patch.security?.redactEnvPatterns ?? base.security.redactEnvPatterns,
      requireConfirmationFor: patch.security?.requireConfirmationFor ?? base.security.requireConfirmationFor,
      environmentAllowlist: patch.security?.environmentAllowlist ?? base.security.environmentAllowlist ?? [],
    },
    scm: {
      remote: patch.scm?.remote ?? base.scm?.remote,
      enablePush: patch.scm?.enablePush ?? base.scm?.enablePush,
      enablePullRequest: patch.scm?.enablePullRequest ?? base.scm?.enablePullRequest,
    },
  };
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function getStringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
}

function getBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
