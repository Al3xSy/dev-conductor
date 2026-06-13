import path from "node:path";
import { appendText } from "../utils";

export interface RunEvent {
  readonly type: string;
  readonly runId: string;
  readonly stateId?: string;
  readonly message?: string;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly timestamp: string;
}

export class EventLog {
  public constructor(private readonly runDir: string) {}

  public async append(event: RunEvent): Promise<void> {
    await appendText(path.join(this.runDir, "events.jsonl"), `${JSON.stringify(event)}\n`);
  }
}
