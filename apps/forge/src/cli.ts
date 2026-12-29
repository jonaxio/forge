#!/usr/bin/env node

import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveForgeSqlitePath } from "./config/sqlite-path.js";
import { detectInstalledLocalClis } from "./execution/local-cli-runner.js";
import {
  findListeningPortOccupants,
  isForgeServerProcess,
  type PortOccupant
} from "./server/port-guard.js";
import { resolveWebAssetsRoot } from "./server/web-assets.js";

const currentDirectory = dirname(fileURLToPath(import.meta.url));

export type ForgeCommandIo = {
  currentDirectory?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  findOccupants?: (port: number) => PortOccupant[];
  home?: string;
  killProcess?: (pid: number, signal: NodeJS.Signals | 0) => void;
  sleep?: (ms: number) => Promise<void>;
  spawnDaemon?: (options: {
    entryPath: string;
    env: NodeJS.ProcessEnv;
    logPath: string;
  }) => number | undefined;
  startForeground?: (env: NodeJS.ProcessEnv) => Promise<void>;
  stderr: (line: string) => void;
  stdout: (line: string) => void;
};

const defaultIo: ForgeCommandIo = {
  env: process.env,
  stderr: (line) => process.stderr.write(`${line}\n`),
  stdout: (line) => process.stdout.write(`${line}\n`)
};

const SUBCOMMANDS = new Set([
  "start",
  "stop",
  "status",
  "logs",
  "doctor",
  "help",
  "version"
]);

export async function runForgeCommand(
  argv: string[] = process.argv.slice(2),
  io: ForgeCommandIo = defaultIo
): Promise<number> {
  const env = io.env ?? process.env;
  const home = io.home ?? env.HOME?.trim() ?? homedir();
  const dir = io.currentDirectory ?? currentDirectory;

  try {
    if (argv[0] === "replay" || argv[0] === "pr-watch") {
      const { runDeliveryCommand } = await import("./integrations/delivery-command.js");
      return await runDeliveryCommand(argv[0], argv.slice(1), io);
    }
    if (argv[0] === "mcp") {
      const { runMcpSubcommand } = await import("./integrations/task-command.js");
      return await runMcpSubcommand(argv.slice(1), io, readPackageVersion(dir));
    }
    if (argv[0] === "run") {
      const { runTaskRunSubcommand } = await import("./integrations/task-command.js");
      return await runTaskRunSubcommand(argv.slice(1), io);
    }
    if (argv[0] === "task") {
      const { runTaskSubcommand } = await import("./integrations/task-command.js");
      return await runTaskSubcommand(argv.slice(1), io);
    }
    const parsed = parseArgs({
      allowPositionals: true,
      args: argv,
      options: {
        daemon: { short: "d", type: "boolean" },
        force: { short: "f", type: "boolean" },
        "force-port": { type: "boolean" },
        help: { short: "h", type: "boolean" },
        host: { short: "H", type: "string" },
        "kill-port": { type: "boolean" },
        lines: { short: "n", type: "string" },
        port: { short: "p", type: "string" },
        sqlite: { type: "string" },
        version: { short: "v", type: "boolean" }
      },
      strict: true
    });

    const firstPositional = parsed.positionals[0];
    if (parsed.values.version || firstPositional === "version") {
      io.stdout(`forge ${readPackageVersion(dir)}`);
      return 0;
    }

    if (parsed.values.help || firstPositional === "help") {
      printUsage(io);
      return 0;
    }

    const command = firstPositional ?? "start";
    if (!SUBCOMMANDS.has(command) || parsed.positionals.length > 1) {
      const unknown = parsed.positionals.length > 1 ? parsed.positionals.join(" ") : command;
      io.stderr(`Unknown command "${unknown}". Run forge --help for available commands.`);
      printUsage(io);
      return 1;
    }

    const port = parsePort(parsed.values.port ?? env.PORT ?? "8666");
    const host = (parsed.values.host ?? env.FORGE_HOST ?? "127.0.0.1").trim() || "127.0.0.1";
    const sqliteOverride = parsed.values.sqlite?.trim() || env.FORGE_SQLITE_PATH?.trim() || undefined;

    if (command === "doctor") {
      return await runDoctorCommand({ dir, env, home, io, sqliteOverride });
    }

    if (command === "status") {
      return await runStatusCommand({ home, host, io, port });
    }

    if (command === "stop") {
      return await runStopCommand({
        force: Boolean(parsed.values.force),
        home,
        host,
        io,
        port
      });
    }

    if (command === "logs") {
      const lineCount = parsePositiveInt(parsed.values.lines ?? "100", "--lines");
      return runLogsCommand({ home, io, lineCount, port });
    }

    const runtimeEnv: NodeJS.ProcessEnv = {
      ...env,
      FORGE_HOST: host,
      PORT: String(port),
      ...(sqliteOverride ? { FORGE_SQLITE_PATH: sqliteOverride } : {}),
      ...(parsed.values["kill-port"] || parsed.values["force-port"]
        ? { FORGE_AUTO_KILL_PORT: "1" }
        : {})
    };

    if (parsed.values.daemon) {
      return await runDaemonStart({ dir, env: runtimeEnv, home, host, io, port });
    }

    if (io.startForeground) {
      await io.startForeground(runtimeEnv);
      return 0;
    }

    Object.assign(process.env, {
      FORGE_HOST: runtimeEnv.FORGE_HOST,
      PORT: runtimeEnv.PORT
    });
    if (runtimeEnv.FORGE_SQLITE_PATH) {
      process.env.FORGE_SQLITE_PATH = runtimeEnv.FORGE_SQLITE_PATH;
    }
    if (runtimeEnv.FORGE_AUTO_KILL_PORT) {
      process.env.FORGE_AUTO_KILL_PORT = runtimeEnv.FORGE_AUTO_KILL_PORT;
    }

    await import("./index.js");
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function runDaemonStart({
  dir,
  env,
  home,
  host,
  io,
  port
}: {
  dir: string;
  env: NodeJS.ProcessEnv;
  home: string;
  host: string;
  io: ForgeCommandIo;
  port: number;
}): Promise<number> {
  const fetchImpl = io.fetchImpl ?? fetch;
  const sleep = io.sleep ?? ((ms: number) => delay(ms));
  const existingHealth = await probeHealth(fetchImpl, host, port);
  if (existingHealth) {
    io.stderr(
      `Forge (or another service) is already listening on ${formatDisplayUrl(host, port)}. Run "forge status --port ${port}" or "forge stop --port ${port}" first.`
    );
    return 1;
  }

  const logDir = join(home, ".forge", "logs", String(port));
  const runDir = join(home, ".forge", "run");
  mkdirSync(logDir, { mode: 0o700, recursive: true });
  mkdirSync(runDir, { mode: 0o700, recursive: true });

  const logPath = join(logDir, "server.log");
  const pidPath = pidFileFor(home, port);
  const entryPath = join(dir, "index.js");

  const pid = io.spawnDaemon
    ? io.spawnDaemon({ entryPath, env, logPath })
    : spawnDetachedProcess({ entryPath, env, logPath });

  if (pid) {
    writeFileSync(pidPath, `${pid}\n`, { mode: 0o600 });
  }

  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(250);
    if (await probeHealth(fetchImpl, host, port)) {
      io.stdout(
        `Forge started in background on ${formatDisplayUrl(host, port)}${pid ? ` (PID ${pid})` : ""}`
      );
      io.stdout(`Logs: ${logPath}`);
      return 0;
    }
  }

  io.stderr(
    `Timed out waiting for Forge on ${formatDisplayUrl(host, port)}. Check logs with "forge logs --port ${port}".`
  );
  return 1;
}

async function runStatusCommand({
  home,
  host,
  io,
  port
}: {
  home: string;
  host: string;
  io: ForgeCommandIo;
  port: number;
}): Promise<number> {
  const fetchImpl = io.fetchImpl ?? fetch;
  const findOccupants = io.findOccupants ?? findListeningPortOccupants;
  const healthy = await probeHealth(fetchImpl, host, port);
  const occupants = findOccupants(port);
  const recordedPid = readRecordedPid(home, port);
  const pid = occupants[0]?.pid ?? recordedPid;

  if (healthy) {
    io.stdout(
      `Forge is running on ${formatDisplayUrl(host, port)} (healthy${pid ? `, PID ${pid}` : ""})`
    );
    return 0;
  }

  if (occupants.length > 0) {
    io.stderr(
      `Port ${port} is occupied (PID ${occupants.map((item) => item.pid).join(", ")}), but Forge health check failed.`
    );
    return 1;
  }

  io.stdout(`Forge is not running on port ${port}.`);
  return 1;
}

async function runStopCommand({
  force,
  home,
  host,
  io,
  port
}: {
  force: boolean;
  home: string;
  host: string;
  io: ForgeCommandIo;
  port: number;
}): Promise<number> {
  const fetchImpl = io.fetchImpl ?? fetch;
  const findOccupants = io.findOccupants ?? findListeningPortOccupants;
  const killProcess = io.killProcess ?? ((pid, signal) => process.kill(pid, signal));
  const sleep = io.sleep ?? ((ms: number) => delay(ms));

  const occupants = findOccupants(port);
  if (occupants.length === 0) {
    rmSync(pidFileFor(home, port), { force: true });
    io.stdout(`Forge is not running on port ${port}.`);
    return 0;
  }

  if (
    occupants.some(({ args }) =>
      /(?:^|\s)--forge-(bootstrap|daemon)(?:\s|$)/.test(args)
    )
  ) {
    io.stderr(
      `Port ${port} is managed by launchd/systemd (--forge-daemon). Stop it with "./forge.sh stop" instead.`
    );
    return 1;
  }

  if (!occupants.every((occupant) => isForgeServerProcess(occupant))) {
    io.stderr(
      `Refusing to stop non-Forge process on port ${port}: ${occupants.map((item) => `PID ${item.pid} (${item.args})`).join(", ")}`
    );
    return 1;
  }

  if (!force) {
    const busyIssue = await checkInstanceBusy(fetchImpl, host, port);
    if (busyIssue) {
      io.stderr(`${busyIssue} Re-run with --force to stop anyway.`);
      return 1;
    }
  }

  for (const occupant of occupants) {
    try {
      killProcess(occupant.pid, "SIGTERM");
    } catch (error) {
      if (!isMissingProcess(error)) {
        throw error;
      }
    }
  }

  for (let attempt = 0; attempt < 25; attempt += 1) {
    await sleep(200);
    if (findOccupants(port).length === 0) {
      rmSync(pidFileFor(home, port), { force: true });
      io.stdout(`Stopped Forge on port ${port}.`);
      return 0;
    }
  }

  io.stderr(`Forge on port ${port} is still shutting down. Retry shortly.`);
  return 1;
}

function runLogsCommand({
  home,
  io,
  lineCount,
  port
}: {
  home: string;
  io: ForgeCommandIo;
  lineCount: number;
  port: number;
}): number {
  const logDir = join(home, ".forge", "logs", String(port));
  const candidates = [join(logDir, "server.log"), join(logDir, "events.jsonl")].filter(
    (file) => existsSync(file)
  );

  if (candidates.length === 0) {
    io.stdout(`No logs found for port ${port} under ${logDir}.`);
    return 0;
  }

  for (const file of candidates) {
    const content = readFileSync(file, "utf8").trimEnd();
    const lines = content ? content.split(/\r?\n/).slice(-lineCount) : [];
    io.stdout(`==> ${file} <==`);
    for (const line of lines) {
      io.stdout(line);
    }
  }

  return 0;
}

async function runDoctorCommand({
  dir,
  env,
  home,
  io,
  sqliteOverride
}: {
  dir: string;
  env: NodeJS.ProcessEnv;
  home: string;
  io: ForgeCommandIo;
  sqliteOverride?: string;
}): Promise<number> {
  const nodeMajor = Number(process.versions.node.split(".")[0] ?? "0");
  const sqlitePath = resolveForgeSqlitePath({
    configuredPath: sqliteOverride,
    currentDirectory: dir,
    home
  });
  const webAssetsRoot = resolveWebAssetsRoot({
    configuredRoot: env.FORGE_WEB_ASSETS_ROOT,
    currentDirectory: dir
  });
  const clis = (await detectInstalledLocalClis({ env, includeVersion: false })).filter(
    (cli) => cli.id !== "custom"
  );

  io.stdout(`forge doctor (${readPackageVersion(dir)})`);
  io.stdout(
    `node\t${process.version}\t${nodeMajor >= 22 ? "ok" : "requires >=22.0.0"}`
  );
  io.stdout(`sqlite\t${sqlitePath}`);
  io.stdout(
    `web\t${webAssetsRoot ? `ok (${webAssetsRoot})` : "missing (build @forge/forge first)"}`
  );

  for (const cli of clis) {
    io.stdout(
      `agent:${cli.id}\t${cli.installed ? "installed" : "missing"}\t${cli.resolvedPath ?? "-"}`
    );
  }

  return nodeMajor >= 22 && Boolean(webAssetsRoot) ? 0 : 1;
}

function spawnDetachedProcess({
  entryPath,
  env,
  logPath
}: {
  entryPath: string;
  env: NodeJS.ProcessEnv;
  logPath: string;
}): number | undefined {
  const fd = openSync(logPath, "a", 0o600);
  try {
    const child = spawn(process.execPath, [entryPath], {
      detached: true,
      env: {
        ...env,
        FORGE_PORT_CONFLICT: "fail"
      },
      stdio: ["ignore", fd, fd]
    });
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
}

async function probeHealth(
  fetchImpl: typeof fetch,
  host: string,
  port: number
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${formatProbeBaseUrl(host, port)}/api/health`, {
      headers: { connection: "close" },
      redirect: "error",
      signal: AbortSignal.timeout(1500)
    });
    if (!response.ok) {
      return false;
    }
    const body = (await response.json()) as { ok?: unknown; service?: unknown };
    return body.service === "forge" && body.ok === true;
  } catch {
    return false;
  }
}

async function checkInstanceBusy(
  fetchImpl: typeof fetch,
  host: string,
  port: number
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${formatProbeBaseUrl(host, port)}/api/instance`, {
      headers: { connection: "close" },
      redirect: "error",
      signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as { busy?: unknown; port?: unknown };
    if (data.busy === true) {
      return `Forge on port ${port} has active running Tasks or Workflow Runs.`;
    }
    return null;
  } catch {
    return null;
  }
}

function formatProbeBaseUrl(host: string, port: number): string {
  const probeHost =
    host === "0.0.0.0"
      ? "127.0.0.1"
      : host === "::"
        ? "[::1]"
        : host.includes(":") && !host.startsWith("[")
          ? `[${host}]`
          : host;
  return `http://${probeHost}:${port}`;
}

function formatDisplayUrl(host: string, port: number): string {
  const displayHost =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${displayHost}:${port}`;
}

function pidFileFor(home: string, port: number): string {
  return join(home, ".forge", "run", `forge-${port}.pid`);
}

function readRecordedPid(home: string, port: number): number | undefined {
  const path = pidFileFor(home, port);
  if (!existsSync(path)) {
    return undefined;
  }
  const parsed = Number(readFileSync(path, "utf8").trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function readPackageVersion(dir: string): string {
  for (const candidate of [
    resolve(dir, "../package.json"),
    resolve(dir, "../../package.json")
  ]) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(candidate, "utf8")) as {
        version?: unknown;
      };
      if (typeof pkg.version === "string" && pkg.version.trim()) {
        return pkg.version.trim();
      }
    } catch {
      continue;
    }
  }
  return "0.1.0";
}

function parsePort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${raw}". Expected an integer between 1 and 65535.`);
  }
  return port;
}

function parsePositiveInt(raw: string, flagName: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a positive integer.`);
  }
  return value;
}

function isMissingProcess(error: unknown): boolean {
  return (
    Boolean(error) &&
    typeof error === "object" &&
    "code" in (error as Record<string, unknown>) &&
    (error as { code?: unknown }).code === "ESRCH"
  );
}

function printUsage(io: Pick<ForgeCommandIo, "stdout">) {
  io.stdout("Usage:");
  io.stdout("  forge [start] [--port <port>] [--host <host>] [--sqlite <path>] [--daemon] [--kill-port]");
  io.stdout("  forge status [--port <port>]");
  io.stdout("  forge stop [--port <port>] [--force]");
  io.stdout("  forge logs [--port <port>] [--lines <count>]");
  io.stdout("  forge doctor [--sqlite <path>]");
  io.stdout('  forge run "<goal>" [--project <name>] [--mode smart|sequential|parallel|development] [--agents codex,agy] [--wait]');
  io.stdout("  forge task <status|diff|followup|cancel> <taskId> [--json]");
  io.stdout("  forge mcp [--url <url>]");
  io.stdout("  forge replay <config.json>");
  io.stdout("  forge pr-watch <config.json> [--publish <reviewed-commit>]");
  io.stdout("  forge --version");
  io.stdout("  forge --help");
}

function isDirectRun() {
  if (!process.argv[1]) {
    return false;
  }

  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(modulePath);
  } catch {
    return process.argv[1] === modulePath;
  }
}

if (isDirectRun()) {
  runForgeCommand().then((exitCode) => {
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  });
}
