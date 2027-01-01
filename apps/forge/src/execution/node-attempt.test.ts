import { createInMemoryWorkflowRunRepository } from "@forge/db";
import { describe, expect, it, vi } from "vitest";
import { executeNodeAttempt } from "./node-attempt.js";

describe("executeNodeAttempt", () => {
  async function fixture() {
    const workflowRuns = createInMemoryWorkflowRunRepository();
    const { workflowRun, nodeRuns } = await workflowRuns.createWorkflowRunWithNodes({
      taskId: "task-1",
      workflowFileId: "direct-task",
      executorAssignments: {},
      nodes: [{ nodeId: "execute", sortOrder: 0, status: "running", dependsOn: [] }]
    });
    const nodeRun = nodeRuns[0]!;
    const input: Parameters<typeof executeNodeAttempt>[2] = {
      executor: { executorType: "local-cli", executorLabel: "Codex CLI", localCliPreset: "codex" },
      node: {
        id: "execute",
        type: "direct-agent",
        description: "Run",
        dependsOn: [],
        inputs: [],
        outputs: [],
        uses: [],
        exit: { criteria: [], maxRetries: 0, review: "none", verifyCommands: [] }
      },
      nodeRun,
      nodeRuns,
      settings: { maxWorkflowDurationSeconds: 13 } as never,
      signal: new AbortController().signal,
      task: { id: "task-1", title: "Test", body: "Test", mode: "direct" } as never,
      taskDependencyOutputs: [],
      timeoutMs: 5000,
      workflow: { name: "Direct", nodes: [], artifacts: [], inputs: [], agents: [], skills: [], version: "1.1" },
      workflowFile: { id: "direct-task", name: "Direct", nodeCount: 1, definition: "", createdAt: "", templateType: "builtin" },
      workflowRun,
      workspacePath: null
    };
    return { workflowRuns, input };
  }

  it.each(["active", "trace", "duplicate", "deadline", "explicit", "model"] as const)(
    "bounds direct CLI execution with %s progress",
    async scenario => {
      vi.useFakeTimers();
      try {
        const { workflowRuns, input } = await fixture();
        if (scenario === "explicit") input.node.exit.timeoutSeconds = 5;
        if (scenario === "model") input.executor = { executorType: "model-api", executorLabel: "Model" };
        if (scenario === "deadline") vi.advanceTimersByTime(2000);
        const attempt = executeNodeAttempt(async ({ onProgress, timeoutMs }) => {
          for (const output of ["one", scenario === "duplicate" ? "one" : "two", "end"]) {
            await new Promise(resolve => setTimeout(resolve, 4000));
            onProgress?.(scenario === "trace"
              ? { trace: [{ id: output, kind: "command", title: "Check", status: "succeeded" }] }
              : { output });
          }
          return String(timeoutMs);
        }, workflowRuns, input);
        await vi.advanceTimersByTimeAsync(12000);
        const result = await attempt;
        expect(Boolean(result.budgetExceeded)).toBe(scenario === "deadline");
        if (scenario === "active" || scenario === "trace") {
          expect(result.executionError).toBeNull();
          expect(result.output).toBe("0");
        } else {
          expect(result.executionError).toContain(
            scenario === "duplicate" ? "5s without progress" :
            scenario === "deadline" ? "Workflow duration budget exceeded" : "timed out after 5s"
          );
        }
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it.each(["parallel-agent", "synthesize-agent"])("shares the direct run deadline with a %s", async type => {
    vi.useFakeTimers();
    try {
      const { workflowRuns, input } = await fixture();
      input.node.type = type;
      vi.advanceTimersByTime(12000);
      const execute = vi.fn(async () => new Promise<string>(resolve => setTimeout(() => resolve("late"), 4000)));
      const running = executeNodeAttempt(execute, workflowRuns, input);
      await vi.advanceTimersByTimeAsync(1000);
      expect((await running).budgetExceeded).toBe(true);
      expect((await executeNodeAttempt(execute, workflowRuns, input)).budgetExceeded).toBe(true);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces burst progress callbacks and skips duplicate snapshots", async () => {
    const { workflowRuns, input } = await fixture();
    const spy = vi.spyOn(workflowRuns, "updateNodeRunStatus");

    const result = await executeNodeAttempt(
      async ({ onProgress }) => {
        const trace = [{ id: "t1", kind: "reasoning" as const, title: "Thinking", status: "running" as const }];
        // First progress flushes immediately; repeated identical callbacks are ignored.
        onProgress?.({ output: "A", trace });
        onProgress?.({ output: "A", trace });
        onProgress?.({ output: "A", trace });
        // Burst structural changes within 40ms coalesce into one follow-up flush.
        onProgress?.({
          output: "AB",
          trace: [...trace, { id: "t2", kind: "command" as const, title: "Shell: ls", status: "running" as const }]
        });
        onProgress?.({
          output: "ABC",
          trace: [...trace, { id: "t2", kind: "command" as const, title: "Shell: ls", status: "succeeded" as const }]
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        return { output: "ABC", trace };
      },
      workflowRuns,
      input
    );

    expect(result.executionError).toBeNull();
    expect(result.output).toBe("ABC");
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("keeps progress watching active when maxWorkflowDurationSeconds is 0 (unlimited)", async () => {
    vi.useFakeTimers();
    try {
      const { workflowRuns, input } = await fixture();
      input.settings = { maxWorkflowDurationSeconds: 0 } as never;
      const attempt = executeNodeAttempt(async ({ onProgress, timeoutMs }) => {
        for (const step of ["s1", "s2", "s3", "s4"]) {
          await new Promise(resolve => setTimeout(resolve, 4000));
          onProgress?.({ output: step });
        }
        return String(timeoutMs);
      }, workflowRuns, input);
      await vi.advanceTimersByTimeAsync(16000);
      const result = await attempt;
      expect(result.executionError).toBeNull();
      expect(result.output).toBe("0");
    } finally {
      vi.useRealTimers();
    }
  });
});
