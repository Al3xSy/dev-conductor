import path from "node:path";
import { RuntimeConfig, WorkflowRun } from "../types";
import { ensureDir, fileExists, nowIso, readJson, writeJsonAtomic, withFileLock } from "../utils";

export interface RunIndexEntry {
  readonly id: string;
  readonly status: WorkflowRun["status"];
  readonly taskTitle: string;
  readonly updatedAt: string;
}

interface RunIndex {
  readonly runs: readonly RunIndexEntry[];
}

export class JsonStateStore {
  public constructor(private readonly config: RuntimeConfig) {}

  public runDir(runId: string): string {
    return path.join(this.config.runsRoot, runId);
  }

  public statePath(runId: string): string {
    return path.join(this.runDir(runId), "state.json");
  }

  public async read(runId: string): Promise<WorkflowRun | null> {
    const statePath = this.statePath(runId);
    if (!(await fileExists(statePath))) {
      return null;
    }
    return readJson<WorkflowRun>(statePath);
  }

  public async write(run: WorkflowRun): Promise<WorkflowRun> {
    const nextRun: WorkflowRun = {
      ...run,
      updatedAt: nowIso(),
    };
    await ensureDir(this.runDir(run.id));
    await writeJsonAtomic(this.statePath(run.id), nextRun);
    await this.writeIndex(nextRun);
    return nextRun;
  }

  public async update(run: WorkflowRun, patch: Partial<Omit<WorkflowRun, "id" | "createdAt">>): Promise<WorkflowRun> {
    return this.write({
      ...run,
      ...patch,
    });
  }

  public async list(): Promise<readonly RunIndexEntry[]> {
    const index = await this.readIndex(this.config.databasePath);
    return index.runs;
  }

  private async writeIndex(run: WorkflowRun): Promise<void> {
    const indexPath = this.config.databasePath;
    // Serialize the read-modify-write of the shared index so concurrent
    // processes do not clobber each other's entries.
    await withFileLock(`${indexPath}.lock`, async () => {
      const current = await this.readIndex(indexPath);
      const withoutRun = current.runs.filter((item) => item.id !== run.id);
      const next: RunIndex = {
        runs: [
          ...withoutRun,
          {
            id: run.id,
            status: run.status,
            taskTitle: run.taskTitle,
            updatedAt: run.updatedAt,
          },
        ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      };
      await writeJsonAtomic(indexPath, next);
    });
  }

  private async readIndex(indexPath: string): Promise<RunIndex> {
    if (!(await fileExists(indexPath))) {
      return { runs: [] };
    }
    return readJson<RunIndex>(indexPath);
  }
}
