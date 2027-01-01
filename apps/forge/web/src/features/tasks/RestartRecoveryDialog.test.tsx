import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AutomationEntry, Task, WorkflowRunWithNodes } from "@forge/sdk";
import {
  collectRestartInterruptedItems,
  RestartRecoveryDialog
} from "./RestartRecoveryDialog";

function makeAutomation(overrides: Partial<AutomationEntry> = {}): AutomationEntry {
  return {
    id: "auto-1",
    projectId: "proj-1",
    enabled: true,
    nextAt: "2027-01-01T06:00:00.000Z",
    unread: 1,
    running: false,
    config: {
      name: "letsplay线上异常巡检",
      goal: "巡检线上异常",
      intervalMinutes: 180,
      modelConfigId: null,
      mode: "execute",
      notify: "changes"
    },
    runs: [
      {
        id: "6",
        automationId: "auto-1",
        startedAt: "2026-12-31T18:02:01.043Z",
        finishedAt: "2026-12-31T18:12:10.487Z",
        status: "failed",
        unread: true,
        result: {
          summary: "Local CLI exited with an error. Expand error details to inspect the failure.",
          findings: [],
          mode: "execute",
          sessionId: "sess-agy-6",
          errorDetail:
            "Antigravity did not return a successful result.\n\nroot agent idle; waiting for 2 background task(s) to finish\nerror: interrupted"
        }
      }
    ],
    ...overrides
  };
}

function makeDirectTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    projectId: "proj-1",
    requirementId: "",
    sourceItemId: "src-1",
    mode: "direct",
    title: "修复登录态异常",
    body: "排查并修复登录态异常",
    executorType: "local-cli",
    executorLabel: "Local CLI · Antigravity CLI",
    status: "failed",
    dependsOn: [],
    deletedAt: null,
    createdAt: "2026-12-31T18:00:00.000Z",
    updatedAt: "2026-12-31T18:12:11.000Z",
    ...overrides
  };
}

function makeWorkflowRun(taskId: string, errorMessage: string, sessionId: string | null = "sess-task-1"): WorkflowRunWithNodes {
  return {
    workflowRun: {
      id: "wfr-1",
      taskId,
      workflowFileId: "direct-task",
      status: "failed",
      executorAssignments: {},
      createdAt: "2026-12-31T18:00:00.000Z",
      updatedAt: "2026-12-31T18:12:11.000Z"
    },
    nodeRuns: [
      {
        id: "nr-1",
        workflowRunId: "wfr-1",
        nodeId: "execute",
        dependsOn: [],
        sortOrder: 0,
        status: "failed",
        attemptCount: 1,
        output: null,
        reviewFeedback: null,
        errorMessage,
        sessionId,
        startedAt: "2026-12-31T18:00:00.000Z",
        finishedAt: "2026-12-31T18:12:11.000Z",
        createdAt: "2026-12-31T18:00:00.000Z",
        updatedAt: "2026-12-31T18:12:11.000Z"
      }
    ]
  };
}

describe("collectRestartInterruptedItems", () => {
  it("collects both restart-interrupted automations and direct tasks, sorted by newest first", () => {
    const automation = makeAutomation();
    const task = makeDirectTask();
    const items = collectRestartInterruptedItems({
      projectId: "proj-1",
      tasks: [task],
      workflowRunsByTaskId: {
        "task-1": [
          makeWorkflowRun("task-1", "Forge restarted during execution. Review the workspace and retry.")
        ]
      },
      automations: [automation]
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      key: "task:task-1:wfr-1",
      kind: "task",
      title: "修复登录态异常",
      hasSession: true,
      failedNodeId: "execute"
    });
    expect(items[1]).toMatchObject({
      key: "automation:auto-1:6",
      kind: "automation",
      title: "letsplay线上异常巡检",
      hasSession: true
    });
  });

  it("ignores running automations, already-continued runs, and ordinary non-restart failures", () => {
    const runningAuto = makeAutomation({ id: "auto-running", running: true });
    const continuedAuto = makeAutomation({
      id: "auto-continued",
      runs: [
        {
          ...makeAutomation().runs[0]!,
          automationId: "auto-continued",
          result: {
            ...makeAutomation().runs[0]!.result,
            interruptedByRestart: true,
            taskId: "task-already-continued"
          }
        }
      ]
    });
    const ordinaryFailedTask = makeDirectTask({ id: "task-ordinary" });

    const items = collectRestartInterruptedItems({
      projectId: "proj-1",
      tasks: [ordinaryFailedTask],
      workflowRunsByTaskId: {
        "task-ordinary": [makeWorkflowRun("task-ordinary", "Test suite failed with exit code 1")]
      },
      automations: [runningAuto, continuedAuto]
    });

    expect(items).toEqual([]);
  });
});

describe("RestartRecoveryDialog", () => {
  it.each(["zh", "en"] as const)(
    "renders a clear confirmation dialog for a single interrupted automation in %s",
    (locale) => {
      const items = collectRestartInterruptedItems({
        projectId: "proj-1",
        tasks: [],
        workflowRunsByTaskId: {},
        automations: [makeAutomation()]
      });

      const html = renderToStaticMarkup(
        <RestartRecoveryDialog
          items={items}
          locale={locale}
          onInspect={vi.fn()}
          onResume={vi.fn()}
          projectId="proj-1"
        />
      );

      expect(html).toContain('data-testid="restart-recovery-dialog"');
      expect(html).toContain("letsplay线上异常巡检");
      expect(html).toContain(locale === "zh" ? "Forge 服务已重启" : "Forge restarted");
      expect(html).toContain(locale === "zh" ? "继续执行" : "Resume");
      expect(html).toContain(locale === "zh" ? "暂不继续" : "Not now");
      expect(html).toContain(locale === "zh" ? "查看详情" : "View details");
    }
  );

  it("renders a Resume all primary action when multiple tasks were interrupted", () => {
    const items = collectRestartInterruptedItems({
      projectId: "proj-1",
      tasks: [makeDirectTask()],
      workflowRunsByTaskId: {
        "task-1": [
          makeWorkflowRun("task-1", "Forge restarted during execution. Review the workspace and retry.")
        ]
      },
      automations: [makeAutomation()]
    });

    const html = renderToStaticMarkup(
      <RestartRecoveryDialog
        items={items}
        locale="zh"
        onInspect={vi.fn()}
        onResume={vi.fn()}
        projectId="proj-1"
      />
    );

    expect(html).toContain("服务重启中断了 2 个任务，是否继续？");
    expect(html).toContain("全部继续 (2)");
    expect(html).toContain("定时巡检");
    expect(html).toContain("直接任务");
  });
});
