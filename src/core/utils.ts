import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Environment variables that are always preserved so that subprocesses can
 * still resolve binaries and basic locale/temp settings even when an
 * environment allowlist is enforced.
 */
const BASE_ENV_KEYS: readonly string[] = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SHELL",
  "USER",
  "LOGNAME",
  "PWD",
  "SystemRoot",
  "COMSPEC",
];

/**
 * Build an environment object restricted to an allowlist.
 *
 * When the allowlist is empty the full parent environment is returned
 * unchanged (no restriction). When it is non-empty the result contains only a
 * minimal safe base (PATH/HOME/locale/temp) plus the allowlisted names.
 */
export function buildAllowlistedEnv(
  allowlist: readonly string[],
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (allowlist.length === 0) {
    return baseEnv;
  }

  const allowed = new Set<string>([...BASE_ENV_KEYS, ...allowlist]);
  const filtered: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && allowed.has(key)) {
      filtered[key] = value;
    }
  }
  return filtered;
}

export function hashString(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Parse `git status --porcelain` output into changed paths.
 *
 * Handles rename/copy entries (keeps the destination path after ` -> `) and
 * strips the double-quoted form git uses for paths with special characters.
 * Run git with `-c core.quotepath=false` to avoid octal-escaped unicode.
 */
export function parseGitPorcelain(stdout: string): string[] {
  const files: string[] = [];
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line.length < 4) {
      continue;
    }
    const status = line.slice(0, 2);
    let candidate = line.slice(3);
    if (status.includes("R") || status.includes("C")) {
      const parts = candidate.split(" -> ");
      candidate = parts[parts.length - 1];
    }
    if (candidate.length >= 2 && candidate.startsWith('"') && candidate.endsWith('"')) {
      candidate = candidate.slice(1, -1);
    }
    if (candidate.length > 0) {
      files.push(candidate);
    }
  }
  return files;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

export async function readText(filePath: string): Promise<string> {
  return fs.readFile(filePath, "utf8");
}

export async function readTextIfExists(filePath: string): Promise<string> {
  return (await fileExists(filePath)) ? readText(filePath) : "";
}

export async function writeText(filePath: string, value: string): Promise<void> {
  await ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, value, "utf8");
}

export async function appendText(filePath: string, value: string): Promise<void> {
  await ensureDir(path.dirname(filePath));
  await fs.appendFile(filePath, value, "utf8");
}

export async function readJson<T>(filePath: string): Promise<T> {
  const raw = await readText(filePath);
  return JSON.parse(raw) as T;
}

export async function writeJson(filePath: string, value: unknown): Promise<void> {
  await writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Write JSON by writing to a temporary sibling file and renaming it into place,
 * so concurrent readers never observe a torn/partial file.
 */
export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmpPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await fs.rename(tmpPath, filePath);
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run `fn` while holding a best-effort cross-process lock file.
 *
 * The lock file's existence is the lock. If it cannot be acquired within the
 * retry budget (e.g. a stale lock from a crashed process), `fn` still runs so
 * the caller never deadlocks; this is a pragmatic guard until the state layer
 * moves to a transactional store.
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: { readonly retries?: number; readonly delayMs?: number } = {},
): Promise<T> {
  const retries = options.retries ?? 50;
  const delayMs = options.delayMs ?? 20;
  await ensureDir(path.dirname(lockPath));

  let acquired = false;
  for (let attempt = 0; attempt < retries && !acquired; attempt += 1) {
    try {
      const handle = await fs.open(lockPath, "wx");
      await handle.close();
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      await delay(delayMs);
    }
  }

  try {
    return await fn();
  } finally {
    if (acquired) {
      await fs.rm(lockPath, { force: true });
    }
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "run";
}

export function createRunId(prefix = "run"): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${stamp}-${random}`;
}

export function expandHome(inputPath: string): string {
  if (inputPath === "~") {
    return os.homedir();
  }
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function resolveFrom(cwd: string, candidate: string): string {
  return path.isAbsolute(candidate) ? candidate : path.resolve(cwd, candidate);
}

export function uniqueStrings(values: readonly string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.trim().length > 0))).sort();
}

export function compactLines(value: string): string {
  return value
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

export function renderTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (match, key: string) => values[key] ?? match);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function runProcess(
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly input?: string;
    readonly env?: NodeJS.ProcessEnv;
  },
): Promise<ProcessResult> {
  return new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    if (options.input) {
      child.stdin.write(options.input);
    }
    child.stdin.end();
  });
}

export async function runShellCommand(
  command: string,
  cwd: string,
  options: { readonly env?: NodeJS.ProcessEnv } = {},
): Promise<ProcessResult> {
  return new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}
