import { promises as fs } from "node:fs";
import path from "node:path";

export interface SecretScanFinding {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

export function buildRedactor(
  patterns: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): (value: string) => string {
  const patternRegexes = patterns.map((pattern) => new RegExp(pattern, "i"));
  const secrets = Object.entries(env)
    .flatMap(([key, value]) =>
      value !== undefined && value.length >= 4 && patternRegexes.some((regex) => regex.test(key)) ? [value] : [],
    )
    .sort((a, b) => b.length - a.length);

  return (value: string): string => {
    let redacted = value;
    for (const secret of secrets) {
      redacted = redacted.split(secret).join("[REDACTED]");
    }
    return redacted;
  };
}

const suspiciousPatterns: readonly { readonly reason: string; readonly regex: RegExp }[] = [
  { reason: "possible private key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { reason: "possible API key", regex: /\b(?:api[_-]?key|token|secret|password)\b\s*[:=]\s*['"]?[^'"\s]+/i },
  { reason: "possible email address", regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { reason: "possible local absolute path", regex: /\/(?:Users|home)\/[A-Za-z0-9._-]+\/[^\s)]+/ },
  { reason: "possible ClickUp task id", regex: /\b86[a-z0-9]{7,}\b/i },
];

export async function scanPathForSecrets(rootPath: string): Promise<SecretScanFinding[]> {
  const findings: SecretScanFinding[] = [];
  await scanRecursive(rootPath, findings);
  return findings;
}

async function scanRecursive(currentPath: string, findings: SecretScanFinding[]): Promise<void> {
  const stat = await fs.stat(currentPath);
  const baseName = path.basename(currentPath);

  if (stat.isDirectory()) {
    if ([".git", "node_modules", "dist", "coverage", ".agent-runs", ".agent-workspaces", ".agent-workflow"].includes(baseName)) {
      return;
    }
    const entries = await fs.readdir(currentPath);
    for (const entry of entries) {
      await scanRecursive(path.join(currentPath, entry), findings);
    }
    return;
  }

  if (!stat.isFile() || stat.size > 1_000_000) {
    return;
  }

  const raw = await fs.readFile(currentPath, "utf8").catch(() => "");
  const lines = raw.split("\n");
  lines.forEach((line, index) => {
    if (line.includes("placeholder") || line.includes("do_not_use") || line.includes("do-not-use")) {
      return;
    }

    for (const pattern of suspiciousPatterns) {
      if (pattern.regex.test(line)) {
        findings.push({
          file: currentPath,
          line: index + 1,
          reason: pattern.reason,
        });
      }
    }
  });
}

export function commandLooksDestructive(command: string): boolean {
  return /\b(rm\s+-rf|git\s+reset|git\s+clean|git\s+checkout\s+--|drop\s+database|truncate\s+table)\b/i.test(command);
}
