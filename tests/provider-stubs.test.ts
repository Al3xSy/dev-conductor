import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createClaudeCodeAdapter, createCodexCliAdapter } from "../src/adapters/agents/provider-stubs";

describe("provider adapter factories", () => {
  it("marks Codex available only when required exec and resume flags are present", async () => {
    const command = await fakeCommand(`#!/usr/bin/env bash
set -eu
case "$*" in
  "--help")
    echo "codex help"
    ;;
  "exec --help")
    echo "Commands: resume"
    echo "Options: --json -C --cd -s --sandbox -o --output-last-message"
    ;;
  "exec resume --help")
    echo "Options: --json -o --output-last-message --last"
    ;;
  *)
    exit 2
    ;;
esac
`);

    const adapter = await createCodexCliAdapter(command);
    const capabilities = adapter.capabilities();

    expect(capabilities.unavailableReason).toBeUndefined();
    expect(capabilities.freshSessions).toBe(true);
    expect(capabilities.resumeSessions).toBe(true);
    expect(capabilities.structuredOutput).toBe(true);
    expect(capabilities.readOnly).toBe(true);
  });

  it("reports missing Codex exec capabilities before provider work starts", async () => {
    const command = await fakeCommand(`#!/usr/bin/env bash
set -eu
case "$*" in
  "--help")
    echo "codex help"
    ;;
  "exec --help")
    echo "Options: -C -s -o"
    ;;
  "exec resume --help")
    echo "Options: --json -o"
    ;;
  *)
    exit 2
    ;;
esac
`);

    const adapter = await createCodexCliAdapter(command);
    const capabilities = adapter.capabilities();

    expect(capabilities.freshSessions).toBe(false);
    expect(capabilities.resumeSessions).toBe(false);
    expect(capabilities.unavailableReason).toContain("Missing required Codex exec support");
    expect(capabilities.unavailableReason).toContain("JSON event output");
  });

  it("reports missing Codex resume capabilities", async () => {
    const command = await fakeCommand(`#!/usr/bin/env bash
set -eu
case "$*" in
  "--help")
    echo "codex help"
    ;;
  "exec --help")
    echo "Commands: resume"
    echo "Options: --json -C -s -o"
    ;;
  "exec resume --help")
    echo "Options: -o"
    ;;
  *)
    exit 2
    ;;
esac
`);

    const adapter = await createCodexCliAdapter(command);
    const capabilities = adapter.capabilities();

    expect(capabilities.freshSessions).toBe(false);
    expect(capabilities.unavailableReason).toContain("Missing required Codex resume support");
    expect(capabilities.unavailableReason).toContain("JSON event output");
  });

  it("checks Claude Code non-interactive and resume capabilities", async () => {
    const command = await fakeCommand(`#!/usr/bin/env bash
set -eu
case "$*" in
  "--help")
    echo "Usage: claude -p --output-format json --permission-mode plan --resume session"
    ;;
  *)
    exit 2
    ;;
esac
`);

    const adapter = await createClaudeCodeAdapter(command);
    const capabilities = adapter.capabilities();

    expect(capabilities.unavailableReason).toBeUndefined();
    expect(capabilities.freshSessions).toBe(true);
    expect(capabilities.resumeSessions).toBe(true);
    expect(capabilities.structuredOutput).toBe(true);
    expect(capabilities.readOnly).toBe(true);
  });

  it("reports missing Claude Code capabilities", async () => {
    const command = await fakeCommand(`#!/usr/bin/env bash
set -eu
case "$*" in
  "--help")
    echo "Usage: claude --output-format json"
    ;;
  *)
    exit 2
    ;;
esac
`);

    const adapter = await createClaudeCodeAdapter(command);
    const capabilities = adapter.capabilities();

    expect(capabilities.freshSessions).toBe(false);
    expect(capabilities.unavailableReason).toContain("Missing required Claude Code support");
    expect(capabilities.unavailableReason).toContain("non-interactive print mode");
    expect(capabilities.unavailableReason).toContain("session resume");
  });
});

async function fakeCommand(contents: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dev-conductor-provider-"));
  const commandPath = path.join(dir, "provider");
  await writeFile(commandPath, contents, "utf8");
  await chmod(commandPath, 0o755);
  return commandPath;
}
