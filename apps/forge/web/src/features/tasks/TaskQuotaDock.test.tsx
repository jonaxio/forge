import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { groupConfiguredCliTools, TaskQuotaDock } from "./TaskQuotaDock";
import { resolveQuickSelectStrategy } from "./TaskModeWorkspace";
import type { ModelChoice } from "./task-models";

const codexChoice: ModelChoice = {
  id: "model-config:mc_codex",
  modelConfigId: "mc_codex",
  label: "Codex CLI",
  sublabel: "Local CLI",
  executorType: "local-cli",
  localCliPreset: "codex",
  ready: true
};

const agyChoice: ModelChoice = {
  id: "model-config:mc_agy",
  modelConfigId: "mc_agy",
  label: "Antigravity CLI",
  sublabel: "Local CLI",
  executorType: "local-cli",
  localCliPreset: "agy",
  ready: true
};

const geminiChoice: ModelChoice = {
  id: "model-config:mc_gemini",
  modelConfigId: "mc_gemini",
  label: "Gemini CLI",
  sublabel: "Local CLI",
  executorType: "local-cli",
  localCliPreset: "gemini",
  ready: true
};

describe("TaskQuotaDock", () => {
  it("renders nothing when fewer than two configured CLIs exist and no quota data is present", () => {
    const html = renderToStaticMarkup(
      <TaskQuotaDock
        isZh
        modelChoices={[codexChoice]}
        selectedModelIds={[codexChoice.id]}
        onQuickSelect={vi.fn()}
      />
    );
    expect(html).toBe("");
  });

  it("renders configured local CLIs with quota meters and active state", () => {
    const html = renderToStaticMarkup(
      <TaskQuotaDock
        isZh
        modelChoices={[codexChoice, agyChoice]}
        selectedModelIds={[codexChoice.id]}
        quotas={{
          codex: {
            presetId: "codex",
            planType: "pro",
            windows: [{ windowDurationMins: 10080, usedPercent: 2, remainingPercent: 98, resetsAt: null }],
            credits: null,
            fetchedAt: "2026-12-26T00:00:00.000Z"
          },
          agy: {
            presetId: "agy",
            planType: null,
            windows: [
              { group: "Gemini Models", windowDurationMins: 300, usedPercent: 18, remainingPercent: 82, resetsAt: null },
              { group: "Claude and GPT models", windowDurationMins: 300, usedPercent: 0, remainingPercent: 100, resetsAt: null }
            ],
            credits: null,
            fetchedAt: "2026-12-26T00:00:00.000Z"
          }
        }}
        onQuickSelect={vi.fn()}
        onRefresh={vi.fn()}
      />
    );

    expect(html).toContain("sidebar-cli-dock");
    expect(html).toContain("Codex CLI");
    expect(html).toContain("Antigravity CLI");
    expect(html).toContain("98%");
    expect(html).toContain("82%");
    expect(html).toContain("Gemini");
    expect(html).toContain("Claude/GPT");
    expect(html).toContain('aria-pressed="true"');
  });

  it("coalesces multiple effort or model profiles of the same CLI into a single local tool entry", () => {
    const traeBase: ModelChoice = {
      id: "model-config:mc_trae",
      modelConfigId: "mc_trae",
      label: "TRAE CLI",
      sublabel: "Local CLI",
      executorType: "local-cli",
      localCliPreset: "trae",
      ready: true
    };
    const traeHigh: ModelChoice = {
      id: "model-config:mc_trae_high",
      modelConfigId: "mc_trae_high",
      label: "TRAE CLI · high",
      sublabel: "Local CLI",
      executorType: "local-cli",
      localCliPreset: "trae",
      isDefault: true,
      ready: true
    };
    const traeMedium: ModelChoice = {
      id: "model-config:mc_trae_medium",
      modelConfigId: "mc_trae_medium",
      label: "TRAE CLI · medium",
      sublabel: "Local CLI",
      executorType: "local-cli",
      localCliPreset: "trae",
      ready: true
    };

    // Multiple profiles of a single non-quota CLI still count as 1 tool, so dock stays hidden
    expect(
      renderToStaticMarkup(
        <TaskQuotaDock
          isZh
          modelChoices={[traeBase, traeHigh, traeMedium]}
          selectedModelIds={[traeHigh.id]}
          onQuickSelect={vi.fn()}
        />
      )
    ).toBe("");

    // When paired with other CLIs, TRAE appears once with canonical tool name
    const html = renderToStaticMarkup(
      <TaskQuotaDock
        isZh
        modelChoices={[codexChoice, traeBase, traeHigh, traeMedium]}
        selectedModelIds={[traeMedium.id]}
        onQuickSelect={vi.fn()}
      />
    );
    expect(html.match(/data-testid="sidebar-cli-trae"/g)).toHaveLength(1);
    expect(html).toContain(">TRAE CLI<");
    expect(html).not.toContain(">TRAE CLI · high<");
    expect(html).not.toContain(">TRAE CLI · medium<");
    expect(html).toContain("TRAE CLI · TRAE CLI · medium · 点击一键切换为当前执行工具");

    // Inactive group targets the default/base choice; active group preserves the selected variant
    const inactiveGroups = groupConfiguredCliTools(
      [codexChoice, traeBase, traeHigh, traeMedium],
      [codexChoice.id]
    );
    const inactiveTrae = inactiveGroups.find((tool) => tool.preset === "trae");
    expect(inactiveTrae?.activeChoice).toBeNull();
    expect(inactiveTrae?.targetChoice.id).toBe(traeHigh.id);

    const activeGroups = groupConfiguredCliTools(
      [codexChoice, traeBase, traeHigh, traeMedium],
      [traeMedium.id]
    );
    const activeTrae = activeGroups.find((tool) => tool.preset === "trae");
    expect(activeTrae?.activeChoice?.id).toBe(traeMedium.id);
    expect(activeTrae?.targetChoice.id).toBe(traeMedium.id);
  });

  it("keeps distinct custom CLI executables separate while merging effort profiles of the same custom binary", () => {
    const customAHigh: ModelChoice = {
      id: "model-config:mc_a_high",
      modelConfigId: "mc_a_high",
      label: "MyRunner · high",
      sublabel: "my-runner",
      executorType: "local-cli",
      localCliPreset: "custom",
      localCliCommandOverride: "/usr/local/bin/my-runner --effort high",
      ready: true
    };
    const customAMedium: ModelChoice = {
      id: "model-config:mc_a_med",
      modelConfigId: "mc_a_med",
      label: "MyRunner · medium",
      sublabel: "my-runner",
      executorType: "local-cli",
      localCliPreset: "custom",
      localCliCommandOverride: "/usr/local/bin/my-runner --effort medium",
      ready: true
    };
    const customB: ModelChoice = {
      id: "model-config:mc_b",
      modelConfigId: "mc_b",
      label: "OtherTool",
      sublabel: "other-tool",
      executorType: "local-cli",
      localCliPreset: "custom",
      localCliCommandOverride: "/usr/local/bin/other-tool run",
      ready: true
    };

    const tools = groupConfiguredCliTools([customAHigh, customAMedium, customB], [customAMedium.id]);
    expect(tools.map((tool) => tool.label)).toEqual(["MyRunner", "OtherTool"]);
    expect(tools[0]?.activeChoice?.id).toBe(customAMedium.id);
    expect(tools[1]?.activeChoice).toBeNull();
  });

  it("reconciles incompatible read-only or pair strategies when quick-selecting a CLI", () => {
    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "analysis",
        defaultStrategy: "quick",
        choice: agyChoice,
        promptText: ""
      })
    ).toBe("analysis");

    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "analysis",
        defaultStrategy: "quick",
        choice: geminiChoice,
        promptText: ""
      })
    ).toBe("quick");

    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "plan",
        defaultStrategy: "analysis",
        choice: geminiChoice,
        promptText: ""
      })
    ).toBe("quick");

    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "analysis",
        defaultStrategy: "loop",
        choice: geminiChoice,
        promptText: "修复登录按钮点击无响应"
      })
    ).toBe("loop");

    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "analysis",
        defaultStrategy: "quick",
        choice: geminiChoice,
        promptText: "只读审查当前 Git 工作区未提交的改动"
      })
    ).toBe("analysis");

    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "analysis",
        defaultStrategy: "quick",
        choice: codexChoice,
        promptText: ""
      })
    ).toBe("analysis");

    expect(
      resolveQuickSelectStrategy({
        currentStrategy: "pair",
        defaultStrategy: "quick",
        choice: codexChoice,
        promptText: ""
      })
    ).toBe("quick");
  });
});
