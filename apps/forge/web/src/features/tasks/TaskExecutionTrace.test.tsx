import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NodeRunTraceItem, Task, WorkflowRunWithNodes } from "@forge/sdk";
import { AutomationTraceBlock } from "./AutomationStageView";
import {
  TaskConversation,
  buildUserMessagePreview,
  shouldCollapseUserMessage
} from "./TaskConversation";
import {
  ExecutionTraceSection,
  filterVisibleTrace,
  formatNodeRoleLabel,
  resolveNodeCustomRole,
  stripAnsiText,
  traceTitle,
  VerificationOutputSection
} from "./TaskExecutionTrace";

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
    expect(html).toContain('data-testid="trace-thinking-metrics"');
    expect(html).toContain("深度思考");
    expect(html).toContain("514 tokens · 6.4s");
    expect(html).not.toContain('data-testid="trace-reasoning-body"');
  });

  it("coalesces consecutive completed metric-only thinking steps without merging running ones", () => {
    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning
        isZh
        trace={[
          { id: "t1", kind: "reasoning", title: "Thinking · 24 tokens · 4.1s", status: "succeeded" },
          { id: "t2", kind: "reasoning", title: "Thinking · 50 tokens · 7.1s", status: "succeeded" },
          { id: "op1", kind: "command", title: "run_command: ls -la", status: "succeeded" },
          { id: "t3", kind: "reasoning", title: "Thinking", status: "running" }
        ]}
      />
    );

    expect(html.match(/data-testid="trace-thinking-metrics"/g)).toHaveLength(2);
    expect(html).toContain("×2");
    expect(html).toContain("74 tokens · 11.2s");
    expect(html).toContain("正在深度思考");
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

describe("node role labels", () => {
  it("labels parallel development workers and merge nodes", () => {
    expect(formatNodeRoleLabel("worker-1", 3, 0, true)).toBe("并行开发 #1");
    expect(formatNodeRoleLabel("worker-2", 3, 1, false)).toBe("Worker #2");
    expect(formatNodeRoleLabel("merge", 3, 2, true)).toBe("合并与验证");
    expect(formatNodeRoleLabel("merge", 3, 2, false)).toBe("Merge & Verify");
    expect(formatNodeRoleLabel("worker-1", 3, 0, true, "检查边界条件")).toBe(
      "检查边界条件"
    );
  });

  it("resolves custom roles from indexed steps and smart-routing duties", () => {
    const collaborators: Task["collaborators"] = [
      { id: "a", label: "Alpha", executorType: "model-api", role: "梳理接口" },
      { id: "b", label: "Beta", executorType: "model-api", role: "补充测试" },
      { id: "c", label: "Gamma", executorType: "model-api", role: "只读评审", duty: "review" }
    ];
    expect(resolveNodeCustomRole(collaborators, "step-1")).toBe("梳理接口");
    expect(resolveNodeCustomRole(collaborators, "worker-2")).toBe("补充测试");
    expect(resolveNodeCustomRole(collaborators, "parallel-2")).toBe("补充测试");
    expect(resolveNodeCustomRole(collaborators, "review")).toBe("只读评审");
    expect(resolveNodeCustomRole(collaborators, "merge")).toBeNull();
    expect(resolveNodeCustomRole(undefined, "step-1")).toBeNull();
  });
});

describe("TaskConversation readability", () => {
  function makeConversationTask(overrides: Partial<Task> = {}): Task {
    return {
      id: "tsk_read",
      projectId: "proj_1",
      requirementId: "direct:proj_1",
      sourceItemId: "tsk_read",
      title: "Readability",
      body: "Initial task",
      status: "pending_acceptance",
      mode: "direct",
      executorType: "local-cli",
      executorLabel: "Local CLI · Codex CLI",
      localCliPreset: "codex",
      collaborators: [
        {
          id: "local-cli:codex",
          label: "Codex CLI",
          executorType: "local-cli",
          localCliPreset: "codex",
          role: null
        }
      ],
      dependsOn: [],
      deletedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...overrides
    };
  }

  function makeNodeRun(
    id: string,
    nodeId: string,
    sortOrder: number,
    overrides: Partial<WorkflowRunWithNodes["nodeRuns"][number]> = {}
  ): WorkflowRunWithNodes["nodeRuns"][number] {
    return {
      id,
      workflowRunId: "wfr_read",
      nodeId,
      dependsOn: [],
      sortOrder,
      status: "succeeded",
      output: null,
      errorMessage: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:05.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:05.000Z",
      ...overrides
    };
  }

  it("renders structured verification output in single-node replies instead of raw JSON", () => {
    const verificationOutput = JSON.stringify({
      verifyCommands: [
        {
          command: "pnpm test",
          passed: true,
          exitCode: 0,
          durationMs: 450,
          stdout: "\u001b[32mTests passed\u001b[0m",
          stderr: ""
        }
      ],
      evaluation: null
    });
    const task = makeConversationTask();
    const run: WorkflowRunWithNodes = {
      workflowRun: {
        id: "wfr_read",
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
        makeNodeRun("ndr_1", "execute", 0, {
          output: "Latest answer",
          verificationOutput
        })
      ]
    };
    const html = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="zh"
        onRetry={() => {}}
        scope="test"
        selectedRuns={[run]}
        selectedTask={task}
      >
        {null}
      </TaskConversation>
    );
    expect(html).toContain('data-testid="verification-output"');
    expect(html).toContain("自动验证通过 · 1/1");
    expect(html).toContain('<code class="codex-verify-command-text">pnpm test</code>');
    expect(html).toContain("Tests passed");
    expect(html).not.toContain("verifyCommands");
    expect(html).not.toContain("\u001b");
    expect(html).not.toContain("验证命令记录");
  });

  it("shows the assigned reviewer without inventing another completed node or approval", () => {
    const task = makeConversationTask({ execution: { strategy: "pair", pending: [], isolated: false } });
    const run: WorkflowRunWithNodes = {
      workflowRun: {
        id: "wfr_read", taskId: task.id, workflowFileId: "direct-task",
        executorAssignments: {
          execute: { executorLabel: "Codex CLI" },
          reviewer: { executorLabel: "Local CLI · Claude Code", localCliPreset: "claude" }
        },
        status: "running", createdAt: task.createdAt, updatedAt: task.updatedAt
      },
      nodeRuns: [makeNodeRun("ndr_1", "execute", 0, { status: "running", finishedAt: null })]
    };
    const html = renderToStaticMarkup(
      <TaskConversation isBusy locale="en" onRetry={() => {}} onToggleEvidence={() => {}}
        scope="test" selectedRuns={[run]} selectedTask={task}>{null}</TaskConversation>
    );
    expect(html).toContain("Claude Code · Reviewer");
    expect(html).toContain("Outputs &amp; checks");
    expect(html).not.toContain("steps complete");
    expect(html).not.toContain("Verification passed");
  });

  it("shows parallel development roles, same-model disambiguation, copy buttons and live progress", () => {
    const verificationOutput = JSON.stringify({
      verifyCommands: [
        {
          command: "pnpm lint",
          passed: true,
          exitCode: 0,
          durationMs: 220,
          stdout: "lint ok",
          stderr: ""
        }
      ],
      evaluation: null
    });
    const task = makeConversationTask({
      status: "running",
      collaborationMode: "development",
      collaborators: [
        {
          id: "local-cli:codex",
          label: "Codex CLI",
          executorType: "local-cli",
          localCliPreset: "codex",
          role: "实现解析器"
        },
        {
          id: "local-cli:codex:2",
          label: "Codex CLI",
          executorType: "local-cli",
          localCliPreset: "codex",
          role: "补充单元测试"
        }
      ]
    });
    const run: WorkflowRunWithNodes = {
      workflowRun: {
        id: "wfr_read",
        taskId: task.id,
        workflowFileId: "direct-task",
        executorAssignments: {
          "worker-1": {
            executorLabel: "Local CLI · Codex CLI",
            executorType: "local-cli",
            localCliPreset: "codex"
          },
          "worker-2": {
            executorLabel: "Local CLI · Codex CLI",
            executorType: "local-cli",
            localCliPreset: "codex"
          },
          merge: { executorLabel: "Git merge", executorType: "local-cli" }
        },
        status: "running",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:05.000Z"
      },
      nodeRuns: [
        makeNodeRun("ndr_w1", "worker-1", 0, {
          status: "running",
          output: "正在实现解析器",
          finishedAt: null
        }),
        makeNodeRun("ndr_w2", "worker-2", 1, {
          output: "已补充单元测试",
          verificationOutput
        }),
        makeNodeRun("ndr_merge", "merge", 2, {
          status: "queued",
          output: null,
          startedAt: null,
          finishedAt: null
        })
      ]
    };
    const html = renderToStaticMarkup(
      <TaskConversation
        isBusy
        locale="zh"
        onRetry={() => {}}
        scope="test"
        selectedRuns={[run]}
        selectedTask={task}
      >
        {null}
      </TaskConversation>
    );
    expect(html).toContain("并行开发与合并");
    expect(html).toContain("1/3 步完成");
    expect(html).toContain('src="/brand/models/codex.svg"');
    expect(html).toContain('class="team-node-role">实现解析器');
    expect(html).toContain('data-status="queued"');
    expect(html).toContain('份改动就绪');
    expect(html).toContain("1. Codex CLI · 实现解析器");
    expect(html).toContain("2. Codex CLI · 补充单元测试");
    expect(html).toContain("合并与验证");
    expect(html).not.toContain("等待前置模型");
    expect(html).toContain("codex-node-copy-btn");
    expect(html).toContain("自动验证通过 · 1/1");
    expect(html).not.toContain("verifyCommands");
  });

  it("collapses long user messages behind a native ghost button and keeps short ones open", () => {
    expect(shouldCollapseUserMessage("a".repeat(640))).toBe(false);
    expect(shouldCollapseUserMessage("a".repeat(641))).toBe(true);
    expect(shouldCollapseUserMessage(Array.from({ length: 14 }, () => "x").join("\n"))).toBe(false);
    expect(shouldCollapseUserMessage(Array.from({ length: 15 }, () => "x").join("\n"))).toBe(true);
    expect(buildUserMessagePreview("short")).toBe("short…");

    const longBody = Array.from(
      { length: 18 },
      (_, index) => `日志第 ${index + 1} 行：检查验证命令输出并修复问题`
    ).join("\n");
    const task = makeConversationTask({ body: longBody });
    const zhHtml = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="zh"
        onRetry={() => {}}
        scope="test"
        selectedRuns={[]}
        selectedTask={task}
      >
        {null}
      </TaskConversation>
    );
    expect(zhHtml).toContain('data-collapsed="true"');
    expect(zhHtml).toContain("展开完整内容");
    expect(zhHtml).toContain('aria-expanded="false"');
    expect(zhHtml).toContain("日志第 1 行");
    expect(zhHtml).not.toContain("日志第 18 行");
    expect(zhHtml).toContain("已折叠长消息");
    expect(zhHtml).toMatch(/forge-btn--ghost/);
    expect(zhHtml).toMatch(/forge-btn--xs/);

    const enHtml = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="en"
        onRetry={() => {}}
        scope="test"
        selectedRuns={[]}
        selectedTask={makeConversationTask({ body: "b".repeat(700) })}
      >
        {null}
      </TaskConversation>
    );
    expect(enHtml).toContain("Show full message");
    expect(enHtml).toContain("Long message folded");

    const shortHtml = renderToStaticMarkup(
      <TaskConversation
        isBusy={false}
        locale="zh"
        onRetry={() => {}}
        scope="test"
        selectedRuns={[]}
        selectedTask={makeConversationTask({ body: "短消息" })}
      >
        {null}
      </TaskConversation>
    );
    expect(shortHtml).not.toContain("展开完整内容");
    expect(shortHtml).not.toContain('data-collapsed="true"');
  });
});

describe("filterVisibleTrace", () => {
  it("drops internal usage and resume ledger entries while keeping operational steps", () => {
    const trace: NodeRunTraceItem[] = [
      { id: "usage", kind: "status", title: "Tokens · ↑ 10", status: "succeeded" },
      { id: "execute:usage", kind: "status", title: "Tokens · ↑ 20", status: "succeeded" },
      { id: "resumed", kind: "status", title: "Resumed session", status: "succeeded" },
      { id: "c1", kind: "command", title: "Shell: pnpm test", status: "succeeded" }
    ];
    expect(filterVisibleTrace(trace).map((item) => item.id)).toEqual(["c1"]);
    expect(filterVisibleTrace([])).toEqual([]);
    expect(filterVisibleTrace(null)).toEqual([]);
  });

  it("omits internal ledger entries from ExecutionTraceSection and AutomationTraceBlock", () => {
    const hiddenTrace: NodeRunTraceItem[] = [
      { id: "usage", kind: "status", title: "Tokens · ↑ 10", status: "succeeded", usage: { total: 10 } },
      { id: "execute:usage", kind: "status", title: "Tokens · ↑ 20", status: "succeeded" },
      { id: "resumed", kind: "status", title: "Resumed", status: "succeeded" }
    ];
    expect(
      renderToStaticMarkup(
        <ExecutionTraceSection isRunning={false} isZh trace={hiddenTrace} />
      )
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <AutomationTraceBlock locale="zh" running={false} trace={hiddenTrace} />
      )
    ).toBe("");
  });

  it("keeps live automation output visible when running trace contains only ledger entries", () => {
    const html = renderToStaticMarkup(
      <AutomationTraceBlock
        liveOutput="streaming output"
        locale="zh"
        running
        trace={[{ id: "usage", kind: "status", title: "Tokens", status: "succeeded" }]}
      />
    );
    expect(html).toContain("streaming output");
    expect(html).not.toContain("已记录 0 个步骤");
  });

  it("excludes ledger entries from the ExecutionTraceSection step count", () => {
    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning={false}
        isZh
        trace={[
          { id: "c1", kind: "command", title: "Shell: pnpm test", status: "succeeded" },
          { id: "usage", kind: "status", title: "Tokens · ↑ 10", status: "succeeded", usage: { total: 10 } },
          { id: "resumed", kind: "status", title: "Resumed", status: "succeeded" }
        ]}
      />
    );
    expect(html).toContain("已执行 1 个步骤");
    expect(html).not.toContain("Tokens");
    expect(html).not.toContain("Resumed");
  });
});

describe("traceTitle shell command cleanup", () => {
  it("unwraps shell wrapper prefixes and outer quotes for command titles only", () => {
    expect(
      traceTitle(
        { id: "c1", kind: "command", title: "Shell: /bin/zsh -lc 'git status'", status: "succeeded" },
        true
      )
    ).toBe("Shell: git status");
    expect(
      traceTitle(
        { id: "c2", kind: "command", title: 'Shell: /bin/bash -c "pnpm test"', status: "succeeded" },
        false
      )
    ).toBe("Shell: pnpm test");
    expect(
      traceTitle(
        { id: "c3", kind: "command", title: "Shell: pnpm test", status: "succeeded" },
        true
      )
    ).toBe("Shell: pnpm test");
    expect(
      traceTitle(
        {
          id: "t1",
          kind: "tool_call",
          title: "Shell: /bin/zsh -lc 'git status'",
          status: "succeeded"
        },
        true
      )
    ).toBe("Shell: /bin/zsh -lc 'git status'");
  });

  it("renders compact duration for completed operation rows only", () => {
    const html = renderToStaticMarkup(
      <ExecutionTraceSection
        isRunning={false}
        isZh
        trace={[
          {
            id: "c1",
            kind: "command",
            title: "Shell: /bin/zsh -lc 'pnpm test'",
            status: "succeeded",
            startedAt: "2026-01-01T00:00:00.000Z",
            finishedAt: "2026-01-01T00:00:01.250Z"
          },
          {
            id: "c2",
            kind: "command",
            title: "Shell: pnpm lint",
            status: "running",
            startedAt: "2026-01-01T00:00:02.000Z"
          }
        ]}
      />
    );
    expect(html).toContain('<span class="codex-trace-op-verb">Shell: </span><span class="codex-trace-op-arg">pnpm test</span>');
    expect(html).toContain('class="codex-trace-op-duration"');
    expect(html).toContain("1.3s");
    expect(html.match(/codex-trace-op-duration/g)).toHaveLength(1);
  });
});

describe("VerificationOutputSection", () => {
  it("renders structured passing verification collapsed with clean logs and total duration", () => {
    const output = JSON.stringify({
      verifyCommands: [
        { command: "pnpm lint", passed: true, exitCode: 0, durationMs: 420, stdout: "lint ok", stderr: "" },
        { command: "pnpm test", passed: true, exitCode: 0, durationMs: 1800, stdout: "Tests passed", stderr: "" },
        { command: "pnpm build", passed: true, exitCode: 0, durationMs: 300, stdout: "", stderr: "" }
      ],
      evaluation: { passed: true, summary: "All criteria met", failedCriteria: [], feedback: "" }
    });
    const html = renderToStaticMarkup(
      <VerificationOutputSection isZh verificationOutput={output} />
    );
    expect(html).toContain("自动验证通过 · 3/3");
    expect(html).toContain("总耗时 2.5s");
    expect(html).not.toMatch(/data-testid="verification-output"[^>]*open/);
    expect(html).toContain('<code class="codex-verify-command-text">pnpm test</code>');
    expect(html).toContain("1.8s");
    expect(html).toContain("exit 0");
    expect(html).toContain("Tests passed");
    expect(html).toContain("All criteria met");
    expect(html).not.toContain("verifyCommands");
  });

  it("renders structured failures expanded with ANSI-cleaned logs and evaluation details", () => {
    const output = JSON.stringify({
      attempt: 2,
      verifyCommands: [
        { command: "pnpm lint", passed: true, exitCode: 0, durationMs: 120, stdout: "ok", stderr: "" },
        {
          command: "pnpm test",
          passed: false,
          exitCode: 1,
          durationMs: 950,
          stdout: "\u001b[1m1 failed\u001b[0m",
          stderr: "\u001b[31mFAIL\u001b[0m src/app.test.ts"
        },
        {
          command: "pnpm build",
          passed: true,
          exitCode: 0,
          durationMs: 0,
          stdout: "",
          stderr: "\u001b[33m\u001b[0m"
        }
      ],
      evaluation: {
        passed: false,
        summary: "Tests failed",
        failedCriteria: ["All tests pass"],
        feedback: "\u001b[31mFix the failing test\u001b[0m"
      }
    });
    const html = renderToStaticMarkup(
      <VerificationOutputSection isZh verificationOutput={output} />
    );
    expect(html).toMatch(/data-testid="verification-output"[^>]*open/);
    expect(html).toContain("自动验证未通过 · 1/3 失败");
    expect(html).toContain("总耗时 1.1s");
    expect(html).toContain("✕");
    expect(html).toContain("✓");
    expect(html).toContain("exit 1");
    expect(html).toContain("1 failed");
    expect(html).toContain("FAIL src/app.test.ts");
    expect(html).not.toContain("\u001b");
    expect(html).toContain("Tests failed");
    expect(html).toContain("All tests pass");
    expect(html).toContain("Fix the failing test");
    expect(html.match(/data-stream="stderr"/g)).toHaveLength(1);
  });

  it("defaults to expanded when evaluation fails even if every command passed", () => {
    const output = JSON.stringify({
      verifyCommands: [{ command: "pnpm test", passed: true, exitCode: 0, durationMs: 300 }],
      evaluation: {
        passed: false,
        summary: "Missing edge case coverage",
        failedCriteria: ["Edge cases covered"],
        feedback: "Add a regression test"
      }
    });
    const html = renderToStaticMarkup(
      <VerificationOutputSection isZh verificationOutput={output} />
    );
    expect(html).toMatch(/data-testid="verification-output"[^>]*open/);
    expect(html).toContain("自动验证未通过 · 评审未通过");
    expect(html).toContain("Missing edge case coverage");
    expect(html).toContain("Edge cases covered");
    expect(html).toContain("Add a regression test");
  });

  it("supports English labels and falls back to a collapsed ANSI-cleaned pre for plain text", () => {
    const passed = JSON.stringify({
      verifyCommands: [{ command: "pnpm test", passed: true, exitCode: 0, durationMs: 200 }],
      evaluation: null
    });
    const english = renderToStaticMarkup(
      <VerificationOutputSection isZh={false} verificationOutput={passed} />
    );
    expect(english).toContain("Verification passed · 1/1");
    expect(english).toContain("200ms total");

    const raw = "\u001b[32m$ pnpm test\u001b[0m\n\u001b[31mFAIL\u001b[0m";
    const plain = renderToStaticMarkup(
      <VerificationOutputSection isZh verificationOutput={raw} />
    );
    expect(plain).toContain('<pre class="codex-verify-plain">');
    expect(plain).toContain("$ pnpm test");
    expect(plain).toContain("FAIL");
    expect(plain).not.toContain("\u001b");
    expect(plain).not.toMatch(/data-testid="verification-output"[^>]*open/);
    expect(stripAnsiText("\u001b[31mred\u001b[0m")).toBe("red");

    const malformed = renderToStaticMarkup(
      <VerificationOutputSection isZh verificationOutput='{"verifyCommands": [broken' />
    );
    expect(malformed).toContain("codex-verify-plain");
    expect(
      renderToStaticMarkup(<VerificationOutputSection isZh verificationOutput="   " />)
    ).toBe("");
    expect(
      renderToStaticMarkup(<VerificationOutputSection isZh verificationOutput={null} />)
    ).toBe("");
  });
});
