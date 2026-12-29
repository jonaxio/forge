import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../src/app.js";
import { createForgeApiClient } from "../../../src/integrations/forge-client.js";
import { createForgeMcpHandler, FORGE_MCP_TOOLS, runForgeMcpServer } from "../../../src/integrations/mcp-server.js";

function initRepo() {
  const dir = mkdtempSync(join(tmpdir(), "forge-mcp-repo-"));
  mkdirSync(join(dir, "api"), { recursive: true });
  mkdirSync(join(dir, "ui"), { recursive: true });
  writeFileSync(join(dir, "api", "index.ts"), "export const v = 1;\n");
  writeFileSync(join(dir, "ui", "view.ts"), "export const label = 'a';\n");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@forge.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Forge Test"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
  return dir;
}

function createAppFetch(app: ReturnType<typeof createApp>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    return app.request(`${url.pathname}${url.search}`, init);
  }) as typeof fetch;
}

describe("Forge MCP server", () => {
  it("never exposes an auto-apply tool that bypasses human acceptance", () => {
    const names = FORGE_MCP_TOOLS.map((tool) => tool.name);
    expect(names).toContain("forge_delegate_task");
    expect(names).toContain("forge_plan_parallel_scopes");
    expect(names).toContain("forge_task_diff");
    expect(names.some((name) => /apply|merge|accept/i.test(name))).toBe(false);
  });

  it("handles initialize, tools/list, and end-to-end parallel delegation + diff over MCP", async () => {
    const repoDir = initRepo();
    const token = "a".repeat(32);
    const app = createApp({
      apiToken: token,
      localCliDetector: async () => [],
      localCliQuotaReader: async () => ({}),
      requireApiToken: true,
      scopePlanner: vi.fn().mockResolvedValue({
        parallelizable: true,
        reason: "API and UI directories are independent",
        assignments: [
          { memberIndex: 0, scope: ["api"], subtask: "Update api/index.ts" },
          { memberIndex: 1, scope: ["ui"], subtask: "Update ui/view.ts" }
        ]
      }),
      taskWorkflowNodeExecutor: async ({ node, workspacePath }) => {
        if (node.id === "worker-1" && workspacePath) {
          writeFileSync(join(workspacePath, "api", "index.ts"), "export const v = 2;\n");
          return { output: "Updated API" };
        }
        if (node.id === "worker-2" && workspacePath) {
          writeFileSync(join(workspacePath, "ui", "view.ts"), "export const label = 'b';\n");
          return { output: "Updated UI" };
        }
        return { output: "Done" };
      },
      verifyCommandRunner: async ({ commands }) =>
        commands.map((command) => ({ command, durationMs: 1, exitCode: 0, passed: true, stdout: "ok", stderr: "" }))
    });

    try {
      const createProjectRes = await app.request("/api/projects", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          name: "TEST-mcp-project",
          workspacePath: repoDir
        })
      });
      expect(createProjectRes.status).toBe(201);

      const client = createForgeApiClient({
        baseUrl: "http://127.0.0.1:8666",
        fetchImpl: createAppFetch(app),
        sleep: async () => new Promise((resolve) => setTimeout(resolve, 25)),
        token
      });
      const handle = createForgeMcpHandler(client, { defaultCwd: repoDir, version: "1.2.3" });

      const initRes = await handle({
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: { protocolVersion: "2025-03-26" }
      });
      expect(initRes?.result).toEqual({
        capabilities: { tools: {} },
        protocolVersion: "2025-03-26",
        serverInfo: { name: "forge", version: "1.2.3" }
      });

      expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();

      const listRes = await handle({ id: 2, jsonrpc: "2.0", method: "tools/list" });
      expect((listRes?.result as { tools: unknown[] }).tools.length).toBe(FORGE_MCP_TOOLS.length);

      const projectsRes = await handle({
        id: 3,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "forge_list_projects", arguments: {} }
      });
      const projects = JSON.parse(
        ((projectsRes?.result as { content: Array<{ text: string }> }).content[0]!.text)
      ) as Array<{ name: string }>;
      expect(projects.map((p) => p.name)).toContain("TEST-mcp-project");

      const planRes = await handle({
        id: 4,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: "forge_plan_parallel_scopes",
          arguments: {
            agents: ["codex", "agy"],
            goal: "Update API and UI together"
          }
        }
      });
      const plan = JSON.parse(
        (planRes?.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as { parallelizable: boolean; assignments: Array<{ scope: string[] }> };
      expect(plan.parallelizable).toBe(true);
      expect(plan.assignments.map((a) => a.scope)).toEqual([["api"], ["ui"]]);

      const delegateRes = await handle({
        id: 5,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: "forge_delegate_task",
          arguments: {
            agents: ["codex", "agy"],
            goal: "Update API and UI together",
            mode: "development",
            verifyCommands: ["echo ok"],
            wait: true
          }
        }
      });
      const delegated = JSON.parse(
        (delegateRes?.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as { id: string; status: string; reviewUrl: string };
      expect(delegated.status).toBe("pending_acceptance");
      expect(delegated.reviewUrl).toContain(delegated.id);

      const diffRes = await handle({
        id: 6,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: "forge_task_diff",
          arguments: { taskId: delegated.id }
        }
      });
      const diffPayload = JSON.parse(
        (diffRes?.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as { diff: string; isolated: boolean };
      expect(diffPayload.isolated).toBe(true);
      expect(diffPayload.diff).toContain("export const v = 2;");
      expect(diffPayload.diff).toContain("export const label = 'b';");
    } finally {
      await app.close?.();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("streams newline-delimited JSON-RPC over stdio in runForgeMcpServer", async () => {
    const app = createApp();
    const client = createForgeApiClient({
      baseUrl: "http://127.0.0.1:8666",
      fetchImpl: createAppFetch(app),
      token: null
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on("data", (chunk) => chunks.push(chunk.toString("utf8")));

    const serverPromise = runForgeMcpServer({ client, input, output, version: "0.9.0" });
    input.write(`${JSON.stringify({ id: 1, jsonrpc: "2.0", method: "ping" })}\n`);
    input.write("not-json\n");
    input.end();

    const code = await serverPromise;
    expect(code).toBe(0);
    const lines = chunks.join("").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines[0]).toEqual({ id: 1, jsonrpc: "2.0", result: {} });
    expect(lines[1]).toEqual({
      error: { code: -32700, message: "Parse error" },
      id: null,
      jsonrpc: "2.0"
    });
    await app.close?.();
  });
});
