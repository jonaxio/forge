import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AutomationRun } from "@forge/sdk";
import {
  automationRunOutcome,
  AutomationRunNextSteps,
  AutomationRunWarnings,
  shouldFetchAutomationRunDetail
} from "./AutomationStageView";

function makeRun(
  status: AutomationRun["status"],
  result: Partial<AutomationRun["result"]> = {}
): AutomationRun {
  return {
    id: "5",
    automationId: "auto-1",
    startedAt: "2026-12-31T12:39:45.820Z",
    finishedAt: status === "running" ? null : "2026-12-31T13:30:38.873Z",
    status,
    unread: false,
    result: {
      summary: "Run summary",
      findings: [],
      mode: "execute",
      ...result
    }
  };
}

describe("automationRunOutcome", () => {
  const run = makeRun("failed", { taskId: "continued", interruptedByRestart: true });

  it.each([
    ["running", "后续任务执行中", "info"],
    ["pending_acceptance", "后续任务待确认", "warning"],
    ["completed", "后续任务已完成", "success"]
  ] as const)("reflects a %s follow-up without changing the original result", (status, label, tone) => {
    const outcome = automationRunOutcome(run, new Map([["continued", status]]), "zh");
    expect(outcome).toMatchObject({
      label, tone, original: "原执行 · 失败", pulse: status === "running",
      incomplete: status !== "completed", showNextSteps: false
    });
    expect(run.status).toBe("failed");
  });

  it("keeps retry guidance until the linked task progresses and ignores finding-only tasks", () => {
    for (const tasks of [new Map([["other", "completed"]] as const), new Map([["continued", "failed"]] as const)]) {
      expect(automationRunOutcome(run, tasks, "en")).toMatchObject({
        label: "Failed", tone: "danger", incomplete: true, showNextSteps: true
      });
    }
    const findingOnly = makeRun("partial", {
      findings: [{ key: "f", title: "Finding", action: "Review", targetId: "continued" }]
    });
    expect(automationRunOutcome(findingOnly, new Map([["continued", "completed"]]), "en").incomplete).toBe(true);
  });
});

describe("AutomationRunNextSteps", () => {
  it("omits guidance for running and succeeded runs", () => {
    for (const status of ["running", "succeeded"] as const) {
      const html = renderToStaticMarkup(
        <AutomationRunNextSteps
          busy={false}
          continuing={false}
          locale="zh"
          onContinue={vi.fn()}
          onEdit={vi.fn()}
          onRetry={vi.fn()}
          run={makeRun(status)}
          running={status === "running"}
        />
      );
      expect(html).toBe("");
    }
  });

  it.each(["zh", "en"] as const)(
    "guides partial runs clearly toward continuing or retrying in %s",
    (locale) => {
      const html = renderToStaticMarkup(
        <AutomationRunNextSteps
          busy={false}
          continuing={false}
          locale={locale}
          onContinue={vi.fn()}
          onEdit={vi.fn()}
          onRetry={vi.fn()}
          run={makeRun("partial", {
            sessionId: "sess-1",
            protectedViolationFiles: Array.from({ length: 27 }, (_, i) => `file-${i}.ts`)
          })}
          running={false}
        />
      );
      expect(html).toContain('data-testid="automation-next-steps"');
      expect(html).toContain(locale === "zh" ? "本轮已结束，尚有未闭环项" : "Run finished with remaining items");
      expect(html).toContain(locale === "zh" ? "继续对话" : "Continue conversation");
      expect(html).toContain(locale === "zh" ? "重新运行" : "Retry");
      expect(html).toContain("27");
      expect(html).toContain("forge-btn--ember");
    }
  );

  it("shows Edit settings alongside Retry and Continue for blocked runs", () => {
    const html = renderToStaticMarkup(
      <AutomationRunNextSteps
        busy={false}
        continuing={false}
        locale="zh"
        onContinue={vi.fn()}
        onEdit={vi.fn()}
        onRetry={vi.fn()}
        run={makeRun("blocked")}
        running={false}
      />
    );
    expect(html).toContain("本轮因环境或权限受阻，已停止");
    expect(html).toContain("重新运行");
    expect(html).toContain("编辑配置");
    expect(html).toContain("继续对话");
  });

  it("keeps Retry visible but disabled with explanation while another run is in progress", () => {
    const html = renderToStaticMarkup(
      <AutomationRunNextSteps
        busy={false}
        continuing={false}
        locale="zh"
        onContinue={vi.fn()}
        onEdit={vi.fn()}
        onRetry={vi.fn()}
        run={makeRun("failed")}
        running={true}
      />
    );
    expect(html).toContain("当前已有新一轮正在运行中");
    expect(html).toContain("disabled");
    expect(html).toContain("重新运行");
    expect(html).toContain("继续对话");
  });

  it.each(["zh", "en"] as const)(
    "uses calm restart-interrupted messaging and promotes Continue conversation when a session was saved in %s",
    (locale) => {
      const html = renderToStaticMarkup(
        <AutomationRunNextSteps
          busy={false}
          continuing={false}
          locale={locale}
          onContinue={vi.fn()}
          onEdit={vi.fn()}
          onRetry={vi.fn()}
          run={makeRun("failed", {
            interruptedByRestart: true,
            sessionId: "sess-restart-1",
            summary: "Server stopped during execution. Check before retrying."
          })}
          running={false}
        />
      );
      expect(html).toContain("is-warning");
      expect(html).toContain(locale === "zh" ? "服务重启导致本轮中断" : "Run interrupted by Forge restart");
      expect(html).toContain("forge-btn--ember");
      expect(html).toContain(locale === "zh" ? "继续对话" : "Continue conversation");
    }
  );
});

describe("AutomationRunWarnings", () => {
  it("collapses large protected dirty file lists behind a disclosure instead of flooding the header", () => {
    const files = Array.from({ length: 27 }, (_, i) => `docs/file-${i}.md`);
    const html = renderToStaticMarkup(
      <AutomationRunWarnings
        locale="zh"
        run={makeRun("partial", { protectedViolationFiles: files })}
      />
    );
    expect(html).toContain("检测到 27 个原本未提交的文件在运行期间发生改动");
    expect(html).toContain("查看涉及的 27 个文件");
    expect(html).toContain("<details");
    expect(html).toContain("docs/file-0.md");
    expect(html).toContain("docs/file-26.md");
  });

  it("renders small protected file lists inline and shows worktree notice when present", () => {
    const html = renderToStaticMarkup(
      <AutomationRunWarnings
        locale="en"
        run={makeRun("partial", {
          worktreePath: "/tmp/forge-wt-1",
          protectedViolationFiles: ["a.ts", "b.ts"]
        })}
      />
    );
    expect(html).toContain("/tmp/forge-wt-1");
    expect(html).toContain("2 pre-existing uncommitted files changed during this run");
    expect(html).not.toContain("<details");
    expect(html).toContain("a.ts");
    expect(html).toContain("b.ts");
  });
});

describe("shouldFetchAutomationRunDetail", () => {
  it("fetches only when trace detail is needed and avoids redundant fetches for completed cached runs", () => {
    expect(
      shouldFetchAutomationRunDetail({
        activeSummaryId: "",
        activeSummaryStatus: "running",
        activeNeedsTrace: true
      })
    ).toBe(false);

    expect(
      shouldFetchAutomationRunDetail({
        activeSummaryId: "5",
        activeSummaryStatus: "running",
        activeNeedsTrace: true,
        cachedDetail: makeRun("running")
      })
    ).toBe(true);

    expect(
      shouldFetchAutomationRunDetail({
        activeSummaryId: "5",
        activeSummaryStatus: "succeeded",
        activeNeedsTrace: true,
        cachedDetail: makeRun("running")
      })
    ).toBe(true);

    expect(
      shouldFetchAutomationRunDetail({
        activeSummaryId: "5",
        activeSummaryStatus: "succeeded",
        activeNeedsTrace: true,
        cachedDetail: makeRun("succeeded")
      })
    ).toBe(false);
  });
});
