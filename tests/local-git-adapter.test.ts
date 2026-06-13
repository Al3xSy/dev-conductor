import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalGitAdapter } from "../src/adapters/scm/local-git-adapter";
import { runProcess } from "../src/core/utils";

async function initRepo(): Promise<string> {
  const repo = await mkdtemp(path.join(os.tmpdir(), "dc-git-repo-"));
  await runProcess("git", ["init"], { cwd: repo });
  await runProcess("git", ["config", "user.email", "placeholder@example.com"], { cwd: repo });
  await runProcess("git", ["config", "user.name", "Test"], { cwd: repo });
  await runProcess("git", ["checkout", "-b", "main"], { cwd: repo });
  await writeFile(path.join(repo, "README.md"), "# Repo\n", "utf8");
  await runProcess("git", ["add", "-A"], { cwd: repo });
  await runProcess("git", ["commit", "-m", "init"], { cwd: repo });
  return repo;
}

describe("local git adapter", () => {
  it("prepares a worktree, commits worker changes, and reports the diff", async () => {
    const repo = await initRepo();
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "dc-git-ws-"));
    const adapter = new LocalGitAdapter();

    const workspace = await adapter.prepareWorkspace({
      repoPath: repo,
      runId: "run-1",
      baseBranch: "main",
      branchPrefix: "agent/",
      workspaceRoot,
    });

    expect(workspace.prepared).toBe(true);
    expect(workspace.branchName).toBe("agent/run-1");

    await writeFile(path.join(workspace.workspacePath, "feature.txt"), "hello\n", "utf8");

    const statusBefore = await adapter.getStatus(workspace);
    expect(statusBefore.changedFiles).toContain("feature.txt");

    const diffBefore = await adapter.getDiff({ workspace });
    expect(diffBefore.changedFiles).toContain("feature.txt");
    expect(diffBefore.patch).toContain("feature.txt");
    expect(diffBefore.patch).toContain("+hello");

    const commit = await adapter.commit({ workspace, message: "add feature" });
    expect(commit.sha).toMatch(/^[0-9a-f]{40}$/);

    const diff = await adapter.getDiff({ workspace });
    expect(diff.changedFiles).toContain("feature.txt");
    expect(diff.patch).toContain("feature.txt");

    // Nothing left to commit: commit is a no-op that still returns HEAD.
    const second = await adapter.commit({ workspace, message: "noop" });
    expect(second.sha).toBe(commit.sha);
  });
});
