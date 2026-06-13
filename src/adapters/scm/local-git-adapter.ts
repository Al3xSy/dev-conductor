import os from "node:os";
import path from "node:path";
import {
  CommitInput,
  CommitResult,
  CreatePrInput,
  DiffInput,
  DiffResult,
  PrepareWorkspaceInput,
  PullRequestResult,
  PushInput,
  PushResult,
  ScmAdapter,
  ScmStatus,
  WorkspaceContext,
} from "../../core/types";
import { ensureDir, parseGitPorcelain, runProcess, slugify, uniqueStrings } from "../../core/utils";

export class LocalGitAdapter implements ScmAdapter {
  public readonly id = "local-git";

  public async prepareWorkspace(input: PrepareWorkspaceInput): Promise<WorkspaceContext> {
    const repoPath = path.resolve(input.repoPath);
    const branchName = `${input.branchPrefix}${slugify(input.runId)}`;
    const workspacePath = path.join(input.workspaceRoot, slugify(input.runId));
    await ensureDir(input.workspaceRoot);

    const isGitRepo = await git(repoPath, ["rev-parse", "--show-toplevel"]);
    if (isGitRepo.exitCode !== 0) {
      return {
        repoPath,
        workspacePath: repoPath,
        baseBranch: input.baseBranch,
        branchName: "(not a git repository)",
        prepared: false,
      };
    }

    const insideWorktree = await git(workspacePath, ["rev-parse", "--is-inside-work-tree"]).catch(() => null);
    if (insideWorktree?.exitCode === 0) {
      return {
        repoPath,
        workspacePath,
        baseBranch: input.baseBranch,
        branchName,
        prepared: true,
      };
    }

    const branchExists = await git(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`]);
    const args = branchExists.exitCode === 0
      ? ["worktree", "add", workspacePath, branchName]
      : ["worktree", "add", "-b", branchName, workspacePath, input.baseBranch];
    const result = await git(repoPath, args);

    if (result.exitCode !== 0) {
      return {
        repoPath,
        workspacePath: repoPath,
        baseBranch: input.baseBranch,
        branchName,
        prepared: false,
      };
    }

    return {
      repoPath,
      workspacePath,
      baseBranch: input.baseBranch,
      branchName,
      prepared: true,
    };
  }

  public async getDiff(input: DiffInput): Promise<DiffResult> {
    const workspacePath = input.workspace.workspacePath;
    const baseBranch = input.workspace.baseBranch;
    const baseStat = await gitOutputAllowFailure(workspacePath, ["diff", "--stat", `${baseBranch}...HEAD`]);
    const worktreeStat = await gitOutputAllowFailure(workspacePath, ["diff", "--stat"]);
    const patch = [
      await gitOutputAllowFailure(workspacePath, ["diff", `${baseBranch}...HEAD`]),
      await gitOutputAllowFailure(workspacePath, ["diff"]),
      await gitOutputAllowFailure(workspacePath, ["diff", "--cached"]),
      await untrackedPatch(workspacePath),
    ]
      .filter(Boolean)
      .join("\n");
    const untrackedFiles = splitNull(
      await gitOutputAllowFailure(workspacePath, ["ls-files", "--others", "--exclude-standard", "-z"]),
    );
    const changedFiles = uniqueStrings([
      ...splitLines(await gitOutputAllowFailure(workspacePath, ["diff", "--name-only", `${baseBranch}...HEAD`])),
      ...splitLines(await gitOutputAllowFailure(workspacePath, ["diff", "--name-only"])),
      ...splitLines(await gitOutputAllowFailure(workspacePath, ["diff", "--cached", "--name-only"])),
      ...untrackedFiles,
    ]);

    return {
      stat: [baseStat, worktreeStat].filter(Boolean).join("\n") || "(empty)",
      patch,
      changedFiles,
    };
  }

  public async getStatus(workspace: WorkspaceContext): Promise<ScmStatus> {
    const branchName = (await gitOutputAllowFailure(workspace.workspacePath, ["branch", "--show-current"])) || workspace.branchName;
    const statusText = await gitOutputAllowFailure(workspace.workspacePath, [
      "-c",
      "core.quotepath=false",
      "status",
      "--porcelain",
    ]);
    const changedFiles = uniqueStrings(parseGitPorcelain(statusText));

    return {
      branchName,
      statusText: statusText || "clean",
      changedFiles,
    };
  }

  public async commit(input: CommitInput): Promise<CommitResult> {
    const cwd = input.workspace.workspacePath;
    const env = input.env;
    await gitOrThrow(cwd, ["add", "-A"], "git add", env);

    const status = await git(cwd, ["status", "--porcelain"], env);
    if (status.exitCode === 0 && status.stdout.trim().length > 0) {
      await gitOrThrow(cwd, ["commit", "-m", input.message], "git commit", env);
    }

    const head = await gitOrThrow(cwd, ["rev-parse", "HEAD"], "git rev-parse HEAD", env);
    return { sha: head.stdout.trim() };
  }

  public async push(input: PushInput): Promise<PushResult> {
    const cwd = input.workspace.workspacePath;
    const remote = input.remote && input.remote.length > 0 ? input.remote : "origin";
    await gitOrThrow(cwd, ["push", "-u", remote, input.workspace.branchName], "git push", input.env);
    return { remote };
  }

  public async createPullRequest(input: CreatePrInput): Promise<PullRequestResult> {
    const cwd = input.workspace.workspacePath;
    const result = await runProcess(
      "gh",
      [
        "pr",
        "create",
        "--title",
        input.title,
        "--body",
        input.body,
        "--head",
        input.workspace.branchName,
        "--base",
        input.workspace.baseBranch,
      ],
      { cwd, env: input.env },
    ).catch((error: unknown) => {
      throw new Error(`gh pr create is unavailable: ${error instanceof Error ? error.message : String(error)}`);
    });

    if (result.exitCode !== 0) {
      throw new Error(`gh pr create failed: ${result.stderr || result.stdout || "unknown error"}`);
    }

    return { url: extractUrl(result.stdout) || result.stdout.trim() };
  }
}

async function gitOrThrow(cwd: string, args: readonly string[], label: string, env?: NodeJS.ProcessEnv) {
  const result = await git(cwd, args, env);
  if (result.exitCode !== 0) {
    throw new Error(`${label} failed: ${result.stderr || result.stdout || `exit ${result.exitCode}`}`);
  }
  return result;
}

function extractUrl(value: string): string {
  const match = value.match(/https?:\/\/\S+/);
  return match ? match[0] : "";
}

async function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) {
  return runProcess("git", args, { cwd, env });
}

async function gitOutputAllowFailure(cwd: string, args: readonly string[]): Promise<string> {
  const result = await git(cwd, args).catch(() => null);
  return result?.exitCode === 0 ? result.stdout.trim() : "";
}

async function gitOutputAllowDiff(cwd: string, args: readonly string[]): Promise<string> {
  const result = await git(cwd, args).catch(() => null);
  return result && (result.exitCode === 0 || result.exitCode === 1) ? result.stdout.trim() : "";
}

async function untrackedPatch(cwd: string): Promise<string> {
  const files = splitNull(await gitOutputAllowFailure(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]));
  const patches = await Promise.all(
    files.map((file) => gitOutputAllowDiff(cwd, ["diff", "--no-index", "--", os.devNull, file])),
  );
  return patches.filter(Boolean).join("\n");
}

function splitLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function splitNull(value: string): string[] {
  return value
    .split("\0")
    .filter((line) => line.length > 0);
}
