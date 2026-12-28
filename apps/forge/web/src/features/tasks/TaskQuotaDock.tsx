import { getLocalCliPreset, splitShellArgs } from "@forge/core";
import type { LocalCliPresetId, LocalCliQuota, LocalCliQuotaMap } from "@forge/sdk";
import { ForgeButton, IconButton } from "@forge/ui";
import {
  formatCreditsBalance,
  formatPlanLabel,
  formatQuotaGroupLabel,
  formatQuotaWindowLabel,
  formatResetCountdown,
  groupQuotaWindows
} from "../settings";
import { ModelLogo } from "../../shared/components/ModelLogo";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";
import type { ModelChoice } from "./task-models";

type GroupedCliTool = {
  key: string;
  label: string;
  preset?: LocalCliPresetId;
  brand?: string;
  choices: ModelChoice[];
  activeChoice: ModelChoice | null;
  targetChoice: ModelChoice;
};

function stripEffortSuffix(label: string): string {
  return label.replace(/\s*[·•-]\s*(?:low|medium|high|max|xhigh|低|中|高)$/i, "").trim() || label;
}

function resolveCustomCliKey(choice: ModelChoice): string {
  const override = choice.localCliCommandOverride?.trim();
  if (!override) {
    return `custom:${choice.id}`;
  }
  try {
    const binary = splitShellArgs(override)[0]?.trim();
    return binary ? `custom:${binary}` : `custom:${choice.id}`;
  } catch {
    const binary = override.split(/\s+/)[0]?.trim();
    return binary ? `custom:${binary}` : `custom:${choice.id}`;
  }
}

function matchesChoiceSelection(choice: ModelChoice, selectedId: string, isPreferred: boolean): boolean {
  if (choice.id === selectedId) {
    return true;
  }
  if (choice.localCliPreset && selectedId === `local-cli:${choice.localCliPreset}`) {
    return isPreferred;
  }
  return false;
}

export function groupConfiguredCliTools(
  modelChoices: ModelChoice[],
  selectedModelIds: string[]
): GroupedCliTool[] {
  const configuredClis = modelChoices.filter(
    (choice) => Boolean(choice.modelConfigId) && choice.executorType === "local-cli" && choice.ready
  );
  const buckets = new Map<string, ModelChoice[]>();
  for (const choice of configuredClis) {
    const preset = choice.localCliPreset?.trim() || "custom";
    const key = preset !== "custom" ? `preset:${preset}` : resolveCustomCliKey(choice);
    const existing = buckets.get(key);
    if (existing) {
      existing.push(choice);
    } else {
      buckets.set(key, [choice]);
    }
  }

  return Array.from(buckets.entries(), ([key, choices]) => {
    const rawPreset = choices[0]?.localCliPreset?.trim() || "custom";
    const preset = (rawPreset !== "custom" ? rawPreset : undefined) as LocalCliPresetId | undefined;
    const presetMeta = preset ? getLocalCliPreset(preset) : null;
    const canonicalName = presetMeta?.name;
    const preferredChoice =
      choices.find((item) => item.isDefault) ??
      (canonicalName
        ? choices.find((item) => item.label.trim().toLowerCase() === canonicalName.toLowerCase())
        : undefined) ??
      choices[0]!;
    const label =
      canonicalName ??
      (choices.length > 1 ? stripEffortSuffix(preferredChoice.label) : preferredChoice.label);

    const allSelectedInGroup =
      selectedModelIds.length > 0 &&
      selectedModelIds.every((selectedId) =>
        choices.some((item) => matchesChoiceSelection(item, selectedId, item === preferredChoice))
      );
    const activeChoice = allSelectedInGroup
      ? choices.find((item) =>
          matchesChoiceSelection(item, selectedModelIds[0]!, item === preferredChoice)
        ) ?? preferredChoice
      : null;

    return {
      key,
      label,
      preset,
      brand: preset ?? preferredChoice.localCliPreset ?? preferredChoice.modelProvider,
      choices,
      activeChoice,
      targetChoice: activeChoice ?? preferredChoice
    };
  });
}

function quotaTone(remainingPercent: number): "ok" | "warning" | "danger" {
  if (remainingPercent <= 10) return "danger";
  if (remainingPercent <= 25) return "warning";
  return "ok";
}

function buildQuotaHint(tool: GroupedCliTool, quota: LocalCliQuota | undefined, isZh: boolean): string {
  const switchTip = isZh ? "点击一键切换为当前执行工具" : "Click to switch to this CLI";
  const activeProfile =
    tool.activeChoice && tool.activeChoice.label !== tool.label ? tool.activeChoice.label : null;
  if (!quota || quota.windows.length === 0) {
    return [tool.label, activeProfile, switchTip].filter(Boolean).join(" · ");
  }
  const parts: string[] = [];
  const plan = formatPlanLabel(quota.planType);
  parts.push(plan ? `${tool.label} (${plan})` : tool.label);
  if (activeProfile) {
    parts.push(activeProfile);
  }
  const groups = groupQuotaWindows(quota.windows);
  for (const entry of groups) {
    const groupPrefix = entry.group ? `${formatQuotaGroupLabel(entry.group)} ` : "";
    const windowsText = entry.windows
      .map((win) => {
        const label = formatQuotaWindowLabel(win.windowDurationMins, isZh, true);
        const pct = `${Math.round(win.remainingPercent)}%`;
        const reset = formatResetCountdown(win.resetsAt, isZh, Date.now(), true);
        return reset ? `${label} ${pct} (${reset})` : `${label} ${pct}`;
      })
      .join(" · ");
    parts.push(`${groupPrefix}${windowsText}`);
  }
  const credits = formatCreditsBalance(quota.credits, isZh);
  if (credits) parts.push(credits);
  parts.push(switchTip);
  return parts.join(" · ");
}

function summarizeWindows(quota: LocalCliQuota, isZh: boolean): Array<{
  key: string;
  label: string;
  remaining: number;
  reset: string | null;
}> {
  const groups = groupQuotaWindows(quota.windows);
  const hasGroups = groups.some((entry) => Boolean(entry.group));
  if (hasGroups) {
    return groups.map((entry, idx) => {
      const tightest = entry.windows.reduce((min, win) =>
        win.remainingPercent < min.remainingPercent ? win : min
      );
      return {
        key: `${entry.group ?? "g"}-${idx}`,
        label: formatQuotaGroupLabel(entry.group) || formatQuotaWindowLabel(tightest.windowDurationMins, isZh, true),
        remaining: Math.max(0, Math.min(100, Math.round(tightest.remainingPercent))),
        reset: formatResetCountdown(tightest.resetsAt, isZh, Date.now(), true)
      };
    });
  }
  return quota.windows.slice(0, 2).map((win, idx) => ({
    key: `w-${win.windowDurationMins ?? idx}-${idx}`,
    label: formatQuotaWindowLabel(win.windowDurationMins, isZh, true),
    remaining: Math.max(0, Math.min(100, Math.round(win.remainingPercent))),
    reset: formatResetCountdown(win.resetsAt, isZh, Date.now(), true)
  }));
}

export function TaskQuotaDock({
  modelChoices,
  selectedModelIds,
  quotas,
  refreshing,
  isZh,
  onQuickSelect,
  onRefresh
}: {
  modelChoices: ModelChoice[];
  selectedModelIds: string[];
  quotas?: LocalCliQuotaMap;
  refreshing?: boolean;
  isZh: boolean;
  onQuickSelect: (choiceId: string) => void;
  onRefresh?: () => void;
}) {
  const configuredTools = groupConfiguredCliTools(modelChoices, selectedModelIds);
  const hasAnyQuota = configuredTools.some(
    (tool) => Boolean(tool.preset && quotas?.[tool.preset])
  );
  const supportsQuotaRefresh = configuredTools.some(
    (tool) => tool.preset === "codex" || tool.preset === "agy"
  );

  if (configuredTools.length < 2 && !hasAnyQuota) {
    return null;
  }

  return (
    <div className="sidebar-cli-dock" data-testid="sidebar-cli-dock" aria-label={isZh ? "本机工具与额度" : "Local CLIs and quotas"}>
      <div className="sidebar-cli-dock-head">
        <span>{isZh ? "本机工具" : "Local CLIs"}</span>
        {supportsQuotaRefresh && onRefresh ? (
          <IconButton
            size="sm"
            className={`sidebar-cli-refresh${refreshing ? " is-spinning" : ""}`}
            aria-label={isZh ? "刷新 CLI 额度" : "Refresh CLI quotas"}
            data-forge-hint={isZh ? "刷新本机 CLI 剩余额度" : "Refresh local CLI quotas"}
            disabled={refreshing}
            onClick={onRefresh}
            type="button"
          >
            <WorkspaceIcon name="refresh" />
          </IconButton>
        ) : null}
      </div>

      <div className="sidebar-cli-list">
        {configuredTools.map((tool) => {
          const quota = tool.preset ? quotas?.[tool.preset] : undefined;
          const isSelected = Boolean(tool.activeChoice);
          const summary = quota && quota.windows.length > 0 ? summarizeWindows(quota, isZh) : [];
          const planLabel = quota ? formatPlanLabel(quota.planType) : "";
          const topMeta = planLabel || summary.find((item) => item.reset)?.reset || null;

          return (
            <ForgeButton
              key={tool.key}
              variant="custom"
              type="button"
              className={`sidebar-cli-item${isSelected ? " is-selected" : ""}`}
              aria-pressed={isSelected}
              data-testid={`sidebar-cli-${tool.preset ?? tool.targetChoice.id}`}
              data-forge-hint={buildQuotaHint(tool, quota, isZh)}
              onClick={() => onQuickSelect(tool.targetChoice.id)}
            >
              <span className="sidebar-cli-row-top">
                <ModelLogo brand={tool.brand} fallback={<WorkspaceIcon name="terminal" />} />
                <span className="sidebar-cli-name">{tool.label}</span>
                {topMeta ? (
                  <span className="sidebar-cli-meta-tag">{topMeta}</span>
                ) : isSelected ? (
                  <span className="sidebar-cli-active-tag">{isZh ? "当前" : "Active"}</span>
                ) : null}
              </span>
              {summary.length > 0 ? (
                <span className="sidebar-cli-meters">
                  {summary.map((item) => {
                    const itemTone = quotaTone(item.remaining);
                    return (
                      <span key={item.key} className={`sidebar-cli-meter-item tone-${itemTone}`}>
                        <span className="sidebar-cli-meter-label">{item.label}</span>
                        <span className="sidebar-cli-meter-track" aria-hidden="true">
                          <span className="sidebar-cli-meter-fill" style={{ width: `${item.remaining}%` }} />
                        </span>
                        <span className="sidebar-cli-meter-val">{item.remaining}%</span>
                      </span>
                    );
                  })}
                </span>
              ) : null}
            </ForgeButton>
          );
        })}
      </div>
    </div>
  );
}
