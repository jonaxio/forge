import { taskCollaborationModes, type TaskCollaborationMode, type TaskStrategy } from "@forge/db";
import { parseArgs } from "node:util";
import type { ForgeCommandIo } from "../cli.js";
import { createForgeApiClient, resolveForgeBaseUrl } from "./forge-client.js";
import { runForgeMcpServer } from "./mcp-server.js";

const VALID_STRATEGIES = new Set<TaskStrategy>(["quick", "plan", "loop", "pair", "analysis"]);
const VALID_MODES = new Set<TaskCollaborationMode>(taskCollaborationModes);

function parseAgentsFlag(raw: string[] | undefined): string[] | undefined {
  if (!raw?.length) return undefined;
  const items = raw
    .flatMap((entry) => entry.split(","))
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

function makeClient(
  values: { host?: string; port?: string; url?: string },
  io: ForgeCommandIo
) {
  const env = io.env ?? process.env;
  const baseUrl = resolveForgeBaseUrl(
    { baseUrl: values.url, host: values.host, port: values.port },
    env
  );
  return createForgeApiClient({
    baseUrl,
    env,
    fetchImpl: io.fetchImpl,
    home: io.home,
    sleep: io.sleep
  });
}

export async function runMcpSubcommand(
  argv: string[],
  io: ForgeCommandIo,
  version: string
): Promise<number> {
  const parsed = parseArgs({
    allowPositionals: true,
    args: argv,
    options: {
      help: { short: "h", type: "boolean" },
      host: { short: "H", type: "string" },
      port: { short: "p", type: "string" },
      url: { type: "string" }
    },
    strict: true
  });

  if (parsed.values.help) {
    io.stdout("Usage: forge mcp [--url <url>] [--host <host>] [--port <port>]");
    io.stdout("Starts the Forge stdio MCP server for Codex, Antigravity (agy), Claude Code, and other MCP hosts.");
    return 0;
  }

  const client = makeClient(parsed.values, io);
  return runForgeMcpServer({ client, version });
}

export async function runTaskRunSubcommand(
  argv: string[],
  io: ForgeCommandIo
): Promise<number> {
  const parsed = parseArgs({
    allowPositionals: true,
    args: argv,
    options: {
      agents: { short: "a", multiple: true, type: "string" },
      help: { short: "h", type: "boolean" },
      host: { short: "H", type: "string" },
      isolated: { type: "boolean" },
      json: { type: "boolean" },
      mode: { short: "m", type: "string" },
      "no-isolated": { type: "boolean" },
      port: { short: "p", type: "string" },
      project: { short: "P", type: "string" },
      strategy: { short: "s", type: "string" },
      timeout: { type: "string" },
      title: { short: "t", type: "string" },
      url: { type: "string" },
      verify: { multiple: true, type: "string" },
      wait: { short: "w", type: "boolean" }
    },
    strict: true
  });

  if (parsed.values.help) {
    io.stdout('Usage: forge run "<goal>" [options]');
    io.stdout("Options:");
    io.stdout("  -P, --project <name|id>        Forge Project (inferred from cwd if omitted)");
    io.stdout("  -m, --mode <mode>              single | smart | sequential | parallel | development");
    io.stdout("  -a, --agents <a,b>             Comma-separated agent presets or configured model names (e.g. codex,agy)");
    io.stdout("  -s, --strategy <strategy>      quick | plan | loop | pair | analysis");
    io.stdout("  -t, --title <title>            Optional task title");
    io.stdout("      --isolated / --no-isolated Run in isolated Git worktree (default: true for writable tasks)");
    io.stdout("      --verify <cmd>             Verification command (repeatable)");
    io.stdout("  -w, --wait                     Wait for execution to finish");
    io.stdout("      --timeout <seconds>        Wait timeout in seconds (default: 600)");
    io.stdout("      --json                     Output JSON");
    io.stdout("      --url <url>                Forge server URL (default: http://127.0.0.1:8666)");
    return 0;
  }

  const goal = parsed.positionals.join(" ").trim();
  if (!goal) {
    io.stderr('Missing task goal. Example: forge run "Add metrics endpoint" --agents codex,agy --mode development');
    return 1;
  }

  const mode = parsed.values.mode?.trim() as TaskCollaborationMode | undefined;
  if (mode && !VALID_MODES.has(mode)) {
    io.stderr(`Invalid --mode "${mode}". Expected one of: ${[...VALID_MODES].join(", ")}`);
    return 1;
  }

  const strategy = parsed.values.strategy?.trim() as TaskStrategy | undefined;
  if (strategy && !VALID_STRATEGIES.has(strategy)) {
    io.stderr(`Invalid --strategy "${strategy}". Expected one of: ${[...VALID_STRATEGIES].join(", ")}`);
    return 1;
  }

  let timeoutMs: number | undefined;
  if (parsed.values.timeout) {
    const seconds = Number(parsed.values.timeout);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      io.stderr(`Invalid --timeout "${parsed.values.timeout}". Expected positive seconds.`);
      return 1;
    }
    timeoutMs = seconds * 1000;
  }

  const isolated =
    parsed.values["no-isolated"] ? false : parsed.values.isolated ? true : undefined;

  const client = makeClient(parsed.values, io);
  const result = await client.delegateTask({
    agents: parseAgentsFlag(parsed.values.agents),
    cwd: process.cwd(),
    goal,
    isolated,
    mode,
    project: parsed.values.project,
    strategy,
    timeoutMs,
    title: parsed.values.title,
    verifyCommands: parsed.values.verify,
    wait: Boolean(parsed.values.wait)
  });

  if (parsed.values.json) {
    io.stdout(JSON.stringify(result, null, 2));
    return 0;
  }

  io.stdout(`Task ${result.id} (${result.status})`);
  if (result.collaborators?.length) {
    const team = result.collaborators
      .map((member) =>
        member.scope?.length ? `${member.label} [${member.scope.join(", ")}]` : member.label
      )
      .join(" + ");
    io.stdout(`Team: ${team}`);
  }
  io.stdout(`Review: ${result.reviewUrl}`);
  return 0;
}

export async function runTaskSubcommand(
  argv: string[],
  io: ForgeCommandIo
): Promise<number> {
  const parsed = parseArgs({
    allowPositionals: true,
    args: argv,
    options: {
      help: { short: "h", type: "boolean" },
      host: { short: "H", type: "string" },
      json: { type: "boolean" },
      port: { short: "p", type: "string" },
      timeout: { type: "string" },
      url: { type: "string" },
      wait: { short: "w", type: "boolean" }
    },
    strict: true
  });

  const action = parsed.positionals[0];
  const taskId = parsed.positionals[1];
  if (parsed.values.help || !action || action === "help") {
    io.stdout("Usage:");
    io.stdout("  forge task status <taskId> [--json] [--url <url>]");
    io.stdout("  forge task diff <taskId> [--json] [--url <url>]");
    io.stdout('  forge task followup <taskId> "<feedback>" [--wait] [--json] [--url <url>]');
    io.stdout("  forge task cancel <taskId> [--json] [--url <url>]");
    return 0;
  }

  if (!taskId) {
    io.stderr(`Missing <taskId> for "forge task ${action}".`);
    return 1;
  }

  const client = makeClient(parsed.values, io);
  const asJson = Boolean(parsed.values.json);

  if (action === "status") {
    const summary = await client.getTaskStatus(taskId);
    if (asJson) {
      io.stdout(JSON.stringify(summary, null, 2));
      return 0;
    }
    io.stdout(`Task ${summary.id}: ${summary.status} (${summary.title})`);
    if (summary.latestRun) {
      for (const node of summary.latestRun.nodes) {
        io.stdout(
          `  - ${node.nodeId}: ${node.status}${node.errorMessage ? ` (${node.errorMessage})` : ""}`
        );
      }
    }
    io.stdout(`Review: ${summary.reviewUrl}`);
    return 0;
  }

  if (action === "diff") {
    const diff = await client.getTaskDiff(taskId);
    if (asJson) {
      io.stdout(JSON.stringify(diff, null, 2));
      return 0;
    }
    if (diff.summary) io.stdout(diff.summary);
    if (diff.diff) io.stdout(diff.diff);
    else if (diff.latestOutput) io.stdout(diff.latestOutput);
    return 0;
  }

  if (action === "followup") {
    const feedback = parsed.positionals.slice(2).join(" ").trim();
    if (!feedback) {
      io.stderr('Missing feedback message. Example: forge task followup <taskId> "Fix edge case"');
      return 1;
    }
    const timeoutMs = parsed.values.timeout ? Number(parsed.values.timeout) * 1000 : undefined;
    const result = await client.followupTask(taskId, feedback, {
      timeoutMs: timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : undefined,
      wait: Boolean(parsed.values.wait)
    });
    if (asJson) {
      io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    io.stdout(`Task ${taskId}: ${result.status}`);
    return 0;
  }

  if (action === "cancel") {
    const result = await client.cancelTask(taskId);
    if (asJson) {
      io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    io.stdout(`Cancelled task ${result.taskId} (${result.status})`);
    return 0;
  }

  io.stderr(`Unknown task subcommand "${action}". Run "forge task --help".`);
  return 1;
}
