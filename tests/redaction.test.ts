import { describe, expect, it } from "vitest";
import { buildRedactor, commandLooksDestructive } from "../src/core/security/redaction";

describe("security utilities", () => {
  it("redacts configured secret values", () => {
    const redactor = buildRedactor(["TOKEN"], { DEMO_TOKEN: "secret-value" });
    expect(redactor("value=secret-value")).toBe("value=[REDACTED]");
  });

  it("detects destructive commands", () => {
    expect(commandLooksDestructive("rm -rf .agent-runs")).toBe(true);
    expect(commandLooksDestructive("npm test")).toBe(false);
  });
});
