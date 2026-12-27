import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  automationScheduleIntervalMinutes,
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
  type Task
} from "@forge/sdk";
import type { ModelChoice } from "./task-models";
import {
  ForgeAlert,
  ForgeButton,
  ForgeCheckbox,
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
  formatFailedAutomationHint,
  formatFailedAutomationSummary,
  formatLegacyPeerWarning,
  userError
} from "../../shared/user-error";
import { AutomationSchedulePicker, getBrowserTimeZone } from "./AutomationSchedulePicker";
import { AutomationTraceBlock } from "./AutomationStageView";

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
  const [items, setItems] = useState<AutomationEntry[]>([]);
  const [selected, select] = useState("");
  const [draft, edit] = useState<AutomationConfig | null>(null);
  const [rawTimeout, setRawTimeout] = useState("");
  const [scheduleValid, setScheduleValid] = useState(true);
  const [authorized, authorize] = useState(false);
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

  const workspaceFolderName = useMemo(() => {
    if (!project.workspacePath) return "";
    const parts = project.workspacePath.replace(/\/+$/, "").split(/[\\/]/);
    return parts.at(-1) || project.workspacePath;
  }, [project.workspacePath]);

  useEffect(() => {
    let active = true;
    listAutomations(project.id, open)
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
      name: (externalDuplicate.entry.config.name + suffix).slice(0, 120),
      schedule: normalizeAutomationSchedule(externalDuplicate.entry.config)
    });
    setRawTimeout(
      externalDuplicate.entry.config.timeoutMinutes
        ? String(externalDuplicate.entry.config.timeoutMinutes)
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
    selectedModel?.executorType ?? project.defaultExecutorType;
  const resolvedLocalCliPreset =
    selectedModel?.localCliPreset ??
    (selectedModel ? null : project.defaultLocalCliPreset);
  const cli = resolvedExecutorType === "local-cli";

  const draftSchedule = useMemo(
    () =>
      draft
        ? normalizeAutomationSchedule(draft)
        : normalizeAutomationSchedule(createDefaultConfig()),
    [draft]
  );

  const executeReady =
    resolvedExecutorType === "local-cli" &&
    Boolean(getLocalCliPreset(resolvedLocalCliPreset)) &&
    Boolean(project.workspacePath);

  const timeoutValidationError = useMemo(() => {
    const trimmed = rawTimeout.trim();
    if (!trimmed) return "";
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 180) {
      return zh ? "请输入 1–180 之间的整数分钟" : "Enter a whole number from 1 to 180";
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
      (draft.mode !== "execute" || (authorized && executeReady))
  );

  const saveBlockerHint = useMemo(() => {
    if (!draft || save) return "";
    if (!scheduleValid) return zh ? "请先修正执行时间" : "Fix the schedule first";
    if (!timeoutValid) return zh ? "请修正超时时间" : "Fix the timeout first";
    if (draft.mode === "execute") {
      if (!project.workspacePath) {
        return zh ? "需先绑定项目目录" : "Bind a project workspace first";
      }
      if (!executeReady) {
        return zh ? "需指定本地 CLI 执行模型" : "Choose a Local CLI executor";
      }
      if (!authorized) {
        return zh ? "请先勾选「自动修改确认」" : "Confirm automatic edits first";
      }
    }
    return "";
  }, [draft, save, scheduleValid, timeoutValid, project.workspacePath, executeReady, authorized, zh]);

  function reset() {
    remove(false);
    setPendingOnly(false);
    edit(null);
    setRawTimeout("");
    setScheduleValid(true);
    authorize(false);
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
    authorize(
      item.config.mode === "execute" &&
        Boolean(project.workspacePath) &&
        item.config.authorizedWorkspace === project.workspacePath
    );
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
    if (!draft) return;
    if (nextMode !== "execute") {
      authorize(false);
    } else if (
      draft.authorizedWorkspace &&
      draft.authorizedWorkspace === project.workspacePath
    ) {
      authorize(true);
    }
    // When switching to auto-execute while project default is not a Local CLI, auto-pick a ready Local CLI if available.
    if (
      nextMode === "execute" &&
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

  function applyStarterPreset(preset: StarterPreset) {
    if (!draft) return;
    const schedule = preset.schedule(getBrowserTimeZone());
    authorize(false);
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

  function handleFormKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && save && !busy && draft) {
      event.preventDefault();
      void submit({
        op: "save",
        id: selected || undefined,
        config: {
          ...draft,
          schedule: draftSchedule,
          intervalMinutes: automationScheduleIntervalMinutes(draftSchedule)
        },
        authorize: draft.mode === "execute" ? project.workspacePath ?? undefined : undefined
      });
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
              if (!busy) setOpen(false);
            }}
            footer={
              draft ? (
                <div className="forge-dialog__footer-split">
                  {saveBlockerHint ? (
                    <span className="automation-footer-hint">{saveBlockerHint}</span>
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
                        onClick={() => {
                          if (!draft || !save || busy) return;
                          void submit({
                            op: "save",
                            runNow: true,
                            config: {
                              ...draft,
                              schedule: draftSchedule,
                              intervalMinutes: automationScheduleIntervalMinutes(draftSchedule)
                            },
                            authorize:
                              draft.mode === "execute"
                                ? project.workspacePath ?? undefined
                                : undefined
                          });
                        }}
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
                    if (save && !busy) {
                      void submit({
                        op: "save",
                        id: selected || undefined,
                        config: {
                          ...draft,
                          schedule: draftSchedule,
                          intervalMinutes: automationScheduleIntervalMinutes(draftSchedule)
                        },
                        authorize:
                          draft.mode === "execute"
                            ? project.workspacePath ?? undefined
                            : undefined
                      });
                    }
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
                        {cli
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

                    <label>
                      {zh ? "执行模型" : "Executor"}
                      <ForgeSelect
                        value={selectedModel?.id ?? ""}
                        onChange={(e) => {
                          const model = models.find((m) => m.id === e.target.value);
                          edit({
                            ...draft,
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
                    <small>
                      {cli
                        ? zh
                          ? "可查看当前项目代码；能否联网取决于该 CLI 的本机配置。"
                          : "Can read project files; tool and network access depend on your local CLI setup."
                        : zh
                          ? "纯对话模型，无法查看本地项目文件，也不能联网。"
                          : "Text-only model without local workspace access or live web search."}
                    </small>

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

                    {draft.mode === "execute" ? (
                      <div
                        className={`automation-auth-card${
                          authorized && executeReady ? " is-confirmed" : ""
                        }`}
                      >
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
                                  : zh
                                    ? "需要在上方「执行模型」里选一个可用的本地 CLI。"
                                    : "Choose a ready Local CLI executor above first."}
                              </span>
                            </div>
                            {project.workspacePath &&
                            !executeReady &&
                            firstReadyLocalCli ? (
                              <ForgeButton
                                size="xs"
                                onClick={() => {
                                  edit({
                                    ...draft,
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
                            <div className="automation-auth-head">
                              <strong>{zh ? "自动修改确认" : "Confirm automatic edits"}</strong>
                              <span className="automation-auth-badge">
                                {authorized
                                  ? zh
                                    ? "已确认"
                                    : "Confirmed"
                                  : zh
                                    ? "勾选后可保存"
                                    : "Required to save"}
                              </span>
                            </div>
                            <p className="automation-auth-desc">
                              {zh
                                ? "到点触发时会在下面目录中按目标自主检查、修改文件并运行所需命令，执行前不再逐次询问："
                                : "Scheduled runs can inspect, edit files, and run commands in this folder end-to-end without asking each time:"}
                            </p>
                            <div className="automation-auth-path">
                              <strong>{workspaceFolderName}</strong>
                              <code>{project.workspacePath}</code>
                            </div>
                            <label className="automation-auth-check">
                              <ForgeCheckbox
                                checked={authorized}
                                onChange={(e) => authorize(e.target.checked)}
                              />
                              <span>
                                {zh
                                  ? "我已了解风险，允许定时修改这个目录"
                                  : "I understand and allow scheduled changes to this folder"}
                              </span>
                            </label>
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
                        {zh ? "单次超时上限（可选）" : "Run timeout (optional)"}
                      </span>
                      <div className="automation-interval-custom">
                        <ForgeInput
                          aria-invalid={Boolean(timeoutValidationError) || undefined}
                          aria-label={zh ? "单次超时分钟数" : "Timeout in minutes"}
                          className="automation-interval-number"
                          inputMode="numeric"
                          max={180}
                          min={1}
                          placeholder={cli ? "30" : "5"}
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
                            if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 180) {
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
                                ? "留空默认 30 分钟，最高 180 分钟"
                                : "Defaults to 30 min (max 180)"
                              : zh
                                ? "留空默认 5 分钟，最高 180 分钟"
                                : "Defaults to 5 min (max 180)"}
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
                        const latestTone =
                          latestRun?.status === "running"
                            ? "info"
                            : latestRun?.status === "failed"
                              ? "danger"
                              : latestRun?.status === "cancelled"
                                ? "neutral"
                                : "success";
                        const latestLabel = latestRun
                          ? latestRun.status === "running"
                            ? zh
                              ? "正在执行"
                              : "Running now"
                            : latestRun.status === "failed"
                              ? zh
                                ? `最近失败 ${time(latestRun.startedAt)}`
                                : `Last failed ${time(latestRun.startedAt)}`
                              : latestRun.status === "cancelled"
                                ? zh
                                  ? `最近已停止 ${time(latestRun.startedAt)}`
                                  : `Last stopped ${time(latestRun.startedAt)}`
                                : zh
                                  ? `最近成功 ${time(latestRun.startedAt)}`
                                  : `Last ok ${time(latestRun.startedAt)}`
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
                            tone={
                              run.status === "running"
                                ? "info"
                                : run.status === "failed"
                                  ? "danger"
                                  : run.status === "cancelled"
                                    ? "neutral"
                                    : "success"
                            }
                          >
                            {run.status === "running"
                              ? copy.running
                              : run.status === "failed"
                                ? zh
                                  ? "失败"
                                  : "Failed"
                                : run.status === "cancelled"
                                  ? zh
                                    ? "已停止"
                                    : "Stopped"
                                  : zh
                                    ? "成功"
                                    : "Succeeded"}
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
                        {run.finishedAt &&
                          ` · ${Math.max(
                            0,
                            Math.round(
                              (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000
                            )
                          )}s`}
                      </small>
                      <AutomationTraceBlock
                        locale={locale}
                        running={run.status === "running"}
                        trace={run.result.trace}
                      />
                      <p>
                        {run.status === "failed"
                          ? formatFailedAutomationSummary(run, locale)
                          : run.result.summary}
                      </p>
                      {run.status === "failed" && run.result.errorDetail ? (
                        <ForgeDetails className="automation-trace-details automation-error-details">
                          <ForgeSummary className="automation-trace-summary">
                            <StatusBeacon size="sm" tone="danger" />
                            <span>{zh ? "查看错误详情" : "View error details"}</span>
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
    </>
  );
}
