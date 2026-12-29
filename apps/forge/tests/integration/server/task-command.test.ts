import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../../src/app.js";
import { runForgeCommand } from "../../../src/cli.js";

function createAppFetch(app: ReturnType<typeof createApp>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    return app.request(`${url.pathname}${url.search}`, init);
  }) as typeof fetch;
}

describe("forge run and forge task CLI subcommands", () => {
  it("delegates a task via forge run --json and inspects status/diff via forge task", async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), "forge-cli-demo-"));
    const app = createApp({
      localCliDetector: async () => [],
      localCliQuotaReader: async () => ({}),
      taskWorkflowNodeExecutor: async () => ({ output: "Analysis complete: all clear." })
    });

    try {
      const projectRes = await app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "TEST-cli-demo", workspacePath })
      });
      expect(projectRes.status).toBe(201);

      const fetchImpl = createAppFetch(app);
      const out: string[] = [];
      const err: string[] = [];
      const io = {
        env: {},
        fetchImpl,
        sleep: async () => new Promise((resolve) => setTimeout(resolve, 20)),
        stderr: (line: string) => err.push(line),
        stdout: (line: string) => out.push(line)
      };

      const runCode = await runForgeCommand(
        [
          "run",
          "Summarize the project architecture",
          "--project",
          "TEST-cli-demo",
          "--agents",
          "codex,agy",
          "--mode",
          "smart",
          "--strategy",
          "analysis",
          "--no-isolated",
          "--wait",
          "--json"
        ],
        io
      );
      expect(err).toEqual([]);
      expect(runCode).toBe(0);
      const created = JSON.parse(out.join("\n")) as { id: string; status: string };
      expect(created.status).toBe("pending_acceptance");

      out.length = 0;
      const statusCode = await runForgeCommand(["task", "status", created.id, "--json"], io);
      expect(statusCode).toBe(0);
      const status = JSON.parse(out.join("\n")) as { id: string; status: string; latestRun: { nodes: Array<{ outputExcerpt: string }> } };
      expect(status.id).toBe(created.id);
      expect(status.latestRun.nodes[0]?.outputExcerpt).toContain("Analysis complete");

      out.length = 0;
      const diffCode = await runForgeCommand(["task", "diff", created.id, "--json"], io);
      expect(diffCode).toBe(0);
      const diff = JSON.parse(out.join("\n")) as { latestOutput: string };
      expect(diff.latestOutput).toContain("Analysis complete");

      out.length = 0;
      const helpCode = await runForgeCommand(["mcp", "--help"], io);
      expect(helpCode).toBe(0);
      expect(out.join("\n")).toContain("forge mcp");
    } finally {
      await app.close?.();
      rmSync(workspacePath, { recursive: true, force: true });
    }
  });

  it("rejects invalid mode and missing goal cleanly", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      env: {},
      stderr: (line: string) => err.push(line),
      stdout: (line: string) => out.push(line)
    };

    expect(await runForgeCommand(["run"], io)).toBe(1);
    expect(err.at(-1)).toContain("Missing task goal");

    expect(await runForgeCommand(["run", "Hello", "--mode", "invalid"], io)).toBe(1);
    expect(err.at(-1)).toContain("Invalid --mode");
  });
});
