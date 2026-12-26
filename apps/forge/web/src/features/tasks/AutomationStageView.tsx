import { useEffect, useState, type KeyboardEvent } from "react";
import { formatAutomationSchedule, normalizeAutomationSchedule } from "@forge/core";
import {
  changeAutomation,
  listAutomations,
  type AutomationCommand,
  type AutomationEntry,
  type AutomationRun,
  type NodeRunTraceItem,
  type Project,
  type Task
} from "@forge/sdk";
import {
  ForgeAlert,
  ForgeButton,
  ForgeDetails,
  ForgeSelect,
  ForgeSummary,
  ForgeTextarea,
  StatusBadge,
  StatusBeacon
} from "@forge/ui";
import { getMessages, type Locale } from "../../i18n";
import { userError } from "../../shared/user-error";

type Props = {
  project: Project;
  automationId: string;
  locale: Locale;
  templates: { id: string; name: string }[];
  version: number;
  onEditAutomation: (entry: AutomationEntry) => void;
  onOpenAutomationsModal: () => void;
  onOpenConversation: (task: Task, followUp?: string) => Promise<void> | void;
  onDeleted: () => void;
};

function traceKindLabel(kind: NodeRunTraceItem["kind"], zh: boolean): string {
  if (kind === "command") return zh ? "命令" : "Command";
  if (kind === "tool_call") return zh ? "工具" : "Tool";
  if (kind === "file_change") return zh ? "文件" : "File";
  if (kind === "reasoning") return zh ? "思考" : "Reasoning";
  return zh ? "状态" : "Status";
}

export function AutomationTraceBlock({
  trace,
  running,
  locale
}: {
  trace?: NodeRunTraceItem[];
  running: boolean;
  locale: Locale;
}) {
  const zh = locale === "zh";
  const items = trace ?? [];
  if (items.length === 0) {
    return running ? (
      <div className="automation-live-empty">
        <StatusBeacon size="sm" pulse tone="info" />
        <span>
          {zh
            ? "正在执行中，实时命令与工具步骤会自动显示在这里…"
            : "Running — live commands and tool steps will appear here…"}
        </span>
      </div>
    ) : null;
  }

  return (
    <ForgeDetails className="automation-trace-details" open={running}>
      <ForgeSummary className="automation-trace-summary">
        <StatusBeacon
          size="sm"
          pulse={running}
          tone={running ? "info" : "neutral"}
        />
        <span>
          {running
            ? zh
              ? `正在执行 · 已记录 ${items.length} 个步骤`
              : `Running · ${items.length} steps`
            : zh
              ? `查看完整执行步骤 · 共 ${items.length} 步`
              : `View execution steps · ${items.length} steps`}
        </span>
      </ForgeSummary>
      <div className="automation-trace-list">
        {items.map((step, index) => (
          <div className="automation-trace-item" key={step.id || index}>
            <div className="automation-trace-item-head">
              <span className={`automation-trace-kind is-${step.kind}`}>
                {traceKindLabel(step.kind, zh)}
              </span>
              <strong>{step.title}</strong>
            </div>
            {step.detail ? (
              <pre className="automation-trace-detail">{step.detail}</pre>
            ) : null}
          </div>
        ))}
      </div>
    </ForgeDetails>
  );
}

export function AutomationStageView({
  project,
  automationId,
  locale,
  templates,
  version,
  onEditAutomation,
  onOpenAutomationsModal,
  onOpenConversation,
  onDeleted
}: Props) {
  const zh = locale === "zh";
  const copy = getMessages(locale).taskViews;
  const [item, setItem] = useState<AutomationEntry | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [continuingRunId, setContinuingRunId] = useState("");
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [template, setTemplate] = useState("");
  const [removing, setRemoving] = useState(false);
  const [followUp, setFollowUp] = useState("");

  useEffect(() => {
    let active = true;
    listAutomations(project.id, true)
      .then((entries) => {
        if (!active) return;
        const found = entries.find((entry) => entry.id === automationId) ?? null;
        setItem(found);
        setLoaded(true);
      })
      .catch((cause) => {
        if (active) {
          setError(userError(cause, locale));
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [project.id, automationId, version, revision, locale]);

  const time = (iso: string) =>
    new Date(iso).toLocaleString(zh ? "zh-CN" : "en-US", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });

  const modeLabel = (mode: AutomationEntry["config"]["mode"]) =>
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

  async function submit(command: AutomationCommand) {
    setBusy(true);
    setError("");
    try {
      const result = await changeAutomation(project.id, command);
      if (command.op === "delete") {
        onDeleted();
        return result;
      }
      setRemoving(false);
      refresh((n) => n + 1);
      return result;
    } catch (cause) {
      setError(userError(cause, locale));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleContinue(run: AutomationRun, key?: string, initialFollowUp?: string) {
    if (!item || busy) return;
    setContinuingRunId(key ? `${run.id}:${key}` : run.id);
    setBusy(true);
    setError("");
    try {
      const result = await changeAutomation(project.id, {
        op: "continue",
        id: item.id,
        runId: run.id,
        ...(key ? { key } : {})
      });
      if (result.task) {
        await onOpenConversation(result.task, initialFollowUp);
      }
      refresh((n) => n + 1);
    } catch (cause) {
      setError(userError(cause, locale));
    } finally {
      setBusy(false);
      setContinuingRunId("");
    }
  }

  async function handleFollowUpSubmit() {
    const trimmed = followUp.trim();
    if (!trimmed || !latestFinishedRun || busy) return;
    setFollowUp("");
    await handleContinue(latestFinishedRun, undefined, trimmed);
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void handleFollowUpSubmit();
    }
  }

  const running = Boolean(item?.running) || Boolean(item?.runs.some((r) => r.status === "running"));
  const latestFinishedRun = item?.runs.find((r) => r.status !== "running") ?? null;

  if (!loaded) {
    return (
      <div className="automation-stage">
        <div className="automation-stage-empty">
          <StatusBeacon size="sm" pulse tone="info" />
          <span>{zh ? "正在加载自动化任务…" : "Loading automation…"}</span>
        </div>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="automation-stage">
        <div className="automation-stage-empty">
          <p>{zh ? "未找到该自动化任务，可能已被删除。" : "Automation not found."}</p>
          <ForgeButton size="sm" onClick={onOpenAutomationsModal}>
            {zh ? "查看全部自动化任务" : "View all automations"}
          </ForgeButton>
        </div>
      </div>
    );
  }

  return (
    <div className="automation-stage" data-testid="automation-stage-view">
      <header className="automation-stage-header">
        <div className="automation-stage-title-block">
          <div className="automation-card-title-row">
            <h2>{item.config.name}</h2>
            <StatusBadge
              pulse={running}
              showBeacon={running || item.enabled}
              tone={running ? "info" : item.enabled ? "success" : "neutral"}
            >
              {running
                ? copy.running
                : item.enabled
                  ? zh
                    ? "已启用"
                    : "Active"
                  : zh
                    ? "已暂停"
                    : "Paused"}
            </StatusBadge>
          </div>
          <div className="automation-card-meta">
            <span>{formatAutomationSchedule(normalizeAutomationSchedule(item.config), locale)}</span>
            <span aria-hidden="true">·</span>
            <span>
              {item.enabled
                ? (zh ? "下次 " : "Next ") + time(item.nextAt)
                : zh
                  ? "已暂停"
                  : "Paused"}
            </span>
            <span aria-hidden="true">·</span>
            <span>{modeLabel(item.config.mode)}</span>
          </div>
        </div>

        <div className="automation-actions">
          <ForgeButton
            size="sm"
            variant="ember"
            disabled={busy || running}
            onClick={() => void submit({ op: "run", id: item.id })}
          >
            {running ? copy.running : zh ? "立即执行" : "Run now"}
          </ForgeButton>
          <ForgeButton
            size="sm"
            disabled={busy}
            onClick={() =>
              void submit({ op: "enable", id: item.id, enabled: !item.enabled })
            }
          >
            {item.enabled ? (zh ? "暂停" : "Pause") : zh ? "恢复" : "Resume"}
          </ForgeButton>
          <ForgeButton
            size="sm"
            disabled={busy || running}
            onClick={() => onEditAutomation(item)}
          >
            {zh ? "编辑" : "Edit"}
          </ForgeButton>
          <ForgeButton size="sm" variant="ghost" onClick={onOpenAutomationsModal}>
            {zh ? "全部定时任务" : "All automations"}
          </ForgeButton>
          <ForgeButton
            size="sm"
            variant="danger"
            disabled={busy || running}
            onClick={() => setRemoving(true)}
          >
            {zh ? "删除" : "Delete"}
          </ForgeButton>
        </div>
      </header>

      <div className="automation-stage-body">
        {error ? <ForgeAlert tone="danger">{error}</ForgeAlert> : null}

        {removing ? (
          <ForgeAlert tone="warning">
            {zh
              ? "永久删除此定时任务和全部执行历史？"
              : "Delete this automation and all its runs permanently?"}
            <div className="automation-actions">
              <ForgeButton size="sm" disabled={busy} onClick={() => setRemoving(false)}>
                {copy.cancel}
              </ForgeButton>
              <ForgeButton
                size="sm"
                variant="danger-confirm"
                disabled={busy || running}
                onClick={() => void submit({ op: "delete", id: item.id })}
              >
                {zh ? "确认删除" : "Confirm delete"}
              </ForgeButton>
            </div>
          </ForgeAlert>
        ) : null}

        <ForgeDetails className="automation-goal-disclosure">
          <ForgeSummary>
            <span>{zh ? "持续目标" : "Recurring goal"}</span>
          </ForgeSummary>
          <p className="automation-stage-goal-text">{item.config.goal}</p>
        </ForgeDetails>

        <div className="automation-history-head">
          <strong>
            {copy.runHistory} · {item.runs.length}
          </strong>
          {item.unread > 0 ? (
            <ForgeButton
              size="xs"
              disabled={busy}
              onClick={() => void submit({ op: "read", id: item.id })}
            >
              {zh ? "全部标为已读" : "Mark all read"}
            </ForgeButton>
          ) : null}
        </div>

        {item.runs.length === 0 ? (
          <div className="automation-empty">
            <strong>{zh ? "还没有执行记录" : "No runs yet"}</strong>
            <p>
              {zh
                ? "点击上方「立即执行」可马上跑一次，实时步骤与完整报告会显示在这里。"
                : "Click Run now above to trigger a run and inspect live steps and full results here."}
            </p>
          </div>
        ) : (
          <div className="automation-stage-runs">
            {item.runs.map((run) => {
              const isRunActive = run.status === "running";
              const isContinuing = continuingRunId === run.id;
              return (
                <article
                  key={run.id}
                  className={`automation-stage-run${isRunActive ? " is-running" : ""}`}
                >
                  <div className="automation-stage-run-head">
                    <div className="automation-card-title-row">
                      <StatusBadge
                        pulse={isRunActive}
                        tone={
                          isRunActive
                            ? "info"
                            : run.status === "failed"
                              ? "danger"
                              : "success"
                        }
                      >
                        {isRunActive
                          ? copy.running
                          : run.status === "failed"
                            ? zh
                              ? "失败"
                              : "Failed"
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
                    </div>

                    {!isRunActive ? (
                      <ForgeButton
                        size="sm"
                        variant={run.result.taskId ? "secondary" : "ember"}
                        disabled={busy}
                        onClick={() => void handleContinue(run)}
                      >
                        {isContinuing
                          ? zh
                            ? "正在打开…"
                            : "Opening…"
                          : run.result.taskId
                            ? zh
                              ? "打开完整对话"
                              : "Open conversation"
                            : zh
                              ? "继续对话"
                              : "Continue conversation"}
                      </ForgeButton>
                    ) : null}
                  </div>

                  <AutomationTraceBlock
                    locale={locale}
                    running={isRunActive}
                    trace={run.result.trace}
                  />

                  {run.result.summary ? (
                    <p className="automation-stage-summary">
                      {run.status === "failed"
                        ? userError(run.result.summary, locale)
                        : run.result.summary}
                    </p>
                  ) : null}

                  {run.status === "failed" && run.result.mode === "execute" ? (
                    <small>
                      {zh
                        ? "重试前请检查工作区是否已有变更。"
                        : "Check for workspace changes before retrying."}
                    </small>
                  ) : null}

                  {run.result.findings.length > 0 ? (
                    <div className="automation-stage-findings">
                      {run.result.findings.map((finding) => {
                        const decide = (decision: "task" | "requirement" | "dismiss") =>
                          void submit({
                            op: "decide",
                            id: item.id,
                            runId: run.id,
                            key: finding.key,
                            decision,
                            workflowFileId: template || undefined
                          });
                        const findingContinuing =
                          continuingRunId === `${run.id}:${finding.key}`;
                        return (
                          <section className="automation-finding" key={finding.key}>
                            <strong>{finding.title}</strong>
                            <p>{finding.action}</p>
                            <div className="automation-finding-actions">
                              <div className="automation-actions">
                                <ForgeButton
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void handleContinue(run, finding.key)}
                                >
                                  {findingContinuing
                                    ? zh
                                      ? "正在打开…"
                                      : "Opening…"
                                    : finding.targetId
                                      ? zh
                                        ? "打开对话"
                                        : "Open conversation"
                                      : zh
                                        ? "针对此项对话"
                                        : "Discuss this"}
                                </ForgeButton>

                                {run.result.mode === "review" ? (
                                  finding.decision ? (
                                    <small>
                                      {finding.decision === "task"
                                        ? zh
                                          ? "已创建任务"
                                          : "Task created"
                                        : finding.decision === "requirement"
                                          ? zh
                                            ? "已创建需求"
                                            : "Requirement created"
                                          : zh
                                            ? "已忽略"
                                            : "Dismissed"}
                                    </small>
                                  ) : (
                                    <>
                                      <ForgeButton
                                        size="sm"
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
                                    </>
                                  )
                                ) : null}
                              </div>

                              {run.result.mode === "review" &&
                              !finding.decision &&
                              templates.length > 0 ? (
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
                          </section>
                        );
                      })}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {latestFinishedRun ? (
        <div className="automation-stage-composer">
          <div className="codex-chat-composer-box automation-followup-box">
            <ForgeTextarea
              aria-label={zh ? "针对本次巡检继续对话" : "Follow up on latest run"}
              className="automation-followup-input"
              disabled={busy}
              onChange={(event) => setFollowUp(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                zh
                  ? `针对「${item.config.name}」最新一次结果继续追问或下达下一步指令…（Enter 发送）`
                  : `Ask a follow-up or give next instructions for "${item.config.name}"… (Enter to send)`
              }
              rows={2}
              value={followUp}
            />
            <div className="automation-followup-bar">
              <small>
                {latestFinishedRun.result.sessionId
                  ? zh
                    ? "将带入本次完整报告、执行步骤与 CLI 会话上下文，转入多轮对话"
                    : "Opens a full conversation thread with the report, steps, and CLI session context"
                  : zh
                    ? "将带入本次完整报告与执行步骤，转入多轮对话"
                    : "Opens a full conversation thread with the report and execution steps"}
              </small>
              <ForgeButton
                disabled={busy || !followUp.trim()}
                onClick={() => void handleFollowUpSubmit()}
                size="sm"
                variant="ember"
              >
                {busy ? (zh ? "正在转入对话…" : "Opening…") : zh ? "继续对话" : "Send follow-up"}
              </ForgeButton>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
