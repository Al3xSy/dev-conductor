import { AgentAdapter, ScmAdapter, TaskSourceAdapter } from "../types";

export class AdapterRegistry {
  private readonly agentAdapters = new Map<string, AgentAdapter>();
  private readonly taskSourceAdapters = new Map<string, TaskSourceAdapter>();
  private readonly scmAdapters = new Map<string, ScmAdapter>();

  public registerAgentAdapter(adapter: AgentAdapter): void {
    this.agentAdapters.set(adapter.id, adapter);
  }

  public registerTaskSourceAdapter(adapter: TaskSourceAdapter): void {
    this.taskSourceAdapters.set(adapter.id, adapter);
  }

  public registerScmAdapter(adapter: ScmAdapter): void {
    this.scmAdapters.set(adapter.id, adapter);
  }

  public getAgentAdapter(id: string): AgentAdapter {
    const adapter = this.agentAdapters.get(id);
    if (!adapter) {
      throw new Error(`Agent adapter not registered: ${id}`);
    }
    return adapter;
  }

  public getTaskSourceAdapter(id: string): TaskSourceAdapter {
    const adapter = this.taskSourceAdapters.get(id);
    if (!adapter) {
      throw new Error(`Task source adapter not registered: ${id}`);
    }
    return adapter;
  }

  public getScmAdapter(id: string): ScmAdapter {
    const adapter = this.scmAdapters.get(id);
    if (!adapter) {
      throw new Error(`SCM adapter not registered: ${id}`);
    }
    return adapter;
  }

  public listAgentAdapters(): readonly AgentAdapter[] {
    return Array.from(this.agentAdapters.values()).sort((a, b) => a.id.localeCompare(b.id));
  }

  public listTaskSourceAdapters(): readonly TaskSourceAdapter[] {
    return Array.from(this.taskSourceAdapters.values()).sort((a, b) => a.id.localeCompare(b.id));
  }

  public listScmAdapters(): readonly ScmAdapter[] {
    return Array.from(this.scmAdapters.values()).sort((a, b) => a.id.localeCompare(b.id));
  }
}
