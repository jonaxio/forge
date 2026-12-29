import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AutomationRunStep } from "@forge/sdk";
import { AutomationStepsBlock, formatCollaborationBadge } from "./AutomationStageView";

describe("AutomationStepsBlock", () => {
  it("formats collaboration badges in Chinese and English", () => {
    expect(formatCollaborationBadge("single", 1, true)).toBe("");
    expect(formatCollaborationBadge("parallel", 2, true)).toBe("并行协作 · 2 个 Agent");
    expect(formatCollaborationBadge("sequential", 3, false)).toBe("Handoff · 3 agents");
    expect(formatCollaborationBadge("smart", 2, true)).toBe("智能分配 · 2 个 Agent");
  });

  it.each(["zh", "en"] as const)("renders running and completed multi-agent steps in %s", (locale) => {
    const steps: AutomationRunStep[] = [
      {
        id: "plan",
        label: "Claude Code",
        executor: "Local CLI · Claude Code",
        duty: "plan",
        role: "Scope risks",
        status: "succeeded",
        startedAt: "2026-12-30T01:00:00.000Z",
        finishedAt: "2026-12-30T01:00:12.000Z",
        output: "Plan summary"
      },
      {
        id: "execute",
        label: "Codex CLI",
        executor: "Local CLI · Codex CLI",
        duty: "execute",
        status: "running",
        startedAt: "2026-12-30T01:00:12.000Z",
        liveOutput: "Running tests..."
      }
    ];
    const html = renderToStaticMarkup(
      <AutomationStepsBlock locale={locale} nowMs={Date.parse("2026-12-30T01:00:25.000Z")} steps={steps} />
    );
    expect(html).toContain("Claude Code");
    expect(html).toContain("Codex CLI");
    expect(html).toContain("Scope risks");
    expect(html).toContain("Plan summary");
    expect(html).toContain("Running tests...");
    expect(html).toContain(locale === "zh" ? "规划" : "Plan");
    expect(html).toContain(locale === "zh" ? "执行" : "Execute");
  });
});
