import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Task } from "@forge/sdk";
import { TaskConversation } from "./TaskConversation";
import { ExecutionTraceSection, traceTitle } from "./TaskExecutionTrace";

describe("ExecutionTraceSection", () => {
  it("renders multi-line reasoning inline without hiding it behind an output disclosure", () => {
    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning
        isZh
        trace={[
          {
            id: "r1",
            kind: "reasoning",
            title: "Inspecting workspace structure.",
            output: "Inspecting workspace structure.\nChecking parser and runner hot paths.",
            status: "running"
          },
          {
            id: "c1",
            kind: "command",
            title: "Shell: rg -n agy src",
            output: "src/index.ts:1:agy",
            status: "succeeded"
          }
        ]}
      />
    );

    expect(html).toContain("正在思考：Inspecting workspace structure.（第 2 步）");
    expect(html).toContain('data-testid="trace-reasoning-body"');
    expect(html).toContain("Checking parser and runner hot paths.");
    expect(html).toContain("查看输出");
  });

  it("summarizes reasoning step count and localizes agy thinking metrics in Chinese", () => {
    expect(
      traceTitle(
        { id: "thinking-1", kind: "reasoning", title: "Thinking · 514 tokens · 6.4s", status: "succeeded" },
        true
      )
    ).toBe("深度思考 · 514 tokens · 6.4s");

    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning={false}
        isZh
        trace={[
          {
            id: "thinking-1",
            kind: "reasoning",
            title: "Thinking · 514 tokens · 6.4s",
            status: "succeeded"
          },
          {
            id: "tool-2",
            kind: "command",
            title: "run_command: pnpm test",
            status: "succeeded"
          }
        ]}
      />
    );

    expect(html).toContain("已执行 2 个步骤（含 1 段思考）");
    expect(html).toContain("深度思考 · 514 tokens · 6.4s");
    expect(html).not.toContain('data-testid="trace-reasoning-body"');
  });

  it("keeps reasoning prominent without duplicating truncated titles and collapses contiguous command batches", () => {
    const fullThought =
      "Jonas, 工作区里已有一批 19 点左右的巡检记录和 10 个未提交文件，我会保留它们。本轮直连探针和 SSH 都受限，网页工具只能读到部分公开页面。我会把新验证和已有记录分开，继续核对多语言、SEO 和 PWA。";
    const truncatedTitle = `${fullThought.slice(0, 88)}…`;

    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning={false}
        isZh
        nodeStatus="succeeded"
        trace={[
          {
            id: "r1",
            kind: "reasoning",
            title: "先按技能核对工作区和线上状态。",
            output: "先按技能核对工作区和线上状态。",
            status: "succeeded"
          },
          {
            id: "c1",
            kind: "command",
            title: "Shell: git status --short",
            output: "M README.md",
            status: "succeeded"
          },
          {
            id: "c2",
            kind: "command",
            title: "Shell: ls output/patrol",
            output: "No such file or directory",
            status: "failed"
          },
          {
            id: "t1",
            kind: "tool_call",
            title: "web_search: https://example.com/livez",
            status: "succeeded"
          },
          {
            id: "r2",
            kind: "reasoning",
            title: truncatedTitle,
            output: fullThought,
            status: "succeeded"
          }
        ]}
      />
    );

    expect(html).toContain("已执行 5 个步骤（含 2 段思考，1 项失败）");
    // Truncated preview title must not be rendered alongside the full reasoning paragraph
    expect(html).not.toContain(truncatedTitle);
    expect(html).toContain(fullThought);
    // Contiguous commands/tools collapse into a closed-by-default disclosure group
    expect(html).toContain('data-testid="trace-ops-group"');
    expect(html).not.toMatch(/data-testid="trace-ops-group"[^>]*open/);
    expect(html).toContain("已执行 3 步操作（2 条命令 · 1 次工具）");
    expect(html).toContain("1 项失败");
  });

  it("keeps command-only traces collapsed by default without double-wrapping", () => {
    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning
        isZh
        trace={[
          {
            id: "c1",
            kind: "command",
            title: "Shell: pnpm lint",
            status: "succeeded"
          },
          {
            id: "c2",
            kind: "command",
            title: "Shell: pnpm test",
            status: "running"
          }
        ]}
      />
    );

    expect(html).toContain("正在执行：Shell: pnpm test（第 2 步）");
    expect(html).not.toMatch(/data-testid="node-execution-trace"[^>]*open/);
    expect(html).not.toContain('data-testid="trace-ops-group"');
  });

  it("renders optimistic follow-up turns immediately while run startup is in flight", () => {
    const task: Task = {
      id: "tsk_1",
      projectId: "proj_1",
      requirementId: "direct:proj_1",
      title: "Demo",
      body: "Initial task",
      status: "pending_acceptance",
      mode: "direct",
      executorType: "local-cli",
      executorLabel: "Local CLI · Codex CLI",
      localCliPreset: "codex",
      dependsOn: [],
      sourceItemId: "direct",
      deletedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z"
    };
    const html = renderToStaticMarkup(
      <TaskConversation
        isBusy
        locale="zh"
        onRetry={() => {}}
        optimisticTurn={{
          id: "optimistic-1",
          text: "再检查一下边界条件",
          createdAt: "2026-01-01T00:01:00.000Z",
          queued: false
        }}
        scope="test"
        selectedRuns={[]}
        selectedTask={task}
      >
        {null}
      </TaskConversation>
    );

    expect(html).toContain('data-testid="optimistic-chat-turn"');
    expect(html).toContain("再检查一下边界条件");
    expect(html).toContain("正在准备执行...");
  });
});
