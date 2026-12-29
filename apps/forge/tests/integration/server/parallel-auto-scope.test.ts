import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../src/app.js";

function initTestRepo() {
  const dir = mkdtempSync(join(tmpdir(), "forge-auto-scope-"));
  mkdirSync(join(dir, "server"), { recursive: true });
  mkdirSync(join(dir, "web"), { recursive: true });
  writeFileSync(join(dir, "server", "api.ts"), "export const version = 1;\n");
  writeFileSync(join(dir, "web", "app.ts"), "export const title = 'old';\n");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@forge.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Forge Test"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
  return dir;
}

async function waitForTaskTerminal(app: ReturnType<typeof createApp>, taskId: string) {
  for (let i = 0; i < 60; i += 1) {
    const res = await app.request(`/api/tasks/${taskId}`);
    const data = (await res.json()) as { task: { status: string; collaborators: Array<{ scope?: string[]; role?: string | null }>; execution?: { workspace?: { path: string } } } };
    if (data.task.status !== "running") return data.task;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for parallel task");
}

describe("parallel development auto-scoping", () => {
  it("plans scopes via POST /api/tasks/plan-scopes and auto-partitions development runs without manual scopes", async () => {
    const repoDir = initTestRepo();
    const scopePlanner = vi.fn().mockResolvedValue({
      parallelizable: true,
      reason: "Server and web are independent modules",
      assignments: [
        { memberIndex: 0, scope: ["server"], subtask: "Bump server API version" },
        { memberIndex: 1, scope: ["web"], subtask: "Update web app title" }
      ]
    });

    const app = createApp({
      scopePlanner,
      taskWorkflowNodeExecutor: async ({ node, workspacePath }) => {
        if (!workspacePath) throw new Error("Missing worker workspacePath");
        if (node.id === "worker-1") {
          writeFileSync(join(workspacePath, "server", "api.ts"), "export const version = 2;\n");
          return { output: "Updated server/api.ts" };
        }
        if (node.id === "worker-2") {
          writeFileSync(join(workspacePath, "web", "app.ts"), "export const title = 'new';\n");
          return { output: "Updated web/app.ts" };
        }
        throw new Error(`Unexpected node ${node.id}`);
      },
      verifyCommandRunner: async ({ commands }) =>
        commands.map((command) => ({ command, durationMs: 1, exitCode: 0, passed: true, stdout: "ok", stderr: "" }))
    });

    try {
      const projectRes = await app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "TEST-auto-scope",
          workspacePath: repoDir
        })
      });
      expect(projectRes.status).toBe(201);
      const project = (await projectRes.json()) as { id: string };

      const collaborators = [
        { executorType: "local-cli", localCliPreset: "codex", label: "Codex CLI" },
        { executorType: "local-cli", localCliPreset: "agy", label: "Antigravity CLI" }
      ];

      const planRes = await app.request("/api/tasks/plan-scopes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          goal: "Bump server version and update web title",
          members: collaborators
        })
      });
      expect(planRes.status).toBe(200);
      expect(await planRes.json()).toEqual({
        parallelizable: true,
        reason: "Server and web are independent modules",
        assignments: [
          { memberIndex: 0, scope: ["server"], subtask: "Bump server API version" },
          { memberIndex: 1, scope: ["web"], subtask: "Update web app title" }
        ]
      });

      const createRes = await app.request("/api/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          title: "Parallel server + web update",
          body: "Bump server version and update web title",
          collaborationMode: "development",
          collaborators,
          strategy: "quick",
          verifyCommands: ["echo ok"]
        })
      });
      expect(createRes.status).toBe(201);
      const { task } = (await createRes.json()) as { task: { id: string } };

      const runRes = await app.request(`/api/tasks/${task.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({})
      });
      expect(runRes.status).toBe(201);

      const finalTask = await waitForTaskTerminal(app, task.id);
      if (finalTask.status !== "pending_acceptance") {
        const runsRes = await app.request(`/api/tasks/${task.id}/workflow-runs`);
        throw new Error(`Unexpected status ${finalTask.status}: ${await runsRes.text()}`);
      }
      expect(finalTask.status).toBe("pending_acceptance");
      expect(finalTask.collaborators[0]?.scope).toEqual(["server"]);
      expect(finalTask.collaborators[0]?.role).toBe("Bump server API version");
      expect(finalTask.collaborators[1]?.scope).toEqual(["web"]);
      expect(finalTask.collaborators[1]?.role).toBe("Update web app title");

      const taskWorktree = finalTask.execution?.workspace?.path;
      expect(taskWorktree).toBeTruthy();
      expect(readFileSync(join(taskWorktree!, "server", "api.ts"), "utf8")).toContain("version = 2");
      expect(readFileSync(join(taskWorktree!, "web", "app.ts"), "utf8")).toContain("title = 'new'");
      // Main repo stays untouched before acceptance
      expect(readFileSync(join(repoDir, "server", "api.ts"), "utf8")).toContain("version = 1");
    } finally {
      await app.close?.();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("returns a clear error when auto-scoping determines the goal is not parallelizable", async () => {
    const repoDir = initTestRepo();
    const app = createApp({
      scopePlanner: vi.fn().mockResolvedValue({
        parallelizable: false,
        reason: "Both changes edit the same server/api.ts file",
        assignments: []
      })
    });

    try {
      const projectRes = await app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "TEST-non-parallel", workspacePath: repoDir })
      });
      const project = (await projectRes.json()) as { id: string };
      const createRes = await app.request("/api/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          title: "Coupled edit",
          body: "Rewrite server/api.ts",
          collaborationMode: "development",
          collaborators: [
            { executorType: "local-cli", localCliPreset: "codex", label: "Codex CLI" },
            { executorType: "local-cli", localCliPreset: "agy", label: "Antigravity CLI" }
          ],
          strategy: "quick"
        })
      });
      expect(createRes.status).toBe(201);
      const { task } = (await createRes.json()) as { task: { id: string } };

      const runRes = await app.request(`/api/tasks/${task.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({})
      });
      expect(runRes.status).toBe(400);
      expect(await runRes.json()).toEqual({
        error: "Parallel development unavailable: Both changes edit the same server/api.ts file"
      });
    } finally {
      await app.close?.();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
