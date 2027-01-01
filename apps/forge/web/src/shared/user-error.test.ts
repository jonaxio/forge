import { describe, expect, it } from "vitest";
import type { AutomationRun } from "@forge/sdk";
import {
  formatAutomationRunSummary,
  formatFailedAutomationHint,
  formatFailedAutomationSummary,
  formatLegacyPeerWarning,
  isRestartInterruptedAutomationRun,
  isRestartInterruptedError,
  userError
} from "./user-error";

describe("userError", () => {
  it.each([
    ['Workflow Node "execute" timed out after 600s without progress (exhausted 0 retries)', "600 秒没有新进展", "no progress for 600s"],
    ["Workflow duration budget exceeded (3600s) (exhausted 0 retries)", "3600 秒的总时长上限", "3600s total time limit"],
    ['Workflow Node "step-1" timed out after 600s (exhausted 0 retries)', "自动重试 0 次", "600s time limit"],
    ['Local CLI "dsh" timed out after 600s', "检查已有改动", "Check existing changes"],
    ['Local CLI "Codex CLI" timed out after 1800s', "继续对话", "continue the conversation"],
    ["Model request timed out after 300s.", "300 秒的执行上限", "300s time limit"],
    ["Failed to start Local CLI. Check installation and PATH.", "未能启动本地 CLI", "installed and available in PATH"],
    ["Local CLI hit a rate limit or quota limit. Check plan quota or switch models.", "配额或速率限制", "rate or quota limit"],
    ["Local CLI authentication failed. Sign in again or check credentials.", "登录或鉴权失效", "Sign in again"],
    ["Local CLI permission denied. Check workspace and tool permissions.", "权限不足", "workspace or tool permissions"],
    ["Automation workspace is unavailable. Check the directory and access permissions.", "无法进入项目目录", "access permissions"],
    ["Local CLI network connection failed. Check network or proxy settings.", "网络连接异常", "network or proxy settings"],
    ["Local CLI exited with an error. Expand error details to inspect the failure.", "查看错误详情", "View error details"],
    ["Automation reported: VPN disconnected", "巡检主动中止：VPN disconnected", "Automation stopped: VPN disconnected"],
    ['Conflicting local changes: "src/界面.tsx"', "src/界面.tsx", "src/界面.tsx"],
    ["Run again to verify this version.", "验证后再应用", "before applying"],
    ["Image input requires Codex CLI, Claude Code or a vision-capable API model.", "图片已保存", "saved image"],
    ["Choose a Local CLI with read-only support and a project workspace", "支持只读的本地 CLI", "read-only support"],
    ["Select a Local CLI with read-only support or a Model API.", "支持只读的本地 CLI 或模型 API", "read-only support or a Model API"],
    ["Failed to fetch", "确认操作结果", "confirm the result"],
    ["Project already exists: TEST-测试项目", "换一个名称", "different Project name"],
    ["Task not found", "刷新任务列表", "Refresh the Task list"],
    ["Code changed since verification. Run again before acceptance.", "重新验证", "Run verification"],
    ["Project workspace directory is not a Git repository", "仓库根目录", "root of a Git repository"],
    ['Project directory in use by "部署任务". Wait or choose an isolated worktree.', "部署任务", 'in use by "部署任务"'],
    ["Project directory in use. Wait or choose an isolated worktree.", "另一个任务占用", "another task"],
    ["Wait for execution to finish.", "等待当前执行完成", "Wait for execution to finish"],
    ["Forge restarted during execution. Review the workspace and retry.", "Forge 服务在执行期间重启", "Forge restarted during execution"],
    ["Forge restarted while planning. Review the requirement and restart Auto-Loop.", "Forge 服务在规划期间重启", "Forge restarted while planning"],
    ["Server stopped during execution. Check before retrying.", "Forge 服务在执行期间重启", "Forge restarted during execution"]
  ])("gives localized next steps for %s", (message, zh, en) => {
    expect(userError(new Error(message), "zh")).toContain(zh);
    expect(userError(message, "en")).toContain(en);
  });

  it("keeps specific diagnostics and uses the action fallback for empty or generic errors", () => {
    const fallback = "创建任务失败";
    const detail = "git: path not found: src/main.ts";
    expect(userError(new Error(detail), "zh", fallback)).toBe(detail);
    expect(userError({}, "zh", fallback)).toBe(fallback);
    expect(userError(new Error("Direct task creation failed"), "zh", fallback)).toBe(fallback);
  });

  it("explains legacy 10-minute background timeouts, session recovery hints, and outdated peer warnings", () => {
    const legacyTimeoutRun: AutomationRun = {
      id: "run-4",
      automationId: "auto-1",
      startedAt: "2026-12-27T11:12:23.759Z",
      finishedAt: "2026-12-27T11:22:43.392Z",
      status: "failed",
      unread: true,
      result: {
        summary: "Local CLI failed. Check login, tools and workspace access.",
        findings: [],
        mode: "execute",
        executor: "Local CLI · Codex CLI"
      }
    };
    expect(formatFailedAutomationSummary(legacyTimeoutRun, "zh")).toContain("满 10 分钟");
    expect(formatFailedAutomationSummary(legacyTimeoutRun, "en")).toContain("10-minute timeout");

    const resumableFailedRun: AutomationRun = {
      ...legacyTimeoutRun,
      result: {
        ...legacyTimeoutRun.result,
        summary: 'Local CLI "Codex CLI" timed out after 1800s',
        sessionId: "sess-1"
      }
    };
    expect(formatFailedAutomationHint(resumableFailedRun, true)).toContain("继续对话");
    expect(formatFailedAutomationHint(resumableFailedRun, false)).toContain("Continue conversation");
    expect(formatFailedAutomationHint({
      ...resumableFailedRun, status: "partial",
      result: { ...resumableFailedRun.result, codexSandbox: "danger-full-access" }
    }, true)).toContain("工作区只写沙箱下安全续接上下文");
    expect(
      userError("Server stopped during execution. Preserved progress before restart:\n\n- Fixed bug abc123", "zh")
    ).toContain("Forge 服务在执行期间重启，已保留中断前的部分进度");
    expect(
      userError("Server stopped during execution. Preserved progress before restart:\n\n- Fixed bug abc123", "zh")
    ).toContain("Fixed bug abc123");

    const legacyRestartRun: AutomationRun = {
      ...legacyTimeoutRun,
      id: "6",
      result: {
        summary: "Local CLI exited with an error. Expand error details to inspect the failure.",
        findings: [],
        mode: "execute",
        executor: "Local CLI · Antigravity CLI",
        sessionId: "23865506-fb36-4644-88d5-dcd16fe57693",
        errorDetail:
          "Antigravity did not return a successful result.\n\nroot agent idle; waiting for 2 background task(s) to finish\nerror: interrupted"
      }
    };
    expect(isRestartInterruptedAutomationRun(legacyRestartRun)).toBe(true);
    expect(formatAutomationRunSummary(legacyRestartRun, "zh")).toContain("Forge 服务在执行期间重启");
    expect(formatAutomationRunSummary(legacyRestartRun, "zh")).toContain("继续对话");
    expect(formatAutomationRunSummary(legacyRestartRun, "en")).toContain("Forge restarted during execution");

    const flaggedRestartPartialRun: AutomationRun = {
      ...legacyTimeoutRun,
      status: "partial",
      result: {
        summary: "Server stopped during execution. Preserved progress before restart:\n\nCompleted step 1",
        findings: [],
        mode: "execute",
        interruptedByRestart: true
      }
    };
    expect(isRestartInterruptedAutomationRun(flaggedRestartPartialRun)).toBe(true);
    expect(formatAutomationRunSummary(flaggedRestartPartialRun, "zh")).toContain("已保留中断前的部分进度");
    expect(isRestartInterruptedError("Forge restarted during execution. Review the workspace and retry.")).toBe(true);
    expect(isRestartInterruptedError("Local CLI failed.")).toBe(false);

    expect(
      formatLegacyPeerWarning([{ port: 18666, revision: null, legacySchedulerRisk: true }], true)
    ).toContain(":18666");
    expect(
      formatLegacyPeerWarning([{ port: 18666, revision: "d93bb8f70d", legacySchedulerRisk: false }], true)
    ).toBe("");
  });
});
