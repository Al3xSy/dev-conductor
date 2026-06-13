import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalMarkdownTaskAdapter } from "../src/adapters/tasks/local-markdown-task-adapter";

describe("local markdown task adapter", () => {
  it("loads a local markdown task", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-task-"));
    const taskPath = path.join(dir, "task.md");
    await writeFile(taskPath, "# Demo task\n\nDo the work.\n", "utf8");

    const adapter = new LocalMarkdownTaskAdapter(dir);
    const task = await adapter.getTask("local:task.md");

    expect(task.title).toBe("Demo task");
    expect(task.source).toBe("local");
    expect(task.description).toContain("Do the work.");
  });
});
