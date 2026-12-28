import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { TaskReview, WorktreeDiffPanel } from "./TaskReview";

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
  it("strips ANSI control codes from check stdout and stderr", () => {
    const task = makeTask();
    const html = renderToStaticMarkup(
      <TaskReview
        busy={false}
        isZh
        onConsume={vi.fn()}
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
});
