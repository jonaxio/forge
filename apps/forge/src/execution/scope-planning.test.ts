import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExecutionSettings } from "@forge/db";
import {
  collectWorkspaceLayout,
  pickScopePlannerExecutor,
  planParallelScopesWithExecutor,
  type ParallelScopeMemberInput
} from "./scope-planning.js";

function baseSettings(): ExecutionSettings {
  return {
    apiBaseUrl: "",
    apiKey: "",
    defaultExecutorType: "local-cli",
    defaultLocalCliPreset: "codex",
    defaultModelConfigId: null,
    dynamicStrategy: true,
    localCliCommandOverride: "",
    localCliExtraArgs: "",
    localCliModel: "",
    localCliPermissionMode: "auto-approve",
    maxWorkflowDurationSeconds: 3600,
    modelConfigs: [],
    modelName: "gpt-4.1",
    modelProvider: "openai",
    nodeTimeoutSeconds: 600,
    updatedAt: "2026-12-30T00:00:00.000Z"
  };
}

const twoMembers: ParallelScopeMemberInput[] = [
  {
    collaborator: { label: "Codex CLI", role: null },
    executor: { executorLabel: "Local CLI · Codex CLI", executorType: "local-cli", localCliPreset: "codex" }
  },
  {
    collaborator: { label: "Antigravity CLI", role: null },
    executor: { executorLabel: "Local CLI · Antigravity CLI", executorType: "local-cli", localCliPreset: "agy" }
  }
];

describe("parallel scope planning", () => {
  it("collects repository layout up to two levels while skipping ignored directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-layout-"));
    try {
      mkdirSync(join(dir, "src", "api"), { recursive: true });
      mkdirSync(join(dir, "src", "web"), { recursive: true });
      mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
      mkdirSync(join(dir, ".git"), { recursive: true });
      writeFileSync(join(dir, "README.md"), "# demo\n");
      writeFileSync(join(dir, "src", "api", "routes.ts"), "export {};\n");
      const layout = collectWorkspaceLayout(dir);
      expect(layout).toContain("src/");
      expect(layout).toContain("src/api/");
      expect(layout).toContain("src/web/");
      expect(layout).toContain("README.md");
      expect(layout.some((item) => item.includes("node_modules") || item.includes(".git"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("short-circuits with zero model calls when goal clauses already name disjoint paths", async () => {
    const runLocalCli = vi.fn();
    const plan = await planParallelScopesWithExecutor(
      {
        goal: "修改 apps/server/routes.ts；更新 apps/web/App.tsx",
        members: twoMembers,
        settings: baseSettings()
      },
      runLocalCli
    );
    expect(runLocalCli).not.toHaveBeenCalled();
    expect(plan).toEqual({
      parallelizable: true,
      reason: "Detected independent paths directly from the task goal.",
      assignments: [
        { memberIndex: 0, scope: ["apps/server/routes.ts"], subtask: "" },
        { memberIndex: 1, scope: ["apps/web/App.tsx"], subtask: "" }
      ]
    });
  });

  it("plans non-overlapping scopes via read-only CLI and retries once when paths overlap", async () => {
    const runLocalCli = vi
      .fn()
      .mockResolvedValueOnce({
        args: [],
        command: "codex",
        durationMs: 10,
        exitCode: 0,
        sessionId: null,
        stderr: "",
        stdout: JSON.stringify({
          parallelizable: true,
          reason: "Initial overlap",
          assignments: [
            { memberIndex: 0, scope: ["src"], subtask: "Backend changes" },
            { memberIndex: 1, scope: ["src/web"], subtask: "Frontend changes" }
          ]
        }),
        trace: []
      })
      .mockResolvedValueOnce({
        args: [],
        command: "codex",
        durationMs: 10,
        exitCode: 0,
        sessionId: null,
        stderr: "",
        stdout: JSON.stringify({
          parallelizable: true,
          reason: "Split backend and frontend directories",
          assignments: [
            { memberIndex: 0, scope: ["./src/api/"], subtask: "Implement backend API" },
            { memberIndex: 1, scope: ["src/web/"], subtask: "Implement frontend panel" }
          ]
        }),
        trace: []
      });

    const plan = await planParallelScopesWithExecutor(
      {
        goal: "Add a new health metric endpoint and display it on the dashboard",
        members: twoMembers,
        settings: baseSettings()
      },
      runLocalCli
    );

    expect(runLocalCli).toHaveBeenCalledTimes(2);
    expect(runLocalCli.mock.calls[0]?.[0]?.permissionMode).toBe("default");
    expect(runLocalCli.mock.calls[0]?.[0]?.extraArgs).toContain("read-only");
    expect(runLocalCli.mock.calls[1]?.[0]?.prompt).toContain("Parallel worker paths must not overlap");
    expect(plan).toEqual({
      parallelizable: true,
      reason: "Split backend and frontend directories",
      assignments: [
        { memberIndex: 0, scope: ["src/api"], subtask: "Implement backend API" },
        { memberIndex: 1, scope: ["src/web"], subtask: "Implement frontend panel" }
      ]
    });
  });

  it("degrades safely when retries still cannot produce non-overlapping scopes", async () => {
    const runLocalCli = vi.fn().mockResolvedValue({
      args: [],
      command: "agy",
      durationMs: 10,
      exitCode: 0,
      sessionId: null,
      stderr: "",
      stdout: JSON.stringify({
        parallelizable: true,
        reason: "Both edit same file",
        assignments: [
          { memberIndex: 0, scope: ["src/index.ts"], subtask: "Part A" },
          { memberIndex: 1, scope: ["src/index.ts"], subtask: "Part B" }
        ]
      }),
      trace: []
    });

    const agyOnlyMembers: ParallelScopeMemberInput[] = [
      twoMembers[1]!,
      {
        collaborator: { label: "Antigravity CLI 2", role: null },
        executor: { executorLabel: "Local CLI · Antigravity CLI", executorType: "local-cli", localCliPreset: "agy" }
      }
    ];
    const picked = pickScopePlannerExecutor(baseSettings(), agyOnlyMembers);
    expect(picked.localCliPreset).toBe("agy");

    const plan = await planParallelScopesWithExecutor(
      {
        goal: "Refactor the main entry file",
        members: agyOnlyMembers,
        settings: baseSettings()
      },
      runLocalCli
    );

    expect(runLocalCli).toHaveBeenCalledTimes(2);
    expect(runLocalCli.mock.calls[0]?.[0]?.extraArgs).toContain("write_file(*)");
    expect(plan.parallelizable).toBe(false);
    expect(plan.assignments).toEqual([]);
    expect(plan.reason).toContain("Parallel worker paths must not overlap");
  });
});
