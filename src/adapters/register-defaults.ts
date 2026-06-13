import { AdapterRegistry } from "../core/registry/adapter-registry";
import { MockAgentAdapter } from "./agents/mock-agent-adapter";
import { createClaudeCodeAdapter, createCodexCliAdapter } from "./agents/provider-stubs";
import { LocalGitAdapter } from "./scm/local-git-adapter";
import { LocalMarkdownTaskAdapter } from "./tasks/local-markdown-task-adapter";

export async function createDefaultRegistry(cwd: string): Promise<AdapterRegistry> {
  const registry = new AdapterRegistry();
  registry.registerAgentAdapter(new MockAgentAdapter());
  registry.registerAgentAdapter(await createCodexCliAdapter());
  registry.registerAgentAdapter(await createClaudeCodeAdapter());
  registry.registerTaskSourceAdapter(new LocalMarkdownTaskAdapter(cwd));
  registry.registerScmAdapter(new LocalGitAdapter());
  return registry;
}
