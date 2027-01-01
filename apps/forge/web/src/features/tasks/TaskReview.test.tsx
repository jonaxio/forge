import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { TaskConversation } from "./TaskConversation";
import { TaskReview, WorktreeDiffPanel } from "./TaskReview";
import { TaskThreadHeader } from "./TaskThreadHeader";
import { TaskWorklist } from "./TaskWorklist";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "tsk_review",
    projectId: "proj_1",
    requirementId: "direct:proj_1",
    sourceItemId: "tsk_review",
    title: "Review readability",
    body: "Implement feature",
    status: "pending_acceptance",
    mode: "direct",
    executorType: "local-cli",
    executorLabel: "Local CLI · Codex CLI",
    localCliPreset: "codex",
    dependsOn: [],
    deletedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    execution: {
      isolated: true,
      pending: [],
      strategy: "loop",
      workspace: {
        root: "/tmp/project",
        path: "/tmp/project-worktree",
        base: "abc12345"
      },
      checks: [
        {
          command: "pnpm test",
          passed: false,
          stdout: "\u001b[32mPASS src/a.test.ts\u001b[0m",
          stderr: "\u001b[31mFAIL\u001b[0m src/b.test.ts"
        }
      ]
    },
    ...overrides
  };
}

function makeRun(task: Task): WorkflowRunWithNodes {
  return {
    workflowRun: {
      id: "wfr_review",
      taskId: task.id,
      workflowFileId: "direct-task",
      executorAssignments: {
        execute: {
          executorLabel: "Local CLI · Codex CLI",
          executorType: "local-cli",
          localCliPreset: "codex"
        }
      },
      status: "succeeded",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:05.000Z"
    },
    nodeRuns: [
      {
        id: "ndr_review",
        workflowRunId: "wfr_review",
        nodeId: "execute",
        dependsOn: [],
        sortOrder: 0,
        status: "succeeded",
        output: "Done",
        errorMessage: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:00:05.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:05.000Z"
      }
    ]
  };
}

describe("TaskReview readability", () => {
  it("distinguishes the agents actually started from a saved fallback or a queued assignment", () => {
    const task = makeTask({ collaborationMode: "smart", executorLabel: "Old team" });
    const run = makeRun(task);
    run.workflowRun.executorAssignments["upgrade-1"] = { executorLabel: "Local CLI · Antigravity CLI" };
    run.workflowRun.executorAssignments.synthesize = { executorLabel: "Not started" };
    run.nodeRuns.push({ ...run.nodeRuns[0]!, nodeId: "synthesize", id: "later", status: "queued", startedAt: null, attemptCount: 0 });
    const render = () => renderToStaticMarkup(<TaskReview
      busy={false} isZh onContinue={vi.fn()} onFork={vi.fn()} onResume={vi.fn()} onUpdate={vi.fn()}
      run={run} setBusy={vi.fn()} task={task} />);
    const first = render();
    expect(first).toContain("实际执行");
    expect(first).toContain("备用未调用");
    expect(first).not.toContain("Old team");
    expect(first).not.toContain("Not started");
    run.nodeRuns[0]!.attemptCount = 2;
    const second = render();
    expect(second).toContain("Codex CLI · Antigravity CLI");
    expect(second).not.toContain("备用未调用");
  });

  it("strips ANSI control codes from check stdout and stderr", () => {
    const task = makeTask();
    const html = renderToStaticMarkup(
      <TaskReview
        busy={false}
        isZh
        onContinue={vi.fn()}
        onFork={vi.fn()}
        onResume={vi.fn()}
        onUpdate={vi.fn()}
        run={makeRun(task)}
        setBusy={vi.fn()}
        task={task}
      />
    );
    expect(html).toContain("forge-receipt__check");
    expect(html).toContain("PASS src/a.test.ts");
    expect(html).toContain("FAIL src/b.test.ts");
    expect(html).not.toContain("\u001b");
  });

  it("renders colorized worktree diffs with summary and truncation hints", () => {
    const task = makeTask();
    const html = renderToStaticMarkup(
      <WorktreeDiffPanel
        isZh
        patch={{
          task,
          revision: "rev_1",
          summary: "2 files changed",
          diff: [
            "diff --git a/a.txt b/a.txt",
            "--- a/a.txt",
            "+++ b/a.txt",
            "@@ -1 +1 @@",
            "-old line",
            "+new line"
          ].join("\n"),
          truncated: true
        }}
      />
    );
    expect(html).toContain('class="git-diff-code"');
    expect(html).toContain("git-diff-line is-del");
    expect(html).toContain("git-diff-line is-add");
    expect(html).toContain("2 files changed");
    expect(html).toContain("差异过长，预览仅显示部分内容");
    expect(html).not.toContain("<pre>");
  });

  it("shows the no-changes summary without a diff body", () => {
    const html = renderToStaticMarkup(
      <WorktreeDiffPanel isZh={false} patch={{ task: makeTask(), diff: "" }} />
    );
    expect(html).toContain("No changes");
    expect(html).not.toContain("git-diff-code");
  });

  it("collapses completed receipts, formats human elapsed time, and suppresses duplicate direct verification blocks", () => {
    const settledTask = makeTask({
      status: "completed",
      execution: {
        isolated: true,
        pending: [],
        strategy: "loop",
        workspace: {
          root: "/tmp/project",
          path: "/tmp/project-worktree",
          base: "abc12345",
          applied: true
        },
        checks: [{ command: "pnpm test", passed: true, stdout: "PASS", stderr: "" }]
      }
    });
    const baseRun = makeRun(settledTask);
    const run: WorkflowRunWithNodes = {
      workflowRun: {
        ...baseRun.workflowRun,
        updatedAt: "2026-01-01T00:15:07.000Z"
      },
      nodeRuns: [
        {
          ...baseRun.nodeRuns[0]!,
          startedAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:15:07.000Z",
          verificationOutput: "$ pnpm test\nexit=0\nPASS"
        }
      ]
    };
    const html = renderToStaticMarkup(
      <TaskReview
        busy={false}
        isZh
        onContinue={vi.fn()}
        onFork={vi.fn()}
        onResume={vi.fn()}
        onUpdate={vi.fn()}
        run={run}
        setBusy={vi.fn()}
        task={settledTask}
      />
    );
    expect(html).toContain('class="task-run-details"');
    expect(html).toContain("15m 07s");
    expect(html).not.toContain("907.0s");
    expect(html).not.toContain("$ pnpm test");
  });

  it("renders clear worktree merge status badges, hides empty 0/0 worklists, and folds superseded failed runs", () => {
    const noopAsync = vi.fn(async () => {});
    const unappliedHeader = renderToStaticMarkup(
      <TaskThreadHeader
        busy={false}
        handleAcceptTask={noopAsync}
        handleDeleteTask={noopAsync}
        handleRunTask={noopAsync}
        isZh
        onApplyChanges={noopAsync}
        openTaskModelDialog={vi.fn()}
        selectedTask={makeTask()}
      />
    );
    expect(unappliedHeader).toContain("独立目录 · 待合入");

    const appliedHeader = renderToStaticMarkup(
      <TaskThreadHeader
        busy={false}
        handleAcceptTask={noopAsync}
        handleDeleteTask={noopAsync}
        handleRunTask={noopAsync}
        isZh
        onApplyChanges={noopAsync}
        openTaskModelDialog={vi.fn()}
        selectedTask={makeTask({
          status: "completed",
          execution: {
            isolated: true,
            pending: [],
            strategy: "quick",
            workspace: { root: "/tmp/project", path: "/tmp/wt", base: "abc", applied: true }
          }
        })}
      />
    );
    expect(appliedHeader).toContain("已合入主目录");

    const emptyWorklist = renderToStaticMarkup(
      <TaskWorklist
        busy={false}
        isZh
        models={[]}
        onRun={vi.fn()}
        onSave={vi.fn()}
        runId="wfr_review"
        task={makeTask()}
      />
    );
    expect(emptyWorklist).toBe("");

    const task = makeTask({ status: "completed", execution: { isolated: false, pending: [], strategy: "quick" } });
    const latestRun = makeRun(task);
    const oldFailedRun: WorkflowRunWithNodes = {
      workflowRun: { ...latestRun.workflowRun, id: "wfr_old_failed", status: "failed" },
      nodeRuns: [
        {
          ...latestRun.nodeRuns[0]!,
          id: "ndr_old_failed",
          workflowRunId: "wfr_old_failed",
          status: "failed",
          errorMessage: "Earlier transient timeout"
        }
      ]
    };
    const threadHtml = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="zh"
        onRetry={vi.fn()}
        scope="test"
        selectedRuns={[oldFailedRun, latestRun]}
        selectedTask={task}
      >
        {null}
      </TaskConversation>
    );
    expect(threadHtml).toContain("codex-superseded-run");
    expect(threadHtml).toContain("早期未完成尝试已折叠");
  });

  it("uses node run timestamps for seeded automation elapsed time, keeps partial reports non-error, and surfaces a fallback diagnostic when a failed node has no errorMessage", () => {
    const partialTask = makeTask({
      status: "pending_acceptance",
      execution: { isolated: false, pending: [], strategy: "quick", directory: "/tmp/project" }
    });
    const seededRun: WorkflowRunWithNodes = {
      workflowRun: {
        ...makeRun(partialTask).workflowRun,
        status: "succeeded",
        createdAt: "2026-12-29T16:20:58.092Z",
        updatedAt: "2026-12-29T16:20:58.121Z"
      },
      nodeRuns: [
        {
          ...makeRun(partialTask).nodeRuns[0]!,
          status: "succeeded",
          startedAt: "2026-12-29T14:52:13.912Z",
          finishedAt: "2026-12-29T15:01:02.107Z",
          output:
            "## letsplay线上异常巡检\n\nAutomation status: partial\n\n第一轮巡检部分完成。\n\n---\n_Scheduled run at 2026-12-29T14:52:13.912Z · Goal: 巡检_",
          errorMessage: null
        }
      ]
    };

    const reviewHtml = renderToStaticMarkup(
      <TaskReview
        busy={false}
        isZh
        onContinue={vi.fn()}
        onFork={vi.fn()}
        onResume={vi.fn()}
        onUpdate={vi.fn()}
        run={seededRun}
        setBusy={vi.fn()}
        task={partialTask}
      />
    );
    expect(reviewHtml).toContain("8m 48s");
    expect(reviewHtml).not.toContain("100ms");
    expect(reviewHtml).not.toContain("根据日志修复");

    const partialThreadHtml = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="zh"
        onRetry={vi.fn()}
        scope="test"
        selectedRuns={[seededRun]}
        selectedTask={partialTask}
      >
        {null}
      </TaskConversation>
    );
    expect(partialThreadHtml).toContain("部分完成");
    expect(partialThreadHtml).not.toContain("重试");

    const silentFailureTask = makeTask({
      status: "failed",
      execution: { isolated: false, pending: [], strategy: "quick" }
    });
    const silentFailureRun: WorkflowRunWithNodes = {
      workflowRun: { ...makeRun(silentFailureTask).workflowRun, status: "failed" },
      nodeRuns: [
        {
          ...makeRun(silentFailureTask).nodeRuns[0]!,
          status: "failed",
          output: "Partial output",
          errorMessage: null,
          reviewFeedback: null
        }
      ]
    };
    const silentFailureHtml = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="zh"
        onRetry={vi.fn()}
        scope="test"
        selectedRuns={[silentFailureRun]}
        selectedTask={silentFailureTask}
      >
        {null}
      </TaskConversation>
    );
    expect(silentFailureHtml).toContain("forge-diagnostic");
    expect(silentFailureHtml).toContain("执行失败，但未返回具体错误信息");
  });
});
