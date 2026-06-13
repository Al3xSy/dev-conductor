import path from "node:path";
import { TaskContext, TaskSourceAdapter } from "../../core/types";
import { compactLines, readText, resolveFrom } from "../../core/utils";

export class LocalMarkdownTaskAdapter implements TaskSourceAdapter {
  public readonly id = "local";

  public constructor(private readonly cwd: string) {}

  public async getTask(ref: string): Promise<TaskContext> {
    const taskPath = this.normalizeRef(ref);
    const raw = await readText(taskPath);
    const title = extractTitle(raw) || path.basename(taskPath);

    return {
      id: taskPath,
      source: this.id,
      title,
      description: compactLines(raw),
      url: `file:${taskPath}`,
      status: "local",
      comments: [],
      attachments: [],
      labels: [],
      assignees: [],
      rawPayloadRedacted: {
        path: taskPath,
        title,
      },
    };
  }

  private normalizeRef(ref: string): string {
    const localPrefix = "local:";
    const rawPath = ref.startsWith(localPrefix) ? ref.slice(localPrefix.length) : ref;
    return resolveFrom(this.cwd, rawPath);
  }
}

function extractTitle(markdown: string): string {
  const heading = markdown
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("# "));
  return heading ? heading.replace(/^#\s+/, "").trim() : "";
}
