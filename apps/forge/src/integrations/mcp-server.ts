import { taskCollaborationModes } from "@forge/db";
import { createInterface } from "node:readline";
import { z } from "zod";
import { getErrorMessage } from "../shared/errors.js";
import type { ForgeApiClient } from "./forge-client.js";

const MCP_PROTOCOL_VERSION = "2024-11-05";

const jsonRpcRequestSchema = z.object({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.unknown().optional()
});

type JsonRpcResponse = {
  error?: { code: number; message: string };
  id: string | number | null;
  jsonrpc: "2.0";
  result?: unknown;
};

type McpToolSpec = {
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
};

export const FORGE_MCP_TOOLS: readonly McpToolSpec[] = [
  {
    name: "forge_list_projects",
    description: "List Forge Projects and their bound repository workspace paths.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "forge_list_agents",
    description:
      "List configured Forge coding agents (Codex CLI, Antigravity CLI/agy, Claude Code, Model APIs), read-only support, and live CLI quotas.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "forge_plan_parallel_scopes",
    description:
      "Preview non-overlapping repository path partitions before starting a parallel multi-agent development task.",
    inputSchema: {
      type: "object",
      required: ["goal", "agents"],
      properties: {
        goal: { type: "string", description: "Goal to partition across agents." },
        agents: {
          type: "array",
          items: { type: "string" },
          minItems: 2,
          maxItems: 8,
          description: "Agent presets or configured model names/IDs (e.g. ['codex', 'agy'])."
        },
        project: { type: "string", description: "Optional Forge Project name, shortId, or id." },
        cwd: { type: "string", description: "Optional working directory used to match a Forge Project." }
      },
      additionalProperties: false
    }
  },
  {
    name: "forge_delegate_task",
    description:
      "Delegate a task to Forge for single-agent or multi-agent collaboration (smart, sequential, parallel, development). Runs in an isolated Git worktree by default and never auto-merges into the main working tree; review and accept results via Forge Web or inspect diffs with forge_task_diff.",
    inputSchema: {
      type: "object",
      required: ["goal"],
      properties: {
        goal: { type: "string", description: "Clear task instructions and acceptance criteria." },
        title: { type: "string", description: "Optional concise title for the task." },
        project: { type: "string", description: "Optional Forge Project name, shortId, or id." },
        cwd: { type: "string", description: "Optional working directory used to match a Forge Project." },
        mode: {
          type: "string",
          enum: [...taskCollaborationModes],
          description:
            "Collaboration mode: single, smart, sequential (handoff), parallel (independent proposals), or development (isolated parallel worktrees with auto-scoped paths)."
        },
        agents: {
          type: "array",
          items: { type: "string" },
          description: "Agents to collaborate (preset IDs like 'codex', 'agy', 'claude', or configured model names/IDs)."
        },
        strategy: {
          type: "string",
          enum: ["quick", "plan", "loop", "pair", "analysis"],
          description: "Optional execution strategy."
        },
        isolated: {
          type: "boolean",
          description: "Whether to run in an isolated Git worktree (defaults to true for writable tasks)."
        },
        verifyCommands: {
          type: "array",
          items: { type: "string" },
          description: "Optional verification commands run after execution."
        },
        wait: {
          type: "boolean",
          description: "If true, wait until execution reaches a terminal or review state before returning."
        },
        timeoutSeconds: {
          type: "number",
          description: "Maximum seconds to wait when wait=true (default 600)."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "forge_task_status",
    description:
      "Check status, resolved collaborator scopes/roles, node outputs, verification results, and review URL of a Forge Task.",
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string", description: "Forge Task ID (e.g. tsk_...)." }
      },
      additionalProperties: false
    }
  },
  {
    name: "forge_task_diff",
    description:
      "Retrieve the isolated Git worktree diff and latest deliverable output of a Forge Task for review.",
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string", description: "Forge Task ID." }
      },
      additionalProperties: false
    }
  },
  {
    name: "forge_task_followup",
    description: "Send follow-up instructions or review feedback to an existing Forge Task.",
    inputSchema: {
      type: "object",
      required: ["taskId", "feedback"],
      properties: {
        taskId: { type: "string", description: "Forge Task ID." },
        feedback: { type: "string", description: "Follow-up instruction or feedback." },
        wait: { type: "boolean", description: "If true, wait until the follow-up run completes." },
        timeoutSeconds: { type: "number", description: "Maximum seconds to wait when wait=true." }
      },
      additionalProperties: false
    }
  },
  {
    name: "forge_task_cancel",
    description: "Cancel a currently running Forge Task.",
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string", description: "Forge Task ID." }
      },
      additionalProperties: false
    }
  }
];

const planScopesArgsSchema = z.object({
  agents: z.array(z.string().trim().min(1)).min(2).max(8),
  cwd: z.string().trim().optional(),
  goal: z.string().trim().min(1),
  project: z.string().trim().optional()
});

const delegateTaskArgsSchema = z.object({
  agents: z.array(z.string().trim().min(1)).max(8).optional(),
  cwd: z.string().trim().optional(),
  goal: z.string().trim().min(1),
  isolated: z.boolean().optional(),
  mode: z.enum(taskCollaborationModes).optional(),
  project: z.string().trim().optional(),
  strategy: z.enum(["quick", "plan", "loop", "pair", "analysis"]).optional(),
  timeoutSeconds: z.number().positive().max(7200).optional(),
  title: z.string().trim().optional(),
  verifyCommands: z.array(z.string().trim().min(1)).optional(),
  wait: z.boolean().optional()
});

const taskIdArgsSchema = z.object({
  taskId: z.string().trim().min(1)
});

const followupArgsSchema = z.object({
  feedback: z.string().trim().min(1),
  taskId: z.string().trim().min(1),
  timeoutSeconds: z.number().positive().max(7200).optional(),
  wait: z.boolean().optional()
});

const toolCallParamsSchema = z.object({
  arguments: z.record(z.string(), z.unknown()).optional().default({}),
  name: z.string().min(1)
});

export function createForgeMcpHandler(
  client: ForgeApiClient,
  options: { defaultCwd?: string; version?: string } = {}
) {
  const version = options.version ?? "0.1.0";
  const defaultCwd = options.defaultCwd ?? process.cwd();

  async function callTool(name: string, rawArgs: Record<string, unknown>) {
    switch (name) {
      case "forge_list_projects": {
        const projects = await client.listProjects();
        return projects.map((project) => ({
          defaultExecutorType: project.defaultExecutorType,
          defaultLocalCliPreset: project.defaultLocalCliPreset ?? null,
          id: project.id,
          name: project.name,
          shortId: project.shortId,
          workspacePath: project.workspacePath ?? null
        }));
      }

      case "forge_list_agents": {
        const { agents, installedClis, quotas } = await client.listAgents({ includeQuotas: true });
        return {
          agents,
          installedClis: installedClis.map((cli) => ({
            id: cli.id,
            name: cli.name,
            version: cli.version
          })),
          quotas
        };
      }

      case "forge_plan_parallel_scopes": {
        const args = planScopesArgsSchema.parse(rawArgs);
        return client.planScopes({
          agents: args.agents,
          cwd: args.cwd ?? defaultCwd,
          goal: args.goal,
          project: args.project
        });
      }

      case "forge_delegate_task": {
        const args = delegateTaskArgsSchema.parse(rawArgs);
        return client.delegateTask({
          agents: args.agents,
          cwd: args.cwd ?? defaultCwd,
          goal: args.goal,
          isolated: args.isolated,
          mode: args.mode,
          project: args.project,
          strategy: args.strategy,
          timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
          title: args.title,
          verifyCommands: args.verifyCommands,
          wait: args.wait
        });
      }

      case "forge_task_status": {
        const args = taskIdArgsSchema.parse(rawArgs);
        return client.getTaskStatus(args.taskId);
      }

      case "forge_task_diff": {
        const args = taskIdArgsSchema.parse(rawArgs);
        return client.getTaskDiff(args.taskId);
      }

      case "forge_task_followup": {
        const args = followupArgsSchema.parse(rawArgs);
        return client.followupTask(args.taskId, args.feedback, {
          timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
          wait: args.wait
        });
      }

      case "forge_task_cancel": {
        const args = taskIdArgsSchema.parse(rawArgs);
        return client.cancelTask(args.taskId);
      }

      default:
        throw new Error(`Unknown MCP tool "${name}".`);
    }
  }

  return async function handleMessage(raw: unknown): Promise<JsonRpcResponse | null> {
    const parsed = jsonRpcRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        error: { code: -32600, message: "Invalid JSON-RPC request" },
        id: null,
        jsonrpc: "2.0"
      };
    }

    const { id, method, params } = parsed.data;
    const isNotification = id === undefined;

    try {
      if (method === "notifications/initialized" || method === "notifications/cancelled") {
        return null;
      }
      if (method === "initialize") {
        const clientVersion =
          params && typeof params === "object" && "protocolVersion" in params && typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : MCP_PROTOCOL_VERSION;
        return {
          id: id ?? null,
          jsonrpc: "2.0",
          result: {
            capabilities: { tools: {} },
            protocolVersion: clientVersion || MCP_PROTOCOL_VERSION,
            serverInfo: { name: "forge", version }
          }
        };
      }
      if (method === "ping") {
        return { id: id ?? null, jsonrpc: "2.0", result: {} };
      }
      if (method === "tools/list") {
        return {
          id: id ?? null,
          jsonrpc: "2.0",
          result: { tools: FORGE_MCP_TOOLS }
        };
      }
      if (method === "tools/call") {
        const call = toolCallParamsSchema.parse(params);
        try {
          const result = await callTool(call.name, call.arguments);
          return {
            id: id ?? null,
            jsonrpc: "2.0",
            result: {
              content: [{ text: JSON.stringify(result, null, 2), type: "text" }]
            }
          };
        } catch (toolError) {
          return {
            id: id ?? null,
            jsonrpc: "2.0",
            result: {
              content: [{ text: getErrorMessage(toolError), type: "text" }],
              isError: true
            }
          };
        }
      }

      if (isNotification) return null;
      return {
        error: { code: -32601, message: `Method not found: ${method}` },
        id: id ?? null,
        jsonrpc: "2.0"
      };
    } catch (error) {
      if (isNotification) return null;
      return {
        error: { code: -32602, message: getErrorMessage(error) },
        id: id ?? null,
        jsonrpc: "2.0"
      };
    }
  };
}

export async function runForgeMcpServer(options: {
  client: ForgeApiClient;
  defaultCwd?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  version?: string;
}): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const handle = createForgeMcpHandler(options.client, {
    defaultCwd: options.defaultCwd,
    version: options.version
  });

  const reader = createInterface({ crlfDelay: Infinity, input });
  let chain = Promise.resolve();

  reader.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let message: unknown;
      try {
        message = JSON.parse(trimmed);
      } catch {
        const err: JsonRpcResponse = {
          error: { code: -32700, message: "Parse error" },
          id: null,
          jsonrpc: "2.0"
        };
        output.write(`${JSON.stringify(err)}\n`);
        return;
      }
      const response = await handle(message);
      if (response) {
        output.write(`${JSON.stringify(response)}\n`);
      }
    });
  });

  await new Promise<void>((resolve) => {
    reader.on("close", () => resolve());
  });
  await chain;
  return 0;
}
