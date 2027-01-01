import {
  buildLocalCliInvocation,
  createCliStreamAccumulator,
  getLocalCliPreset,
  localCliPresets,
  nvmCliDirectories,
  type CodexSandbox,
  type ExecutionTraceItem,
  type LocalCliPermissionMode,
  type LocalCliPresetId
} from "@forge/core";
import { spawn } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireWorktreeLock,
  isManagedWorktreePath,
  reclaimOrphanedWorktreeLock,
  releaseWorktreeLock
} from "../workspace/task-workspace.js";

type ActiveCliProcess = {
  pid: number;
  kill: (reason?: "shutdown") => void;
};

const activeLocalCliProcesses = new Set<ActiveCliProcess>();

export function terminateActiveLocalCliProcesses(): number {
  let count = 0;
  for (const proc of [...activeLocalCliProcesses]) {
    try {
      proc.kill("shutdown");
      count += 1;
    } catch {
      // ignore
    }
  }
  return count;
}

export type DetectedLocalCli = {
  id: LocalCliPresetId;
  name: string;
  description: string;
  binary: string;
  installed: boolean;
  resolvedPath: string | null;
  version: string | null;
  versionIssue?: "timeout" | "start" | "exit" | "empty";
  docsHint: string;
  supportsModelFlag: boolean;
  supportsAutoApprove: boolean;
};

export type LocalCliProgressSnapshot = {
  output: string;
  trace: ExecutionTraceItem[];
  sessionId: string | null;
};

export type LocalCliErrorContext = {
  stderr?: string;
  stdout?: string;
  trace?: ExecutionTraceItem[];
  sessionId?: string | null;
  timeoutKind?: "duration" | "idle";
  interruptedByShutdown?: boolean;
};

export function isServerShutdownInterruption(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      (error as LocalCliErrorContext).interruptedByShutdown === true
  );
}

function createCliError(message: string, context: LocalCliErrorContext): Error & LocalCliErrorContext {
  return Object.assign(new Error(message), context);
}

export type ExecuteLocalCliPromptInput = {
  images?: { mediaType: string; data: string }[];
  presetId: LocalCliPresetId;
  prompt: string;
  systemPrompt?: string;
  binaryPath?: string;
  commandOverride?: string;
  cwd?: string;
  extraArgs?: string;
  model?: string;
  permissionMode?: LocalCliPermissionMode;
  codexSandbox?: CodexSandbox;
  streamJson?: boolean;
  sessionId?: string | null;
  sessionTitle?: string;
  onProgress?: (snapshot: LocalCliProgressSnapshot) => void;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
};

export type LocalCliExecutionResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  command: string;
  args: string[];
  trace: ExecutionTraceItem[];
  sessionId: string | null;
};

const ansiEscapePattern =
  // eslint-disable-next-line no-control-regex
  /\u001B\[[0-?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.includes("\u001B") ? text.replace(ansiEscapePattern, "") : text;
}

const resolvedBinaryCache = new Map<string, string>();
const MAX_STREAM_RAW_FALLBACK_CHARS = 256 * 1024;
const MAX_SILENT_CPU_EXTENSIONS = 2;

function readProcessGroupCpuTicks(pgid: number): number | null {
  if (process.platform !== "linux" || !Number.isInteger(pgid) || pgid <= 0) {
    return null;
  }
  try {
    let total = 0;
    let found = false;
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      let statText: string;
      try {
        statText = readFileSync(`/proc/${entry}/stat`, "utf8");
      } catch {
        continue;
      }
      const closeParen = statText.lastIndexOf(")");
      if (closeParen < 0) continue;
      const fields = statText.slice(closeParen + 2).trim().split(/\s+/);
      // fields[0]=state (3), [1]=ppid (4), [2]=pgrp (5), [11]=utime (14), [12]=stime (15)
      if (Number(fields[2]) !== pgid) continue;
      const utime = Number(fields[11]);
      const stime = Number(fields[12]);
      if (Number.isFinite(utime) && Number.isFinite(stime)) {
        total += utime + stime;
        found = true;
      }
    }
    return found ? total : null;
  } catch {
    return null;
  }
}

function nvmBins(env: NodeJS.ProcessEnv, home: string) {
  const root = join(env.NVM_DIR || join(home, ".nvm"), "versions", "node");
  let versions: string[] = [];
  try {
    versions = readdirSync(root);
  } catch {
    // NVM is optional.
  }
  return nvmCliDirectories(root, versions, env.NVM_BIN);
}

export function cliEnvironment(command: string, env: NodeJS.ProcessEnv) {
  const bin = dirname(command);
  return /\/versions\/node\/v\d+\.\d+\.\d+\/bin$/.test(bin) || bin === env.NVM_BIN
    ? { ...env, PATH: [bin, env.PATH].filter(Boolean).join(delimiter) }
    : env;
}

export function resolveExecutablePath(
  binary: string,
  candidatePaths: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  aliases: string[] = [],
  fallbackDirs?: string[]
): string | null {
  if (!binary.trim()) {
    return null;
  }

  const home = env.HOME?.trim() || homedir();
  const cacheKey = fallbackDirs
    ? null
    : `${binary}\0${aliases.join(",")}\0${candidatePaths.join(",")}\0${home}\0${env.PATH ?? ""}\0${env.NVM_DIR ?? ""}\0${env.NVM_BIN ?? ""}`;
  if (cacheKey) {
    const cached = resolvedBinaryCache.get(cacheKey);
    if (cached) {
      try {
        accessSync(cached, constants.X_OK);
        if (statSync(cached).isFile()) return cached;
      } catch {
        resolvedBinaryCache.delete(cacheKey);
      }
    }
  }

  const effectiveFallbacks = fallbackDirs ?? nvmBins(env, home);
  const pathDirs = (env.PATH ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const candidates = [
    ...candidatePaths.map((candidate) => expandHome(candidate, home)),
    ...[...pathDirs, ...effectiveFallbacks].flatMap((dir) => [binary, ...aliases].map((name) => join(dir, name)))
  ];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) {
      continue;
    }

    seen.add(candidate);

    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isFile()) continue;
      if (cacheKey) {
        if (resolvedBinaryCache.size >= 64) resolvedBinaryCache.clear();
        resolvedBinaryCache.set(cacheKey, candidate);
      }
      return candidate;
    } catch {
      continue;
    }
  }

  return null;
}

type VersionResult = Pick<DetectedLocalCli, "version" | "versionIssue">;
type ScanOptions = { includeVersion?: boolean; presetId?: LocalCliPresetId; refresh?: boolean };
type VersionCacheEntry = {
  path: string;
  expires: number;
  result: Promise<VersionResult>;
  hasResolved: boolean;
  lastResult: VersionResult;
  refreshing?: Promise<VersionResult>;
};
type VersionCache = Map<string, VersionCacheEntry>;

const POSITIVE_VERSION_CACHE_TTL_MS = 10 * 60_000;
const TIMEOUT_VERSION_CACHE_TTL_MS = 30_000;

export function createLocalCliDetector(env = process.env) {
  const cache: VersionCache = new Map();
  return (options: ScanOptions = {}) => detectInstalledLocalClis({ ...options, env }, cache);
}

export async function detectInstalledLocalClis(
  options: ScanOptions & { env?: NodeJS.ProcessEnv } = {},
  cache?: VersionCache
): Promise<DetectedLocalCli[]> {
  const env = options.env ?? process.env;
  const includeVersion = options.includeVersion ?? true;
  const fallbackDirs = nvmBins(env, env.HOME?.trim() || homedir());

  return Promise.all(
    localCliPresets.filter(preset => !options.presetId || options.presetId === preset.id).map(async (preset) => {
      if (preset.id === "custom") {
        return {
          id: preset.id,
          name: preset.name,
          description: preset.description,
          binary: "",
          installed: true,
          resolvedPath: null,
          version: null,
          docsHint: preset.docsHint,
          supportsModelFlag: preset.supportsModelFlag,
          supportsAutoApprove: preset.supportsAutoApprove
        };
      }

      const resolvedPath = resolveExecutablePath(
        preset.binary,
        preset.candidatePaths,
        env,
        preset.aliases,
        fallbackDirs
      );
      let version: VersionResult = { version: null };
      if (!resolvedPath) cache?.delete(preset.id);
      if (resolvedPath && includeVersion && preset.versionArgs.length) {
        const triggerRefresh = (existing?: VersionCacheEntry) => {
          const promise = readBinaryVersion(resolvedPath, preset.versionArgs, env, preset.id === "pi" ? 5000 : 2000)
            .then((resolved) => {
              const current = cache?.get(preset.id);
              if (current && current.path === resolvedPath) {
                current.refreshing = undefined;
                if (resolved.versionIssue && resolved.versionIssue !== "timeout") {
                  cache?.delete(preset.id);
                } else {
                  current.hasResolved = true;
                  current.lastResult = resolved;
                  current.expires =
                    Date.now() + (resolved.versionIssue === "timeout" ? TIMEOUT_VERSION_CACHE_TTL_MS : POSITIVE_VERSION_CACHE_TTL_MS);
                }
              }
              return resolved;
            });
          const entry: VersionCacheEntry = existing && existing.path === resolvedPath
            ? existing
            : {
                path: resolvedPath,
                expires: Date.now() + POSITIVE_VERSION_CACHE_TTL_MS,
                result: promise,
                hasResolved: false,
                lastResult: { version: null }
              };
          entry.result = promise;
          entry.refreshing = promise;
          cache?.set(preset.id, entry);
          return entry;
        };

        const existing = cache?.get(preset.id);
        if (options.refresh || !existing || existing.path !== resolvedPath) {
          const entry = triggerRefresh();
          version = await entry.result;
        } else if (existing.expires <= Date.now()) {
          if (!existing.refreshing) {
            triggerRefresh(existing);
          }
          version = existing.hasResolved ? existing.lastResult : await existing.result;
        } else {
          version = existing.hasResolved ? existing.lastResult : await existing.result;
        }
      }

      return {
        id: preset.id,
        name: preset.name,
        description: preset.description,
        binary: preset.binary,
        installed: Boolean(resolvedPath),
        resolvedPath,
        ...version,
        docsHint: preset.docsHint,
        supportsModelFlag: preset.supportsModelFlag,
        supportsAutoApprove: preset.supportsAutoApprove
      };
    })
  );
}

export async function executeLocalCliPrompt(
  input: ExecuteLocalCliPromptInput
): Promise<LocalCliExecutionResult> {
  if (!input.images?.length || getLocalCliPreset(input.presetId)?.imageTransport === "content-blocks") {
    return runPrompt(input, []);
  }
  const dir = await mkdtemp(join(tmpdir(), "forge-images-"));
  try {
    const paths = [];
    for (const [index, image] of input.images.entries()) {
      const path = join(dir, index + "." + image.mediaType.split("/")[1]);
      await writeFile(path, image.data, { encoding: "base64", mode: 0o600 });
      paths.push(path);
    }
    return await runPrompt(input, paths);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function runPrompt(input: ExecuteLocalCliPromptInput, paths: string[]): Promise<LocalCliExecutionResult> {
  const env = input.env ?? process.env;
  const preset = getLocalCliPreset(input.presetId);

  if (!preset) {
    throw new Error(`Unknown Local CLI preset: ${input.presetId}`);
  }

  const resolvedBinaryPath =
    input.binaryPath?.trim() ||
    (preset.id === "custom"
      ? undefined
      : resolveExecutablePath(preset.binary, preset.candidatePaths, env, preset.aliases) ??
        undefined);

  const combinedPrompt = input.systemPrompt?.trim()
    ? `${input.systemPrompt.trim()}\n\n${input.prompt}`
    : input.prompt;

  const useStreamJson =
    Boolean(input.streamJson) &&
    Boolean(preset.streamProtocol);
  const effectiveSessionId =
    preset.supportsSessionResume && input.sessionId?.trim()
      ? input.sessionId.trim()
      : undefined;

  const invocation = buildLocalCliInvocation({
    imagePaths: paths,
    binaryPath: resolvedBinaryPath,
    commandOverride: input.commandOverride,
    cwd: input.cwd,
    extraArgs: input.extraArgs,
    model: input.model,
    permissionMode: input.permissionMode ?? "auto-approve",
    codexSandbox: input.codexSandbox,
    presetId: input.presetId,
    prompt: combinedPrompt,
    sessionId: effectiveSessionId,
    streamJson: useStreamJson
  });

  if (preset.imageTransport === "content-blocks" && input.images?.length) {
    invocation.args.push("--input-format", "stream-json");
    invocation.stdin = JSON.stringify({
      type: "user", message: { role: "user", content: [
        ...input.images.map(image => ({
          type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data }
        })),
        { type: "text", text: combinedPrompt }
      ] }
    }) + "\n";
  }

  let childEnv = cliEnvironment(invocation.command, env);
  if (preset.id === "dsh") {
    const patch = fileURLToPath(new URL("../../scripts/dsh/forge.yml", import.meta.url));
    invocation.args.splice(1, 0, "--patch", patch);
    const title = input.sessionTitle?.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 120);
    childEnv = { ...childEnv, FORGE_DSH_SESSION_TITLE: effectiveSessionId ? "" : "Forge · " + (title || "CLI") };
  }

  const startedAt = Date.now();
  const timeoutMs = input.timeoutMs ?? 600_000;
  const idleTimeoutMs = input.idleTimeoutMs ?? 0;
  const accumulator = createCliStreamAccumulator(input.presetId, useStreamJson);
  const managedWorktree = invocation.cwd && isManagedWorktreePath(invocation.cwd) ? invocation.cwd : null;
  if (managedWorktree) {
    await reclaimOrphanedWorktreeLock(managedWorktree).catch(() => undefined);
  }
  const useProcessGroup = process.platform !== "win32";

  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      ...(invocation.cwd ? { cwd: invocation.cwd } : {}),
      env: childEnv,
      detached: useProcessGroup,
      stdio: ["pipe", "pipe", "pipe"]
    });
    const stdoutChunks: string[] = [];
    let stdoutChars = 0;
    const stderrChunks: string[] = [];
    let settled = false;
    let timedOut: false | "duration" | "idle" = false;
    let aborted = false;
    let interruptedByShutdown = false;

    const sendSignal = (sig: NodeJS.Signals) => {
      if (useProcessGroup && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // Fall back to direct child kill if process group no longer exists.
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };

    const killChild = (reason?: "shutdown") => {
      if (reason === "shutdown") {
        interruptedByShutdown = true;
      }
      sendSignal("SIGTERM");
      const hardKillTimer = setTimeout(() => {
        sendSignal("SIGKILL");
      }, 3000);
      hardKillTimer.unref();
    };

    const registeredProcess: ActiveCliProcess | null = child.pid
      ? { pid: child.pid, kill: killChild }
      : null;
    if (registeredProcess) {
      activeLocalCliProcesses.add(registeredProcess);
      if (managedWorktree) {
        void acquireWorktreeLock(managedWorktree, child.pid!, {
          pgid: useProcessGroup ? child.pid : undefined,
          label: input.presetId
        });
      }
    }

    let lastCpuTicks =
      idleTimeoutMs > 0 && useProcessGroup && child.pid
        ? readProcessGroupCpuTicks(child.pid) ?? 0
        : null;
    let silentCpuExtensions = 0;

    const timeoutHandle =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = "duration";
            killChild();
          }, timeoutMs)
        : null;

    const idleHandle =
      idleTimeoutMs > 0
        ? setTimeout(() => {
            if (useProcessGroup && child.pid && silentCpuExtensions < MAX_SILENT_CPU_EXTENSIONS) {
              const currentTicks = readProcessGroupCpuTicks(child.pid);
              if (currentTicks !== null && lastCpuTicks !== null && currentTicks - lastCpuTicks >= 5) {
                lastCpuTicks = currentTicks;
                silentCpuExtensions += 1;
                idleHandle?.refresh();
                return;
              }
            }
            timedOut = "idle";
            killChild();
          }, idleTimeoutMs)
        : null;

    const onAbort = () => {
      aborted = true;
      killChild();
    };

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const cleanup = () => {
      if (registeredProcess) {
        activeLocalCliProcesses.delete(registeredProcess);
      }
      if (managedWorktree) {
        void releaseWorktreeLock(managedWorktree, child.pid);
      }
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      if (idleHandle) {
        clearTimeout(idleHandle);
      }
      if (input.signal) {
        input.signal.removeEventListener("abort", onAbort);
      }
    };

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (!useStreamJson || stdoutChars < MAX_STREAM_RAW_FALLBACK_CHARS) {
        stdoutChunks.push(chunk);
        stdoutChars += chunk.length;
      }
      const snapshot = accumulator.pushChunk(stripAnsi(chunk));
      const madeProgress = useStreamJson
        ? snapshot.outputChanged || snapshot.traceChanged
        : chunk.trim().length > 0;
      if (madeProgress) {
        silentCpuExtensions = 0;
        if (idleTimeoutMs > 0 && useProcessGroup && child.pid) {
          lastCpuTicks = readProcessGroupCpuTicks(child.pid) ?? lastCpuTicks;
        }
        idleHandle?.refresh();
      }
      if (input.onProgress && (snapshot.outputChanged || snapshot.traceChanged)) {
        input.onProgress({
          output: snapshot.output,
          sessionId: snapshot.sessionId,
          trace: snapshot.trace
        });
      }
    });
    child.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(
        new Error(
          `Failed to start Local CLI "${invocation.command}": ${error.message}`
        )
      );
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();

      const stderr = stripAnsi(stderrChunks.join("")).trim();
      const finalSnapshot = accumulator.flush();
      const dshStream = useStreamJson && preset.id === "dsh";
      const parsedStdout = useStreamJson ? finalSnapshot.output.trim() : "";
      const readRawStdout = () => stripAnsi(stdoutChunks.join("")).trim();
      const stdout = useStreamJson
        ? parsedStdout || (dshStream ? "" : readRawStdout())
        : readRawStdout();
      const durationMs = Date.now() - startedAt;
      const resolvedSessionId = finalSnapshot.sessionId ?? effectiveSessionId ?? null;
      const failureContext: LocalCliErrorContext = {
        stderr,
        stdout,
        trace: finalSnapshot.trace,
        sessionId: resolvedSessionId
      };

      if (aborted) {
        reject(createCliError("Local CLI execution was cancelled", failureContext));
        return;
      }

      if (interruptedByShutdown) {
        reject(
          createCliError("Server stopped during execution.", {
            ...failureContext,
            interruptedByShutdown: true
          })
        );
        return;
      }

      if (timedOut) {
        const message =
          timedOut === "idle"
            ? `Local CLI "${preset.name}" timed out after ${Math.round(idleTimeoutMs / 1000)}s without progress`
            : `Local CLI "${preset.name}" timed out after ${Math.round(timeoutMs / 1000)}s`;
        reject(
          createCliError(message, {
            ...failureContext,
            timeoutKind: timedOut
          })
        );
        return;
      }

      if (preset.id === "dsh" && code !== 0) {
        const missingSession = effectiveSessionId && !accumulator.dshStarted &&
          (/session.+not found|unknown session/i.test(stderr) ||
            stderr.includes(`session "${effectiveSessionId}" does not exist; omit --session-id`));
        const cause = stderr.match(/\b(?:MISSING_CREDENTIAL|EACCES|EPERM|ECONNRESET|EAI_AGAIN)\b/i)?.[0];
        reject(
          createCliError(
            missingSession ? "Session not found" : "dsh execution failed (exit " + code + "). " + (cause ?? ""),
            failureContext
          )
        );
        return;
      }
      if (dshStream && (!accumulator.dshFinished || !stdout)) {
        reject(createCliError("dsh did not return a final response.", failureContext));
        return;
      }
      if (useStreamJson && preset.id === "agy" && !accumulator.agySucceeded) {
        const missing = effectiveSessionId && accumulator.missingConversation === effectiveSessionId;
        reject(
          createCliError(
            missing ? "Conversation not found" : "Antigravity did not return a successful result.",
            failureContext
          )
        );
        return;
      }
      if ((code ?? 1) !== 0) {
        const detail = stderr || stdout || readRawStdout() || `exit code ${code ?? 1}`;
        reject(
          createCliError(
            `Local CLI "${preset.name}" failed (exit ${code ?? 1}): ${detail.slice(0, 800)}`,
            failureContext
          )
        );
        return;
      }

      resolve({
        args: invocation.args,
        command: invocation.command,
        durationMs,
        exitCode: code ?? 0,
        sessionId: resolvedSessionId,
        stderr,
        stdout,
        trace: finalSnapshot.trace
      });
    });

    child.stdin.on("error", error => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error);
    });
    if (invocation.stdin !== null) {
      child.stdin.end(invocation.stdin);
    } else {
      child.stdin.end();
    }
  });
}

async function readBinaryVersion(
  binaryPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<VersionResult> {
  return new Promise((resolve) => {
    const child = spawn(binaryPath, args, {
      env: cliEnvironment(binaryPath, env),
      stdio: ["ignore", "pipe", "ignore"]
    });
    const stdoutChunks: string[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ version: null, versionIssue: "timeout" });
      }
    }, timeoutMs);
    timer.unref();

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdoutChunks.push(chunk));

    child.on("error", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ version: null, versionIssue: "start" });
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          resolve({ version: null, versionIssue: "exit" });
          return;
        }
        const firstLine = stripAnsi(stdoutChunks.join(""))
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean);
        resolve(firstLine ? { version: firstLine.slice(0, 120) } : { version: null, versionIssue: "empty" });
      }
    });
  });
}

function expandHome(pathValue: string, home: string): string {
  if (pathValue.startsWith("~/")) {
    return join(home, pathValue.slice(2));
  }
  return pathValue;
}
