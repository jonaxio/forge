import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../src/app.js";

function initBareTestRepo(root: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", root], { encoding: "utf8" });
  const tree = git("write-tree");
  const base = git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit-tree", tree, "-m", "base");
  git("update-ref", "HEAD", base);
  return git;
}

describe("parallel development orchestration", () => {
  it.each(["succeeded", "failed", "cancelled"])("isolates development workers until %s", async status => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "forge-development-")));
    vi.stubEnv("HOME", home);
    const root = join(home, "repo");
    const paths = new Set<string>();
    const verified: string[] = [];
    try {
      const git = initBareTestRepo(root);
      const app = createApp({
        taskWorkflowNodeExecutor: async ({ node, workspacePath, executor, signal }) => {
          paths.add(workspacePath!);
          if (status === "cancelled") {
            await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve()));
          } else {
            if (status === "succeeded" && node.id === "worker-1") {
              await writeFile(join(workspacePath!, ".forge/collab/contracts.md"), "shared-contract-v1\n");
            }
            const file = status === "failed" ? "outside" : executor!.scope![0]!;
            await writeFile(join(workspacePath!, file), node.id);
          }
          return node.id + " finished";
        },
        verifyCommandRunner: async ({ cwd }) => {
          for (const file of ["web", "api"]) verified.push(await readFile(join(cwd!, file), "utf8"));
          return [{ command: "verify", durationMs: 1, exitCode: 0, passed: true, stderr: "", stdout: "" }];
        }
      });
      const post = (path: string, body = {}) => app.request(path, { method: "POST", body: JSON.stringify(body) });
      const project = await (await post("/api/projects", { name: "TEST-测试项目", workspacePath: root })).json();
      const { task } = await (await post("/api/tasks", {
        title: "Development", body: "Implement", projectId: project.id, collaborationMode: "development",
        verifyCommands: ["verify"], executorType: "local-cli", localCliPreset: "codex",
        collaborators: ["web", "api"].map(id => ({ id, executorType: "local-cli", localCliPreset: "codex", scope: [id] }))
      })).json();
      const path = "/api/tasks/" + task.id;
      const run = await post(path + "/run", { maxRetries: 0 });
      expect(run.status).toBe(201);
      const { workflowRun, task: started } = await run.json();
      const target = started.execution.workspace.path;
      const runs = path + "/workflow-runs";
      await vi.waitFor(() => expect(paths.size).toBe(2), { timeout: 10_000 });
      expect(paths.has(root) || paths.has(target)).toBe(false);
      if (status === "cancelled") {
        expect((await post(runs + "/" + workflowRun.id + "/cancel")).status).toBe(200);
      }
      await vi.waitFor(async () => {
        const [result] = (await (await app.request(runs)).json()).workflowRuns;
        expect(result.workflowRun.status).toBe(status);
        expect([...paths].some(p => existsSync(p))).toBe(false);
        if (status === "succeeded") {
          expect(result.nodeRuns.at(-1).output).toContain("worker-1 finished");
          expect(result.nodeRuns.at(-1).output).toContain("worker-2 finished");
        }
      }, { timeout: 10_000 });
      expect(verified).toEqual(status === "succeeded" ? ["worker-1", "worker-2"] : []);
      expect(git("status", "--porcelain")).toBe("");
      expect(existsSync(join(target, "outside"))).toBe(false);
      if (status === "succeeded") {
        const diffRes = await post(path + "/workspace", { action: "diff" });
        const diffBody = await diffRes.json();
        expect(diffBody.diff).not.toContain(".forge/collab");
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it("preserves healthy sibling snapshots on worker failure and retries only the failed worker before merging", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "forge-dev-retry-")));
    vi.stubEnv("HOME", home);
    const root = join(home, "repo");
    const calls: string[] = [];
    let failWorker1 = true;
    try {
      initBareTestRepo(root);
      const app = createApp({
        taskWorkflowNodeExecutor: async ({ node, workspacePath, executor }) => {
          calls.push(node.id);
          if (node.id === "worker-1" && failWorker1) {
            throw new Error("Transient worker-1 crash");
          }
          await writeFile(join(workspacePath!, executor!.scope![0]!), `${node.id}-ok`);
          return `${node.id} done`;
        },
        verifyCommandRunner: async ({ cwd }) => {
          const web = await readFile(join(cwd!, "web"), "utf8");
          const api = await readFile(join(cwd!, "api"), "utf8");
          expect(web).toBe("worker-1-ok");
          expect(api).toBe("worker-2-ok");
          return [{ command: "verify", durationMs: 1, exitCode: 0, passed: true, stderr: "", stdout: "ok" }];
        }
      });
      const post = (path: string, body = {}) => app.request(path, { method: "POST", body: JSON.stringify(body) });
      const project = await (await post("/api/projects", { name: "TEST-测试项目", workspacePath: root })).json();
      const { task } = await (await post("/api/tasks", {
        title: "Partial retry", body: "Implement web and api", projectId: project.id,
        collaborationMode: "development", verifyCommands: ["verify"],
        executorType: "local-cli", localCliPreset: "codex",
        collaborators: ["web", "api"].map(id => ({ id, executorType: "local-cli", localCliPreset: "codex", scope: [id] }))
      })).json();

      const runRes = await post(`/api/tasks/${task.id}/run`, { maxRetries: 0 });
      expect(runRes.status).toBe(201);
      const { workflowRun } = await runRes.json();
      expect(workflowRun.hasDirectPlan).toBe(true);

      let failedWorker1NodeId = "";
      await vi.waitFor(async () => {
        const [result] = (await (await app.request(`/api/tasks/${task.id}/workflow-runs`)).json()).workflowRuns;
        expect(result.workflowRun.status).toBe("failed");
        const statuses = Object.fromEntries(result.nodeRuns.map((n: { nodeId: string; status: string }) => [n.nodeId, n.status]));
        expect(statuses).toEqual({
          "worker-1": "failed",
          "worker-2": "succeeded",
          merge: "queued"
        });
        failedWorker1NodeId = result.nodeRuns.find((n: { nodeId: string }) => n.nodeId === "worker-1").id;
      }, { timeout: 10_000 });

      // Retry only worker-1; worker-2 must NOT be re-executed.
      failWorker1 = false;
      const retryRes = await post(`/api/tasks/${task.id}/workflow-runs/${workflowRun.id}/node-runs/${failedWorker1NodeId}/retry`);
      expect(retryRes.status).toBe(200);

      await vi.waitFor(async () => {
        const [result] = (await (await app.request(`/api/tasks/${task.id}/workflow-runs`)).json()).workflowRuns;
        expect(result.workflowRun.status).toBe("succeeded");
        expect(result.nodeRuns.every((n: { status: string }) => n.status === "succeeded")).toBe(true);
      }, { timeout: 10_000 });

      expect(calls.filter(id => id === "worker-1")).toHaveLength(2);
      expect(calls.filter(id => id === "worker-2")).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it("invokes the integration repair agent when merged verification fails and succeeds after repair", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "forge-dev-integrate-")));
    vi.stubEnv("HOME", home);
    const root = join(home, "repo");
    const executedNodes: Array<{ id: string; tier?: string; retryContext?: string | null }> = [];
    let verifyCount = 0;
    try {
      initBareTestRepo(root);
      const app = createApp({
        taskWorkflowNodeExecutor: async ({ node, workspacePath, executor, retryContext }) => {
          executedNodes.push({ id: node.id, tier: executor?.tier, retryContext });
          if (node.id === "worker-1") {
            await writeFile(join(workspacePath!, ".forge/collab/contracts.md"), "API exports getMetricsV2\n");
            await writeFile(join(workspacePath!, "api.ts"), "export const getMetricsV2 = () => 42;\n");
            return "api implemented";
          }
          if (node.id === "worker-2") {
            await writeFile(join(workspacePath!, "web.ts"), "import { getMetrics } from './api';\nexport const out = getMetrics();\n");
            return "web implemented";
          }
          if (node.id === "merge") {
            // Integration repair reads shared contract and fixes cross-module mismatch.
            const contract = await readFile(join(workspacePath!, ".forge/collab/contracts.md"), "utf8");
            expect(contract).toContain("getMetricsV2");
            expect(retryContext).toContain("Symbol mismatch");
            await writeFile(join(workspacePath!, "web.ts"), "import { getMetricsV2 } from './api';\nexport const out = getMetricsV2();\n");
            return "integrated and fixed web.ts";
          }
          throw new Error(`Unexpected node ${node.id}`);
        },
        verifyCommandRunner: async ({ cwd }) => {
          verifyCount += 1;
          const web = await readFile(join(cwd!, "web.ts"), "utf8");
          const api = await readFile(join(cwd!, "api.ts"), "utf8");
          const ok = api.includes("getMetricsV2") && web.includes("getMetricsV2");
          return [{
            command: "pnpm typecheck",
            durationMs: 2,
            exitCode: ok ? 0 : 1,
            passed: ok,
            stdout: "",
            stderr: ok ? "" : "TS2305: Symbol mismatch between web.ts and api.ts"
          }];
        }
      });
      const post = (path: string, body = {}) => app.request(path, { method: "POST", body: JSON.stringify(body) });
      const project = await (await post("/api/projects", { name: "TEST-测试项目", workspacePath: root })).json();
      const { task } = await (await post("/api/tasks", {
        title: "Integrate repair", body: "Build api.ts and web.ts", projectId: project.id,
        collaborationMode: "development", verifyCommands: ["pnpm typecheck"],
        executorType: "local-cli", localCliPreset: "codex",
        collaborators: [
          { id: "c1", executorType: "local-cli", localCliPreset: "codex", tier: "standard", scope: ["api.ts"] },
          { id: "c2", executorType: "local-cli", localCliPreset: "codex", tier: "powerful", scope: ["web.ts"] }
        ]
      })).json();

      const runRes = await post(`/api/tasks/${task.id}/run`);
      expect(runRes.status).toBe(201);

      await vi.waitFor(async () => {
        const current = (await (await app.request(`/api/tasks/${task.id}`)).json()).task;
        expect(current.status).toBe("pending_acceptance");
        const wsPath = current.execution.workspace.path;
        expect(await readFile(join(wsPath, "web.ts"), "utf8")).toContain("getMetricsV2");
      }, { timeout: 10_000 });

      expect(verifyCount).toBe(2);
      const mergeCall = executedNodes.find(entry => entry.id === "merge");
      expect(mergeCall).toBeDefined();
      expect(mergeCall?.tier).toBe("powerful");
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);
});
