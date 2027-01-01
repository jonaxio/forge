import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  automationScheduleIntervalMinutes,
  defaultCodexAutomationSandbox,
  formatAutomationSchedule,
  getLocalCliPreset,
  normalizeAutomationSchedule,
  type AutomationSchedule
} from "@forge/core";
import {
  changeAutomation,
  getInstanceStatus,
  listAutomations,
  type AutomationCommand,
  type AutomationConfig,
  type AutomationEntry,
  type AutomationRun,
  type OutdatedPeerInstance,
  type Project,
  type Task,
  type TaskCollaborationMode,
  type TaskCollaborator
} from "@forge/sdk";
import { newMember, type ModelChoice } from "./task-models";
import { ComposerModelsDialog } from "./ComposerModelsDialog";
import { handoffOf } from "./handoff";
import {
  ForgeAlert,
  ForgeButton,
  ForgeDetails,
  ForgeDialog,
  ForgeForm,
  ForgeInput,
  ForgeSelect,
  ForgeSummary,
  ForgeTextarea,
  SegmentedControl,
  StatusBadge,
  StatusBeacon
} from "@forge/ui";
import { getMessages, type Locale } from "../../i18n";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";
import {
  formatAutomationRunSummary,
  formatFailedAutomationHint,
  formatLegacyPeerWarning,
  isRestartInterruptedAutomationRun,
  userError
} from "../../shared/user-error";
import { AutomationSchedulePicker, getBrowserTimeZone } from "./AutomationSchedulePicker";
import { AutomationPermissions, SavedAutomationPermissions } from "./AutomationPermissions";
import {
  automationStatusTone,
  AutomationStepsBlock,
  AutomationTraceBlock,
  formatCollaborationBadge
} from "./AutomationStageView";

function createDefaultConfig(): AutomationConfig {
  const schedule: AutomationSchedule = { kind: "interval", every: 6, unit: "hour" };
  return {
    name: "",
    goal: "",
    intervalMinutes: 360,
    schedule,
    mode: "review",
    modelConfigId: null,
    notify: "changes"
  };
}

type StarterPreset = {
  id: string;
  zhLabel: string;
  enLabel: string;
  zhName: string;
  enName: string;
  zhGoal: string;
  enGoal: string;
  schedule: (timeZone?: string) => AutomationSchedule;
  mode: AutomationConfig["mode"];
  notify: AutomationConfig["notify"];
};

const STARTER_PRESETS: readonly StarterPreset[] = [
  {
    id: "morning-check",
    zhLabel: "早间巡检",
    enLabel: "Morning check",
    zhName: "工作日早间巡检",
    enName: "Weekday morning check",
    zhGoal: "检查最近改动、未决风险与构建/测试状态；列出值得立即处理的问题和建议动作。",
    enGoal: "Check recent changes, open risks, and build/test health. Propose concrete next actions for anything needing attention.",
    schedule: (timeZone) => ({
      kind: "weekly",
      days: [1, 2, 3, 4, 5],
      hour: 9,
      minute: 0,
      ...(timeZone ? { timeZone } : {})
    }),
    mode: "review",
    notify: "changes"
  },
  {
    id: "daily-digest",
    zhLabel: "每日进展汇报",
    enLabel: "Daily digest",
    zhName: "每日进展汇总",
    enName: "Daily progress summary",
    zhGoal: "整理当天关键提交、已完成项与阻塞风险，输出简明汇报。",
    enGoal: "Summarize key commits, completed work, and current blockers from today in a concise report.",
    schedule: (timeZone) => ({
      kind: "daily",
      hour: 18,
      minute: 0,
      ...(timeZone ? { timeZone } : {})
    }),
    mode: "report",
    notify: "always"
  },
  {
    id: "hourly-watch",
    zhLabel: "定时巡查",
    enLabel: "Periodic watch",
    zhName: "高频异常巡查",
    enName: "Periodic anomaly watch",
    zhGoal: "巡查关键问题或待办变化，仅在出现新问题或状态变化时提醒并给出处理建议。",
    enGoal: "Watch for new issues or regressions; notify only when something new or materially changed is found.",
    schedule: () => ({ kind: "interval", every: 1, unit: "hour" }),
    mode: "review",
    notify: "changes"
  }
];

type Props = {
  project: Project;
  locale: Locale;
  models: ModelChoice[];
  templates: { id: string; name: string }[];
  version: number;
  onOpenSettings?: () => void;
  onEntriesChange?: (entries: AutomationEntry[]) => void;
  externalOpen?: { id: string; nonce: number } | null;
  externalEdit?: { entry: AutomationEntry; nonce: number } | null;
  externalDuplicate?: { entry: AutomationEntry; nonce: number } | null;
  externalListNonce?: number;
  onOpenStage?: (automationId: string) => void;
  onOpenConversation?: (task: Task) => Promise<void> | void;
};

export function Automations({
  project,
  locale,
  models,
  templates,
  version,
  onOpenSettings,
  onEntriesChange,
  externalOpen,
  externalEdit,
  externalDuplicate,
  externalListNonce,
  onOpenStage,
  onOpenConversation
}: Props) {
  const zh = locale === "zh";
  const copy = getMessages(locale).taskViews;
  const [open, setOpen] = useState(false);
  const [teamDialogOpen, setTeamDialogOpen] = useState(false);
  const [items, setItems] = useState<AutomationEntry[]>([]);
  const [selected, select] = useState("");
  const [draft, edit] = useState<AutomationConfig | null>(null);
  const [rawTimeout, setRawTimeout] = useState("");
  const [rawTokenBudget, setRawTokenBudget] = useState("");
  const [scheduleValid, setScheduleValid] = useState(true);
  const [template, setTemplate] = useState("");
  const [removing, remove] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [closeAfterDraft, setCloseAfterDraft] = useState(false);
  const [outdatedPeers, setOutdatedPeers] = useState<OutdatedPeerInstance[]>([]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    getInstanceStatus()
      .then((status) => {
        if (active) {
          setOutdatedPeers(Array.isArray(status?.outdatedPeers) ? status.outdatedPeers : []);
        }
      })
      .catch(() => {
        if (active) setOutdatedPeers([]);
      });
    return () => {
      active = false;
    };
  }, [open, version, revision]);

  const legacyPeerWarning = formatLegacyPeerWarning(outdatedPeers, zh);

  const current = items.find((a) => a.id === selected);
  const unread = items.reduce((n, a) => n + a.unread, 0);
  const enabledCount = items.filter((a) => a.enabled).length;
  const runningCount = items.filter(
    (a) => Boolean(a.running) || a.runs.some((r) => r.status === "running")
  ).length;
  const running = Boolean(current?.running) || current?.runs.some((r) => r.status === "running");
  const pending =
    current?.runs.filter(
      (r) => r.result.mode === "review" && r.result.findings.some((f) => !f.decision)
    ) ?? [];

  const time = (iso: string) =>
    new Date(iso).toLocaleString(zh ? "zh-CN" : "en-US", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });

  const scheduleSummary = (config: Pick<AutomationConfig, "schedule" | "intervalMinutes">) =>
    formatAutomationSchedule(normalizeAutomationSchedule(config), locale);

  const modeLabel = (mode: AutomationConfig["mode"]) =>
    mode === "report"
      ? zh
        ? "只汇报"
        : "Report only"
      : mode === "review"
        ? zh
          ? "提建议，等你确认"
          : "Ask first"
        : zh
          ? "直接自动改"
          : "Auto-edit";

  useEffect(() => {
    let active = true;
    listAutomations(project.id, true, "", open ? undefined : { limit: 1 })
      .then((data) => {
        if (active && Array.isArray(data)) {
          setItems(data);
          onEntriesChange?.(data);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (active && open) setError(userError(cause, locale));
      });
    return () => {
      active = false;
    };
  }, [project.id, open, revision, version, locale, onEntriesChange]);

  useEffect(() => {
    if (!externalOpen) return;
    reset();
    select(externalOpen.id);
    setOpen(true);
  }, [externalOpen]);

  useEffect(() => {
    if (!externalEdit) return;
    setCloseAfterDraft(true);
    startEdit(externalEdit.entry);
    setOpen(true);
  }, [externalEdit]);

  useEffect(() => {
    if (!externalDuplicate) return;
    setCloseAfterDraft(true);
    reset();
    select("");
    const suffix = zh ? "（副本）" : " (copy)";
    edit({
      ...externalDuplicate.entry.config,
      authorizedWorkspace: undefined,
      name: (externalDuplicate.entry.config.name + suffix).slice(0, 120),
      schedule: normalizeAutomationSchedule(externalDuplicate.entry.config)
    });
    setRawTimeout(
      externalDuplicate.entry.config.timeoutMinutes
        ? String(externalDuplicate.entry.config.timeoutMinutes)
        : ""
    );
    setRawTokenBudget(
      externalDuplicate.entry.config.tokenBudget
        ? String(externalDuplicate.entry.config.tokenBudget)
        : ""
    );
    setOpen(true);
  }, [externalDuplicate, zh]);

  useEffect(() => {
    if (!externalListNonce) return;
    setCloseAfterDraft(false);
    reset();
    select("");
    setOpen(true);
  }, [externalListNonce]);

  const selectedModel = useMemo(
    () =>
      models.find((m) =>
        draft?.modelConfigId
          ? m.modelConfigId === draft.modelConfigId
          : !m.modelConfigId &&
            m.executorType === draft?.executorType &&
            m.localCliPreset == draft?.localCliPreset
      ),
    [models, draft]
  );

  const projectDefaultModel = useMemo(
    () =>
      models.find((m) =>
        project.defaultExecutorType === "local-cli"
          ? m.executorType === "local-cli" &&
            m.localCliPreset === project.defaultLocalCliPreset
          : m.executorType === "model-api" && m.ready
      ) ??
      models.find((m) => m.executorType === project.defaultExecutorType),
    [models, project.defaultExecutorType, project.defaultLocalCliPreset]
  );

  const eligibleModels = useMemo(
    () =>
      models.filter(
        (m) =>
          (m.ready || m.id === selectedModel?.id) &&
          (m.executorType === "model-api" || Boolean(getLocalCliPreset(m.localCliPreset)))
      ),
    [models, selectedModel?.id]
  );

  const firstReadyLocalCli = useMemo(() => {
    const isEligibleReadyCli = (m: ModelChoice | undefined): m is ModelChoice =>
      Boolean(
        m &&
          m.executorType === "local-cli" &&
          m.ready &&
          getLocalCliPreset(m.localCliPreset)
      );
    if (isEligibleReadyCli(projectDefaultModel)) return projectDefaultModel;
    return eligibleModels.find(isEligibleReadyCli);
  }, [eligibleModels, projectDefaultModel]);

  const resolvedExecutorType =
    selectedModel?.executorType ?? draft?.executorType ?? project.defaultExecutorType;
  const resolvedLocalCliPreset =
    selectedModel?.localCliPreset ??
    (selectedModel ? null : draft?.localCliPreset ?? project.defaultLocalCliPreset);
  const draftMembers =
    draft?.collaborators && draft.collaborators.length > 0 ? draft.collaborators : null;
  const effectiveCollabMode: TaskCollaborationMode = draftMembers
    ? draft?.collaborationMode ?? (draftMembers.length > 1 ? "sequential" : "single")
    : "single";
  const hasCustomTeam = Boolean(
    draftMembers &&
      (draftMembers.length > 1 ||
        effectiveCollabMode === "smart" ||
        draftMembers.some(
          (m) =>
            Boolean(
              m.model ||
                m.effort ||
                m.access ||
                m.role ||
                m.duty ||
                m.condition ||
                m.tokenBudget
            )
        ))
  );
  const memberCanWrite = (member: TaskCollaborator, index: number) =>
    draft?.mode === "execute" &&
    member.executorType === "local-cli" &&
    Boolean(getLocalCliPreset(member.localCliPreset)) &&
    member.access !== "read" &&
    member.duty !== "plan" &&
    member.duty !== "review" &&
    (effectiveCollabMode !== "parallel" || index === 0);

  const cli = draftMembers
    ? draftMembers.some((member) => member.executorType === "local-cli")
    : resolvedExecutorType === "local-cli";
  const codexExecution =
    draft?.mode === "execute" &&
    (draftMembers
      ? draftMembers.some((member, index) => memberCanWrite(member, index) && member.localCliPreset === "codex")
      : cli && resolvedLocalCliPreset === "codex");
  const sandbox = draft?.codexSandbox === "workspace-write-network" ? draft.codexSandbox : defaultCodexAutomationSandbox;
  const codexSandbox = codexExecution ? sandbox : undefined;
  const savedSandbox = current?.effectiveCodexSandbox;
  const permissionChange = savedSandbox && codexSandbox && savedSandbox !== codexSandbox
    ? copy.permissionChange(copy.sandboxNames[savedSandbox], copy.sandboxNames[codexSandbox])
    : "";

  const draftSchedule = useMemo(
    () =>
      draft
        ? normalizeAutomationSchedule(draft)
        : normalizeAutomationSchedule(createDefaultConfig()),
    [draft]
  );

  const cliWorkspaceValid =
    !cli ||
    (Boolean(project.workspacePath) &&
      (!draftMembers ||
        draftMembers.every(
          (member) =>
            member.executorType !== "local-cli" || Boolean(getLocalCliPreset(member.localCliPreset))
        )));

  const executeReady = (() => {
    if (!project.workspacePath) return false;
    if (!draftMembers) {
      return (
        resolvedExecutorType === "local-cli" &&
        Boolean(getLocalCliPreset(resolvedLocalCliPreset))
      );
    }
    if (effectiveCollabMode === "parallel") {
      return Boolean(draftMembers[0] && memberCanWrite(draftMembers[0], 0));
    }
    if (effectiveCollabMode === "smart") {
      return draftMembers.some(
        (member, index) =>
          (!member.duty || member.duty === "execute") &&
          !member.condition &&
          memberCanWrite(member, index)
      );
    }
    const handoff = effectiveCollabMode === "sequential" ? handoffOf(draftMembers) : undefined;
    if (handoff) {
      const idx = draftMembers.findIndex((member) => member.duty === "execute");
      return idx >= 0 && memberCanWrite(draftMembers[idx]!, idx);
    }
    return draftMembers.some((member, index) => memberCanWrite(member, index));
  })();

  const timeoutValidationError = useMemo(() => {
    const trimmed = rawTimeout.trim();
    if (!trimmed) return "";
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
      return zh ? "请输入 1–1440 之间的整数分钟" : "Enter a whole number from 1 to 1440";
    }
    return "";
  }, [rawTimeout, zh]);

  const timeoutValid = !timeoutValidationError;

  const save = Boolean(
    draft &&
      draft.name.trim() &&
      draft.goal.trim() &&
      scheduleValid &&
      timeoutValid &&
      cliWorkspaceValid &&
      (draft.mode !== "execute" || executeReady)
  );

  const saveBlockerHint = useMemo(() => {
    if (!draft || save) return "";
    if (!scheduleValid) return zh ? "请先修正执行时间" : "Fix the schedule first";
    if (!timeoutValid) return zh ? "请修正超时时间" : "Fix the timeout first";
    if (!cliWorkspaceValid) {
      return zh ? "需先绑定项目目录" : "Bind a project workspace first";
    }
    if (draft.mode === "execute") {
      if (!project.workspacePath) {
        return zh ? "需先绑定项目目录" : "Bind a project workspace first";
      }
      if (!executeReady) {
        return draftMembers && draftMembers.length > 1
          ? zh ? "需在协作团队中保留至少一位可写的本地 CLI" : "Include at least one writable Local CLI in the team"
          : zh ? "需指定本地 CLI 执行模型" : "Choose a Local CLI executor";
      }
    }
    return "";
  }, [draft, save, scheduleValid, timeoutValid, cliWorkspaceValid, project.workspacePath, executeReady, draftMembers, zh]);

  function reset() {
    remove(false);
    setPendingOnly(false);
    setTeamDialogOpen(false);
    edit(null);
    setRawTimeout("");
    setRawTokenBudget("");
    setScheduleValid(true);
    setError("");
  }

  function startCreate() {
    reset();
    select("");
    edit(createDefaultConfig());
  }

  function startEdit(item: AutomationEntry) {
    reset();
    select(item.id);
    edit({
      ...item.config,
      schedule: normalizeAutomationSchedule(item.config)
    });
    setRawTimeout(item.config.timeoutMinutes ? String(item.config.timeoutMinutes) : "");
    setRawTokenBudget(item.config.tokenBudget ? String(item.config.tokenBudget) : "");
  }

  async function submit(command: AutomationCommand) {
    setBusy(true);
    setError("");
    try {
      const result = await changeAutomation(project.id, command);
      if (command.op === "save") {
        select(result.id);
        if ((closeAfterDraft || command.runNow) && onOpenStage) {
          setCloseAfterDraft(false);
          reset();
          setOpen(false);
          refresh((n) => n + 1);
          onOpenStage(result.id);
          return;
        }
      }
      if (command.op === "delete") select("");
      reset();
      refresh((n) => n + 1);
    } catch (cause) {
      setError(userError(cause, locale));
    } finally {
      setBusy(false);
    }
  }

  async function handleContinue(run: AutomationRun, key?: string) {
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await changeAutomation(project.id, {
        op: "continue",
        id: selected,
        runId: run.id,
        ...(key ? { key } : {})
      });
      refresh((n) => n + 1);
      if (result.task && onOpenConversation) {
        setOpen(false);
        await onOpenConversation(result.task);
      }
    } catch (cause) {
      setError(userError(cause, locale));
    } finally {
      setBusy(false);
    }
  }

  function handleScheduleChange(nextSchedule: AutomationSchedule) {
    if (!draft) return;
    edit({
      ...draft,
      schedule: nextSchedule,
      intervalMinutes: automationScheduleIntervalMinutes(nextSchedule)
    });
  }

  function handleModeChange(nextMode: AutomationConfig["mode"]) {
    if (!draft || draft.mode === nextMode) return;
    // Switching from execute to read-only clears sequential write duties so the team stays valid.
    if (
      nextMode !== "execute" &&
      draft.collaborators?.length &&
      draft.collaborationMode === "sequential" &&
      draft.collaborators.some((m) => m.duty)
    ) {
      edit({
        ...draft,
        mode: nextMode,
        collaborators: draft.collaborators.map((m) => ({
          ...m,
          duty: undefined,
          access: undefined
        }))
      });
      return;
    }
    // When switching to auto-execute while project default is not a Local CLI, auto-pick a ready Local CLI if available.
    if (
      nextMode === "execute" &&
      !draftMembers &&
      !selectedModel &&
      resolvedExecutorType !== "local-cli" &&
      firstReadyLocalCli
    ) {
      edit({
        ...draft,
        mode: nextMode,
        modelConfigId: firstReadyLocalCli.modelConfigId ?? null,
        executorType: firstReadyLocalCli.executorType,
        localCliPreset: firstReadyLocalCli.localCliPreset
      });
      return;
    }
    edit({ ...draft, mode: nextMode });
  }

  function buildInitialTeamSelection() {
    const initialMembers = draftMembers
      ? draftMembers
      : selectedModel
        ? [newMember(selectedModel, [])]
        : projectDefaultModel
          ? [newMember(projectDefaultModel, [])]
          : eligibleModels[0]
            ? [newMember(eligibleModels[0], [])]
            : [];
    const initialMode: TaskCollaborationMode = draftMembers
      ? effectiveCollabMode === "development"
        ? "parallel"
        : effectiveCollabMode
      : "smart";
    return {
      strategy: (draft?.mode === "execute" ? "quick" : "analysis") as "quick" | "analysis",
      collaborationMode: initialMode,
      members: initialMembers
    };
  }

  function resetToSingleModel() {
    if (!draft) return;
    const lead = draftMembers?.[0];
    edit({
      ...draft,
      collaborationMode: undefined,
      collaborators: undefined,
      modelConfigId: lead?.modelConfigId ?? null,
      executorType: lead?.executorType,
      localCliPreset: lead?.localCliPreset
    });
  }

  const teamModeTitle = (mode: TaskCollaborationMode) =>
    mode === "parallel"
      ? zh ? "并行协作" : "Parallel"
      : mode === "sequential"
        ? zh ? "接力协作" : "Handoff"
        : mode === "smart"
          ? zh ? "智能分配" : "Smart"
          : zh ? "单模型" : "Solo";

  const dutyTag = (duty: TaskCollaborator["duty"]) =>
    duty === "plan"
      ? zh ? "规划" : "Plan"
      : duty === "review"
        ? zh ? "评审" : "Review"
        : duty === "execute"
          ? zh ? "执行" : "Execute"
          : "";

  function applyStarterPreset(preset: StarterPreset) {
    if (!draft) return;
    const schedule = preset.schedule(getBrowserTimeZone());
    edit({
      ...draft,
      name: zh ? preset.zhName : preset.enName,
      goal: zh ? preset.zhGoal : preset.enGoal,
      schedule,
      intervalMinutes: automationScheduleIntervalMinutes(schedule),
      mode: preset.mode,
      notify: preset.notify
    });
  }

  function saveDraft(runNow = false) {
    if (!draft || !save || busy) return;
    void submit({
      op: "save", id: selected || undefined, runNow,
      config: {
        ...draft,
        schedule: draftSchedule,
        intervalMinutes: automationScheduleIntervalMinutes(draftSchedule),
        codexSandbox
      },
      authorize: draft.mode === "execute" ? project.workspacePath ?? undefined : undefined
    });
  }

  function handleFormKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      saveDraft();
    }
  }

  const defaultOptionLabel = projectDefaultModel
    ? zh
      ? `项目默认（${projectDefaultModel.label}）`
      : `Project default (${projectDefaultModel.label})`
    : zh
      ? "项目默认"
      : "Project default";

  return (
    <>
      <ForgeButton
        size="sm"
        className="automation-trigger-btn"
        onClick={() => {
          reset();
          select("");
          setOpen(true);
        }}
      >
        {runningCount > 0 ? <StatusBeacon size="sm" pulse tone="info" /> : null}
        <span>{copy.automations}</span>
        <span aria-live="polite">
          {runningCount > 0 && (zh ? ` · 执行中 ${runningCount}` : ` · ${runningCount} running`)}
          {unread > 0 && (zh ? ` · ${unread} 条新提醒` : ` · ${unread} new`)}
        </span>
      </ForgeButton>
      {open &&
        createPortal(
          <ForgeDialog
            open
            size="lg"
            eyebrow={project.name}
            title={
              draft
                ? selected
                  ? zh
                    ? "编辑自动化任务"
                    : "Edit automation"
                  : copy.newAutomation
                : current?.config.name ?? copy.automations
            }
            description={
              draft
                ? zh
                  ? "设定目标、执行计划和权限边界，让 Forge 按计划巡检或代办。"
                  : "Set a goal, schedule, and permission level so Forge checks in or acts on cadence."
                : !current
                  ? zh
                    ? "按计划自动巡检项目、汇总进展，或在授权范围内直接处理。"
                    : "Run scheduled checks, progress digests, or authorized automated fixes."
                  : undefined
            }
            closeLabel={zh ? "关闭" : "Close"}
            onClose={() => {
              if (!busy && !teamDialogOpen) setOpen(false);
            }}
            footer={
              draft ? (
                <div className="forge-dialog__footer-split">
                  {saveBlockerHint || permissionChange ? (
                    <span className="automation-footer-hint" role="status">{saveBlockerHint || permissionChange}</span>
                  ) : (
                    <span className="automation-footer-hint">
                      {zh ? "⌘/Ctrl + Enter 快捷保存" : "⌘/Ctrl + Enter to save"}
                    </span>
                  )}
                  <div className="forge-dialog__footer-actions">
                    <ForgeButton
                      disabled={busy}
                      onClick={() => {
                        reset();
                        if (closeAfterDraft) {
                          setCloseAfterDraft(false);
                          setOpen(false);
                        }
                      }}
                    >
                      {copy.cancel}
                    </ForgeButton>
                    {!selected && onOpenStage ? (
                      <ForgeButton
                        disabled={busy || !save}
                        onClick={() => saveDraft(true)}
                      >
                        {zh ? "保存并立即运行" : "Save & run now"}
                      </ForgeButton>
                    ) : null}
                    <ForgeButton
                      variant="ember"
                      type="submit"
                      form="automation-form"
                      disabled={busy || !save}
                    >
                      {busy ? (zh ? "保存中…" : "Saving…") : zh ? "保存" : "Save"}
                    </ForgeButton>
                  </div>
                </div>
              ) : current ? (
                <ForgeButton
                  disabled={busy}
                  onClick={() => {
                    reset();
                    select("");
                  }}
                >
                  {zh ? "返回列表" : "Back to list"}
                </ForgeButton>
              ) : (
                <div className="forge-dialog__footer-split">
                  <span className="automation-footer-hint automation-footer-summary">
                    {items.length > 0
                      ? zh
                        ? `共 ${items.length} 项 · ${enabledCount} 项已启用${
                            runningCount > 0 ? ` · ${runningCount} 项执行中` : ""
                          }`
                        : `${items.length} total · ${enabledCount} active${
                            runningCount > 0 ? ` · ${runningCount} running` : ""
                          }`
                      : zh
                        ? "创建后可随时试运行、暂停或查看历史"
                        : "Test-run, pause, or inspect history anytime"}
                  </span>
                  <div className="forge-dialog__footer-actions">
                    <ForgeButton
                      leadingIcon={<WorkspaceIcon name="plus" />}
                      variant="ember"
                      onClick={startCreate}
                    >
                      {copy.newAutomation}
                    </ForgeButton>
                  </div>
                </div>
              )
            }
          >
            <div className="automation-content" aria-busy={busy}>
              {error && <ForgeAlert tone="danger">{error}</ForgeAlert>}
              {legacyPeerWarning && <ForgeAlert tone="warning">{legacyPeerWarning}</ForgeAlert>}

              {draft ? (
                <ForgeForm
                  id="automation-form"
                  className="forge-dialog-form automation-form"
                  onKeyDown={handleFormKeyDown}
                  onSubmit={(event) => {
                    event.preventDefault();
                    saveDraft();
                  }}
                >
                  {!selected ? (
                    <div className="automation-starter-strip">
                      <span className="automation-starter-label">
                        {zh ? "快捷模板" : "Starter templates"}
                      </span>
                      <div className="automation-chip-group">
                        {STARTER_PRESETS.map((preset) => (
                          <ForgeButton
                            className="automation-chip automation-chip--subtle"
                            key={preset.id}
                            onClick={() => applyStarterPreset(preset)}
                            variant="custom"
                          >
                            {zh ? preset.zhLabel : preset.enLabel}
                          </ForgeButton>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <div className="forge-form-primary">
                    <label className="forge-form-primary-field">
                      {zh ? "名称" : "Name"}
                      <ForgeInput
                        autoFocus
                        required
                        maxLength={120}
                        placeholder={
                          zh ? "例如：工作日早间巡检" : "e.g. Weekday morning check"
                        }
                        value={draft.name}
                        onChange={(e) => edit({ ...draft, name: e.target.value })}
                      />
                    </label>
                    <label className="forge-form-primary-field">
                      {zh ? "持续目标" : "Recurring goal"}
                      <ForgeTextarea
                        required
                        rows={4}
                        maxLength={12000}
                        value={draft.goal}
                        placeholder={
                          zh
                            ? "要检查什么？哪些变化值得提醒？允许采取哪些行动？"
                            : "What should be checked, reported or acted on?"
                        }
                        onChange={(e) => {
                          edit({ ...draft, goal: e.target.value });
                        }}
                      />
                    </label>
                  </div>

                  <div className="forge-form-secondary">
                    <div className="forge-form-section-head">
                      <span className="forge-form-section-title">
                        {zh ? "执行时间" : "Schedule"}
                      </span>
                      <span className="forge-form-section-tag automation-schedule-tag">
                        {formatAutomationSchedule(draftSchedule, locale)}
                      </span>
                    </div>
                    <AutomationSchedulePicker
                      locale={locale}
                      onChange={handleScheduleChange}
                      onValidChange={setScheduleValid}
                      schedule={draftSchedule}
                    />
                  </div>

                  <div className="forge-form-secondary">
                    <div className="forge-form-section-head">
                      <span className="forge-form-section-title">
                        {zh ? "执行模型与权限" : "Executor & permissions"}
                      </span>
                      <span className="forge-form-section-tag">
                        {codexExecution ? copy.sandboxNames[sandbox] : cli
                          ? draft.mode === "execute"
                            ? zh
                              ? "可读写工作区"
                              : "Workspace write"
                            : zh
                              ? "可只读工作区"
                              : "Workspace read-only"
                          : zh
                            ? "仅处理文本"
                            : "Text only"}
                      </span>
                    </div>

                    {hasCustomTeam && draftMembers ? (
                      <div className="automation-team-card" data-testid="automation-team-card">
                        <div className="automation-team-card-head">
                          <div className="automation-team-card-title">
                            <span className="automation-protocol-tag">
                              {effectiveCollabMode === "sequential"
                                ? "CHAIN"
                                : effectiveCollabMode === "parallel"
                                  ? "SYNC"
                                  : effectiveCollabMode === "smart"
                                    ? "SMART"
                                    : "SOLO"}
                            </span>
                            <strong>{teamModeTitle(effectiveCollabMode)}</strong>
                            <span className="automation-team-count">
                              {zh ? `${draftMembers.length} 位成员` : `${draftMembers.length} agents`}
                            </span>
                          </div>
                          <div className="automation-team-card-actions">
                            <ForgeButton
                              size="xs"
                              onClick={() => setTeamDialogOpen(true)}
                            >
                              {zh ? "配置协作" : "Configure team"}
                            </ForgeButton>
                            <ForgeButton
                              size="xs"
                              variant="ghost"
                              onClick={resetToSingleModel}
                            >
                              {zh ? "改回单模型" : "Single model"}
                            </ForgeButton>
                          </div>
                        </div>
                        <div className="automation-team-members">
                          {draftMembers.map((member, index) => {
                            const duty = dutyTag(member.duty);
                            const sep =
                              effectiveCollabMode === "sequential"
                                ? "→"
                                : effectiveCollabMode === "parallel"
                                  ? "∥"
                                  : "·";
                            return (
                              <span
                                className="automation-team-member-wrap"
                                key={`${member.id}-${index}`}
                              >
                                {index > 0 ? (
                                  <span className="automation-team-sep" aria-hidden="true">
                                    {sep}
                                  </span>
                                ) : null}
                                <span className="automation-team-member-chip">
                                  <strong>{member.label}</strong>
                                  {duty ? (
                                    <span className="automation-team-member-meta">{duty}</span>
                                  ) : null}
                                  {member.model ? (
                                    <span className="automation-team-member-meta">
                                      {member.model}
                                    </span>
                                  ) : null}
                                  {member.role ? (
                                    <span className="automation-team-member-meta">
                                      {member.role}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="automation-executor-row">
                        <label className="automation-executor-select">
                          {zh ? "执行模型" : "Executor"}
                          <ForgeSelect
                            value={selectedModel?.id ?? ""}
                            onChange={(e) => {
                              const model = models.find((m) => m.id === e.target.value);
                              edit({
                                ...draft,
                                collaborationMode: undefined,
                                collaborators: undefined,
                                modelConfigId: model?.modelConfigId ?? null,
                                executorType: model?.executorType,
                                localCliPreset: model?.localCliPreset
                              });
                            }}
                          >
                            <option value="">{defaultOptionLabel}</option>
                            {eligibleModels.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.label} · {m.executorType === "local-cli" ? "CLI" : "API"}
                              </option>
                            ))}
                          </ForgeSelect>
                        </label>
                        {eligibleModels.length > 0 ? (
                          <ForgeButton
                            className="automation-team-trigger"
                            size="sm"
                            onClick={() => setTeamDialogOpen(true)}
                          >
                            {zh ? "多 Agent 协作" : "Multi-agent team"}
                          </ForgeButton>
                        ) : null}
                      </div>
                    )}
                    {!codexExecution && <small>
                      {hasCustomTeam
                        ? cli
                          ? draft.mode === "execute"
                            ? zh
                              ? "按协作模式调度多 Agent 执行；规划、评审及并行提案步骤自动只读，仅授权执行成员可改工作区。"
                              : "Runs the configured agent team; planning, review, and parallel proposals stay read-only while authorized executors can edit."
                            : zh
                              ? "当前模式为只读，协作团队所有成员均只检查和汇报，不会修改项目文件。"
                              : "Read-only mode: all team agents inspect and report without modifying workspace files."
                          : zh
                            ? "当前团队全部为纯对话模型，无法查看本地项目文件，也不能联网。"
                            : "All team agents are text-only models without local workspace access or live web search."
                        : cli
                          ? zh
                            ? "可查看当前项目代码；能否联网取决于该 CLI 的本机配置。"
                            : "Can read project files; tool and network access depend on your local CLI setup."
                          : zh
                            ? "纯对话模型，无法查看本地项目文件，也不能联网。"
                            : "Text-only model without local workspace access or live web search."}
                    </small>}

                    <div className="automation-control-group">
                      <span className="automation-control-label">
                        {zh ? "允许做什么" : "What it can do"}
                      </span>
                      <div
                        aria-label={zh ? "允许做什么" : "What it can do"}
                        className="automation-mode-grid"
                        role="radiogroup"
                      >
                        {(
                          [
                            {
                              value: "report",
                              title: zh ? "只汇报" : "Report only",
                              tag: zh ? "只读" : "Read-only",
                              tone: "neutral",
                              desc: zh
                                ? "只检查并写报告，不改任何文件"
                                : "Inspect and report back without changing files"
                            },
                            {
                              value: "review",
                              title: zh ? "提建议，等你确认" : "Ask before acting",
                              tag: zh ? "推荐" : "Recommended",
                              tone: "neutral",
                              desc: zh
                                ? "发现问题后给出方案，你点头再动手"
                                : "Propose concrete actions and wait for your approval"
                            },
                            {
                              value: "execute",
                              title: zh ? "直接自动改" : "Act automatically",
                              tag: zh ? "会改文件" : "Edits files",
                              tone: "warning",
                              desc: zh
                                ? "到点自动改代码或跑命令，不再逐次问你"
                                : "Edit files or run commands on schedule without asking"
                            }
                          ] as const
                        ).map((option) => {
                          const active = draft.mode === option.value;
                          return (
                            <ForgeButton
                              aria-checked={active}
                              className={`automation-mode-card${
                                active ? " is-selected" : ""
                              }${option.tone === "warning" ? " is-caution" : ""}`}
                              key={option.value}
                              onClick={() => handleModeChange(option.value)}
                              role="radio"
                              variant="custom"
                            >
                              <span className="automation-mode-card-head">
                                <strong>{option.title}</strong>
                                <span
                                  className={`automation-mode-tag${
                                    option.tone === "warning" ? " is-warning" : ""
                                  }`}
                                >
                                  {option.tag}
                                </span>
                              </span>
                              <span className="automation-mode-card-desc">
                                {option.desc}
                              </span>
                            </ForgeButton>
                          );
                        })}
                      </div>
                    </div>

                    {codexExecution && (
                      <AutomationPermissions
                        locale={locale}
                        sandbox={sandbox}
                        onSandboxChange={codexSandbox => edit({ ...draft, codexSandbox })}
                      />
                    )}
                    {draft.mode === "execute" ? (
                      <div className="automation-auth-card">
                        {!executeReady ? (
                          <div className="automation-auth-warning">
                            <div className="automation-auth-copy">
                              <strong>
                                {zh ? "还不能直接自动改" : "Auto-edit is not ready yet"}
                              </strong>
                              <span>
                                {!project.workspacePath
                                  ? zh
                                    ? "这个项目还没绑定本地目录，请先在项目设置里选定代码目录。"
                                    : "Bind a local workspace folder to this project first."
                                  : hasCustomTeam
                                    ? zh
                                      ? "需要在协作团队中保留至少一位可写的本地 CLI 执行成员（并行模式下需首位成员可写）。"
                                      : "Include at least one writable Local CLI execution agent in the team (first agent for parallel mode)."
                                    : zh
                                      ? "需要在上方「执行模型」里选一个可用的本地 CLI。"
                                      : "Choose a ready Local CLI executor above first."}
                              </span>
                            </div>
                            {project.workspacePath && hasCustomTeam ? (
                              <ForgeButton
                                size="xs"
                                onClick={() => setTeamDialogOpen(true)}
                              >
                                {zh ? "调整协作团队" : "Edit team"}
                              </ForgeButton>
                            ) : project.workspacePath && firstReadyLocalCli ? (
                              <ForgeButton
                                size="xs"
                                onClick={() => {
                                  edit({
                                    ...draft,
                                    collaborationMode: undefined,
                                    collaborators: undefined,
                                    modelConfigId: firstReadyLocalCli.modelConfigId ?? null,
                                    executorType: firstReadyLocalCli.executorType,
                                    localCliPreset: firstReadyLocalCli.localCliPreset
                                  });
                                }}
                              >
                                {zh
                                  ? `切换到 ${firstReadyLocalCli.label}`
                                  : `Use ${firstReadyLocalCli.label}`}
                              </ForgeButton>
                            ) : null}
                          </div>
                        ) : (
                          <>
                            <div className="automation-auth-path">
                              <strong>{copy.automationWorkspace}</strong>
                              <code>{project.workspacePath}</code>
                            </div>
                            <div className="automation-control-group">
                              <span className="automation-control-label">
                                {zh ? "工作区隔离策略" : "Workspace isolation"}
                              </span>
                              <SegmentedControl
                                aria-label={zh ? "工作区隔离策略" : "Workspace isolation"}
                                onChange={(workspaceMode) => edit({ ...draft, workspaceMode })}
                                options={[
                                  {
                                    value: "direct",
                                    label: zh ? "主目录（自动保护脏文件）" : "Main dir (guard dirty files)"
                                  },
                                  {
                                    value: "worktree",
                                    label: zh ? "独立干净 Worktree" : "Isolated worktree"
                                  }
                                ]}
                                size="sm"
                                tone="neutral"
                                value={draft.workspaceMode ?? "direct"}
                              />
                            </div>
                            {!codexExecution && <small>{copy.automaticEditsHint}</small>}
                          </>
                        )}
                      </div>
                    ) : null}

                    <div className="automation-control-group">
                      <span className="automation-control-label">
                        {zh ? "何时提醒" : "When to notify"}
                      </span>
                      <SegmentedControl
                        aria-label={zh ? "何时提醒" : "When to notify"}
                        onChange={(notify) => edit({ ...draft, notify })}
                        options={[
                          {
                            value: "changes",
                            label: zh ? "有新情况或失败时" : "New findings or errors"
                          },
                          { value: "always", label: zh ? "每次都提醒" : "Every run" },
                          { value: "never", label: zh ? "不提醒" : "Off" }
                        ]}
                        size="sm"
                        tone="neutral"
                        value={draft.notify}
                      />
                      <small>
                        {zh
                          ? "会在左侧任务栏提示；如需飞书推送，可在「设置 → 项目自动化」开启。"
                          : "Alerts appear in the sidebar. Subscribe in Settings → Project automation for Feishu."}
                      </small>
                    </div>

                    <div className="automation-control-group">
                      <span className="automation-control-label">
                        {zh ? "单次 Token 预算上限（可选）" : "Token budget cap (optional)"}
                      </span>
                      <div className="automation-interval-custom">
                        <ForgeInput
                          aria-label={zh ? "单次 Token 预算上限" : "Token budget cap"}
                          className="automation-interval-number"
                          inputMode="numeric"
                          max={100_000_000}
                          min={1000}
                          placeholder={zh ? "留空不限" : "Unlimited"}
                          step={10000}
                          type="number"
                          value={rawTokenBudget}
                          onChange={(e) => {
                            const nextRaw = e.target.value;
                            setRawTokenBudget(nextRaw);
                            const trimmed = nextRaw.trim();
                            if (!trimmed) {
                              const next = { ...draft };
                              delete next.tokenBudget;
                              edit(next);
                              return;
                            }
                            const parsed = Number(trimmed);
                            if (Number.isInteger(parsed) && parsed >= 1000 && parsed <= 100_000_000) {
                              edit({ ...draft, tokenBudget: parsed });
                            }
                          }}
                        />
                        <span className="automation-inline-hint">
                          {zh
                            ? "达到上限后自动收敛为部分完成并保留当前证据（1,000–100,000,000）"
                            : "Stops cleanly as partial once reached (1,000–100,000,000)"}
                        </span>
                      </div>
                    </div>

                    <div className="automation-control-group">
                      <span className="automation-control-label">
                        {zh ? "单次超时上限（可选）" : "Run timeout (optional)"}
                      </span>
                      <div className="automation-interval-custom">
                        <ForgeInput
                          aria-invalid={Boolean(timeoutValidationError) || undefined}
                          aria-label={zh ? "单次超时分钟数" : "Timeout in minutes"}
                          className="automation-interval-number"
                          inputMode="numeric"
                          max={1440}
                          min={1}
                          placeholder={cli ? (zh ? "不限" : "Auto") : "5"}
                          step={1}
                          type="number"
                          value={rawTimeout}
                          onChange={(e) => {
                            const nextRaw = e.target.value;
                            setRawTimeout(nextRaw);
                            const trimmed = nextRaw.trim();
                            if (!trimmed) {
                              const next = { ...draft };
                              delete next.timeoutMinutes;
                              edit(next);
                              return;
                            }
                            const parsed = Number(trimmed);
                            if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 1440) {
                              edit({ ...draft, timeoutMinutes: parsed });
                            }
                          }}
                        />
                        <span className="automation-inline-label">
                          {zh ? "分钟" : "minutes"}
                        </span>
                        {timeoutValidationError ? (
                          <span className="automation-field-error" role="alert">
                            {timeoutValidationError}
                          </span>
                        ) : (
                          <span className="automation-inline-hint">
                            {cli
                              ? zh
                                ? "留空仅启用 30 分钟无进展保护（活跃执行不中断）；填写则限制总时长（最高 1440 分钟，到时自动收敛）"
                                : "Blank only stops 30m idle stalls (active runs continue); set up to 1440 min to cap duration with partial wrap-up"
                              : zh
                                ? "留空默认 5 分钟，最高 1440 分钟"
                                : "Defaults to 5 min (max 1440)"}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </ForgeForm>
              ) : !current ? (
                <>
                  {loaded && !items.length ? (
                    <div className="automation-empty">
                      <span className="automation-empty-icon" aria-hidden="true">
                        <WorkspaceIcon name="loop" />
                      </span>
                      <strong>
                        {zh ? "还没有自动化任务" : "No automations yet"}
                      </strong>
                      <p>
                        {zh
                          ? "按间隔、每天或每周固定时间自动巡检项目、汇报进展或提出可执行建议。创建后可随时试运行或暂停。"
                          : "Schedule recurring checks on an interval, daily, or weekly cadence. Run on demand or pause anytime."}
                      </p>
                    </div>
                  ) : null}
                  {items.length > 0 ? (
                    <div className="automation-list">
                      {items.map((item) => {
                        const itemRunning =
                          Boolean(item.running) ||
                          item.runs.some((r) => r.status === "running");
                        const latestRun = item.runs[0];
                        const latestTone = latestRun && automationStatusTone[latestRun.status];
                        const latestLabel = latestRun
                          ? `${copy.automationStatus[latestRun.status]} · ${time(latestRun.startedAt)}`
                          : "";
                        const cardStateClass = itemRunning
                          ? " is-running"
                          : item.unread > 0
                            ? " has-unread"
                            : !item.enabled
                              ? " is-paused"
                              : "";
                        return (
                          <article
                            className={`automation-list-item${cardStateClass}`}
                            key={item.id}
                          >
                            <div className="automation-list-head">
                              <div className="automation-card-title-row">
                                <strong className="automation-list-title">
                                  {item.config.name}
                                </strong>
                                <StatusBadge
                                  pulse={itemRunning}
                                  showBeacon={itemRunning || item.enabled}
                                  tone={
                                    itemRunning
                                      ? "info"
                                      : item.enabled
                                        ? "success"
                                        : "neutral"
                                  }
                                >
                                  {itemRunning
                                    ? copy.running
                                    : item.enabled
                                      ? zh
                                        ? "已启用"
                                        : "Active"
                                      : zh
                                        ? "已暂停"
                                        : "Paused"}
                                </StatusBadge>
                                {item.unread > 0 ? (
                                  <StatusBadge showBeacon={false} tone="ember">
                                    {zh
                                      ? `${item.unread} 条新提醒`
                                      : `${item.unread} new`}
                                  </StatusBadge>
                                ) : null}
                              </div>
                              {onOpenStage ? (
                                <ForgeButton
                                  className={`automation-open-stage-btn${
                                    item.unread > 0 ? " has-unread" : ""
                                  }`}
                                  size="sm"
                                  trailingIcon={<WorkspaceIcon name="arrow" />}
                                  onClick={() => {
                                    setOpen(false);
                                    onOpenStage(item.id);
                                  }}
                                >
                                  {zh ? "打开详情" : "Open view"}
                                </ForgeButton>
                              ) : null}
                            </div>

                            <div className="automation-list-meta">
                              <span className="automation-meta-chip">
                                <WorkspaceIcon name="loop" />
                                <span>{scheduleSummary(item.config)}</span>
                              </span>
                              {item.enabled ? (
                                <span className="automation-meta-item">
                                  {(zh ? "下次 " : "Next ") + time(item.nextAt)}
                                </span>
                              ) : null}
                              <span
                                className={`automation-mode-pill${
                                  item.config.mode === "execute" ? " is-execute" : ""
                                }`}
                              >
                                {modeLabel(item.config.mode)}
                              </span>
                              {item.config.collaborators && item.config.collaborators.length > 1 ? (
                                <span className="automation-mode-pill automation-team-pill">
                                  {formatCollaborationBadge(
                                    item.config.collaborationMode,
                                    item.config.collaborators.length,
                                    zh
                                  )}
                                </span>
                              ) : null}
                              <SavedAutomationPermissions locale={locale} sandbox={item.effectiveCodexSandbox} />
                              {latestRun ? (
                                <span className="automation-meta-item automation-meta-last-run">
                                  <StatusBeacon
                                    pulse={latestRun.status === "running"}
                                    size="sm"
                                    tone={latestTone}
                                  />
                                  <span>{latestLabel}</span>
                                </span>
                              ) : null}
                            </div>

                            <p className="automation-goal-preview">
                              {item.config.goal}
                            </p>

                            <div className="automation-list-footer">
                              <ForgeButton
                                className="automation-history-btn"
                                leadingIcon={<WorkspaceIcon name="history" />}
                                size="sm"
                                onClick={() => {
                                  reset();
                                  select(item.id);
                                }}
                              >
                                <span>
                                  {copy.runHistory} · {item.runs.length}
                                </span>
                                {item.unread > 0 ? (
                                  <span
                                    aria-hidden="true"
                                    className="automation-history-dot"
                                  />
                                ) : null}
                              </ForgeButton>

                              <div className="automation-list-controls">
                                <ForgeButton
                                  leadingIcon={<WorkspaceIcon name="quick" />}
                                  size="sm"
                                  disabled={busy || itemRunning}
                                  onClick={() => {
                                    select(item.id);
                                    void submit({ op: "run", id: item.id });
                                  }}
                                >
                                  {zh ? "立即执行" : "Run now"}
                                </ForgeButton>
                                <ForgeButton
                                  size="sm"
                                  disabled={busy}
                                  onClick={() =>
                                    void submit({
                                      op: "enable",
                                      id: item.id,
                                      enabled: !item.enabled
                                    })
                                  }
                                >
                                  {item.enabled
                                    ? zh
                                      ? "暂停"
                                      : "Pause"
                                    : zh
                                      ? "恢复"
                                      : "Resume"}
                                </ForgeButton>
                                <ForgeButton
                                  leadingIcon={<WorkspaceIcon name="pen" />}
                                  size="sm"
                                  disabled={busy || itemRunning}
                                  onClick={() => startEdit(item)}
                                >
                                  {zh ? "编辑" : "Edit"}
                                </ForgeButton>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="forge-form-summary-strip automation-detail-strip">
                    <div className="automation-card-title-row">
                      <StatusBadge
                        pulse={Boolean(running)}
                        showBeacon={Boolean(running) || current.enabled}
                        tone={
                          running
                            ? "info"
                            : current.enabled
                              ? "success"
                              : "neutral"
                        }
                      >
                        {running
                          ? copy.running
                          : current.enabled
                            ? zh
                              ? "已启用"
                              : "Active"
                            : zh
                              ? "已暂停"
                              : "Paused"}
                      </StatusBadge>
                      <strong>{scheduleSummary(current.config)}</strong>
                      <span>· {modeLabel(current.config.mode)}</span>
                      {current.config.collaborators && current.config.collaborators.length > 1 ? (
                        <span className="automation-mode-pill automation-team-pill">
                          {formatCollaborationBadge(
                            current.config.collaborationMode,
                            current.config.collaborators.length,
                            zh
                          )}
                        </span>
                      ) : null}
                      <SavedAutomationPermissions locale={locale} sandbox={current.effectiveCodexSandbox} />
                    </div>
                    <span>
                      {current.enabled
                        ? (zh ? "下次 " : "Next ") + time(current.nextAt)
                        : zh
                          ? "已暂停"
                          : "Paused"}
                    </span>
                  </div>

                  <div className="automation-goal-box">
                    <p>{current.config.goal}</p>
                  </div>

                  <div className="automation-actions">
                    {running ? (
                      <ForgeButton
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        onClick={() => submit({ op: "cancel", id: selected })}
                      >
                        {zh ? "停止运行" : "Stop run"}
                      </ForgeButton>
                    ) : (
                      <ForgeButton
                        size="sm"
                        variant="ember"
                        disabled={busy}
                        onClick={() => submit({ op: "run", id: selected })}
                      >
                        {zh ? "立即执行" : "Run now"}
                      </ForgeButton>
                    )}
                    <ForgeButton
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        submit({ op: "enable", id: selected, enabled: !current.enabled })
                      }
                    >
                      {current.enabled
                        ? zh
                          ? "暂停"
                          : "Pause"
                        : zh
                          ? "恢复"
                          : "Resume"}
                    </ForgeButton>
                    <ForgeButton
                      size="sm"
                      disabled={busy || running}
                      onClick={() => startEdit(current)}
                    >
                      {zh ? "编辑" : "Edit"}
                    </ForgeButton>
                    {onOpenStage ? (
                      <ForgeButton
                        size="sm"
                        onClick={() => {
                          setOpen(false);
                          onOpenStage(current.id);
                        }}
                      >
                        {zh ? "在主视图查看" : "Open full view"}
                      </ForgeButton>
                    ) : null}
                    <ForgeButton
                      size="sm"
                      variant="danger"
                      disabled={busy || running}
                      onClick={() => remove(true)}
                    >
                      {zh ? "删除" : "Delete"}
                    </ForgeButton>
                  </div>

                  {removing && (
                    <ForgeAlert tone="warning">
                      {zh
                        ? "永久删除此任务和全部执行历史？"
                        : "Delete this automation and all its runs permanently?"}
                      <div className="automation-actions">
                        <ForgeButton disabled={busy} onClick={() => remove(false)}>
                          {copy.cancel}
                        </ForgeButton>
                        <ForgeButton
                          variant="danger-confirm"
                          disabled={busy || running}
                          onClick={() => submit({ op: "delete", id: selected })}
                        >
                          {zh ? "确认删除" : "Confirm delete"}
                        </ForgeButton>
                      </div>
                    </ForgeAlert>
                  )}

                  <div className="automation-history-head">
                    <strong>
                      {copy.runHistory} · {current.runs.length}
                    </strong>
                    <div className="automation-actions">
                      {!!pending.length && (
                        <ForgeButton
                          size="xs"
                          active={pendingOnly}
                          aria-pressed={pendingOnly}
                          onClick={() => setPendingOnly(!pendingOnly)}
                        >
                          {copy.attention} · {pending.length}
                        </ForgeButton>
                      )}
                      {!!current.unread && (
                        <ForgeButton
                          size="xs"
                          disabled={busy}
                          onClick={() => submit({ op: "read", id: selected })}
                        >
                          {zh ? "全部标为已读" : "Mark all read"}
                        </ForgeButton>
                      )}
                    </div>
                  </div>

                  {(pendingOnly && pending.length ? pending : current.runs).map((run) => (
                    <article key={run.id} className="automation-card automation-run-card">
                      <div className="automation-stage-run-head">
                        <div className="automation-card-title-row">
                          <StatusBadge
                            pulse={run.status === "running"}
                            tone={automationStatusTone[run.status]}
                          >
                            {copy.automationStatus[run.status]}
                          </StatusBadge>
                          {run.unread ? (
                            <StatusBadge showBeacon={false} tone="ember">
                              {zh ? "未读" : "New"}
                            </StatusBadge>
                          ) : null}
                          <strong className="automation-run-time">{time(run.startedAt)}</strong>
                        </div>
                        {run.status !== "running" && onOpenConversation ? (
                          <ForgeButton
                            size="xs"
                            variant={run.result.taskId ? "secondary" : "ember"}
                            disabled={busy}
                            onClick={() => void handleContinue(run)}
                          >
                            {run.result.taskId
                              ? zh
                                ? "打开对话"
                                : "Open conversation"
                              : zh
                                ? "继续对话"
                                : "Continue conversation"}
                          </ForgeButton>
                        ) : null}
                      </div>
                      <small>
                        {run.result.executor}
                        {run.result.codexSandbox && ` · ${copy.sandboxNames[run.result.codexSandbox]}`}
                        {run.finishedAt &&
                          ` · ${Math.max(
                            0,
                            Math.round(
                              (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000
                            )
                          )}s`}
                      </small>
                      {run.result.steps && run.result.steps.length > 0 ? (
                        <AutomationStepsBlock
                          locale={locale}
                          nowMs={Date.now()}
                          steps={run.result.steps}
                        />
                      ) : (
                        <AutomationTraceBlock
                          locale={locale}
                          running={run.status === "running"}
                          trace={run.result.trace}
                        />
                      )}
                      <p>
                        {formatAutomationRunSummary(run, locale)}
                      </p>
                      {run.result.errorDetail ? (
                        <ForgeDetails className="automation-trace-details automation-error-details">
                          <ForgeSummary className="automation-trace-summary">
                            <StatusBeacon
                              size="sm"
                              tone={isRestartInterruptedAutomationRun(run) ? "warning" : "danger"}
                            />
                            <span>
                              {isRestartInterruptedAutomationRun(run)
                                ? zh
                                  ? "查看中断前的技术日志"
                                  : "View technical log before restart"
                                : zh
                                  ? "查看错误详情"
                                  : "View error details"}
                            </span>
                          </ForgeSummary>
                          <pre className="automation-trace-detail automation-error-pre">
                            {run.result.errorDetail}
                          </pre>
                        </ForgeDetails>
                      ) : null}
                      {formatFailedAutomationHint(run, zh) ? (
                        <small>{formatFailedAutomationHint(run, zh)}</small>
                      ) : null}
                      {run.result.findings.map((f) => {
                        const decide = (decision: "task" | "requirement" | "dismiss") =>
                          submit({
                            op: "decide",
                            id: selected,
                            runId: run.id,
                            key: f.key,
                            decision,
                            workflowFileId: template || undefined
                          });
                        return (
                          <section key={f.key} className="automation-finding">
                            <strong>{f.title}</strong>
                            <p>{f.action}</p>
                            {run.result.mode === "review" ? (
                              f.decision ? (
                                <small>
                                  {f.decision === "task"
                                    ? zh
                                      ? "已创建任务"
                                      : "Task created"
                                    : f.decision === "requirement"
                                      ? zh
                                        ? "已创建需求"
                                        : "Requirement created"
                                      : zh
                                        ? "已忽略"
                                        : "Dismissed"}
                                </small>
                              ) : (
                                <div className="automation-finding-actions">
                                  <div className="automation-actions">
                                    <ForgeButton
                                      size="sm"
                                      variant="ember"
                                      disabled={busy}
                                      onClick={() => decide("task")}
                                    >
                                      {zh ? "创建任务" : "Create task"}
                                    </ForgeButton>
                                    <ForgeButton
                                      size="sm"
                                      disabled={busy}
                                      onClick={() => decide("dismiss")}
                                    >
                                      {zh ? "忽略" : "Dismiss"}
                                    </ForgeButton>
                                  </div>
                                  {templates.length > 0 ? (
                                    <div className="automation-finding-req">
                                      <label>
                                        {zh ? "工作流模板" : "Workflow template"}
                                        <ForgeSelect
                                          value={template}
                                          onChange={(e) => setTemplate(e.target.value)}
                                        >
                                          <option value="">
                                            {zh ? "选择模板" : "Choose template"}
                                          </option>
                                          {templates.map((t) => (
                                            <option key={t.id} value={t.id}>
                                              {t.name}
                                            </option>
                                          ))}
                                        </ForgeSelect>
                                      </label>
                                      <ForgeButton
                                        size="sm"
                                        disabled={busy || !template}
                                        onClick={() => decide("requirement")}
                                      >
                                        {zh ? "创建需求" : "Create requirement"}
                                      </ForgeButton>
                                    </div>
                                  ) : null}
                                </div>
                              )
                            ) : onOpenConversation ? (
                              <div className="automation-actions">
                                <ForgeButton
                                  size="xs"
                                  disabled={busy}
                                  onClick={() => void handleContinue(run, f.key)}
                                >
                                  {f.targetId
                                    ? zh
                                      ? "打开对话"
                                      : "Open conversation"
                                    : zh
                                      ? "针对此项对话"
                                      : "Discuss this"}
                                </ForgeButton>
                              </div>
                            ) : null}
                          </section>
                        );
                      })}
                    </article>
                  ))}
                </>
              )}
            </div>
          </ForgeDialog>,
          document.body
        )}
      {open && draft && teamDialogOpen ? (
        <ComposerModelsDialog
          allowDevelopment={false}
          allowUnrestrictedReadOnly
          dialogTitle={zh ? "定时任务多 Agent 协作" : "Automation multi-agent team"}
          editing
          goal={draft.goal}
          initial={buildInitialTeamSelection()}
          locale={locale}
          modelChoices={eligibleModels}
          onApply={(selection) => {
            setTeamDialogOpen(false);
            const first = selection.members[0];
            const isSimpleSingle =
              selection.members.length === 1 &&
              selection.collaborationMode === "single" &&
              first &&
              !first.model &&
              !first.effort &&
              !first.access &&
              !first.role &&
              !first.duty &&
              !first.condition &&
              !first.tokenBudget;
            if (isSimpleSingle && first) {
              edit({
                ...draft,
                collaborationMode: undefined,
                collaborators: undefined,
                modelConfigId: first.modelConfigId ?? null,
                executorType: first.executorType,
                localCliPreset: first.localCliPreset
              });
            } else {
              edit({
                ...draft,
                collaborationMode: selection.collaborationMode,
                collaborators: selection.members,
                modelConfigId: first?.modelConfigId ?? null,
                executorType: first?.executorType,
                localCliPreset: first?.localCliPreset
              });
            }
          }}
          onClose={() => setTeamDialogOpen(false)}
          onOpenSettings={() => {
            setTeamDialogOpen(false);
            setOpen(false);
            onOpenSettings?.();
          }}
          requireWritableCli={draft.mode === "execute"}
        />
      ) : null}
    </>
  );
}
