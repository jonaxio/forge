import { useEffect, useRef, useState, type ReactNode } from "react";
import { parseTaskImages, taskImageUrl } from "@forge/sdk";
import type { NodeRun, Task, WorkflowRunWithNodes } from "@forge/sdk";
import {
  DiagnosticCallout,
  ForgeButton,
  ForgeDetails,
  ForgeHint,
  ForgeSummary,
  SegmentedControl,
  StatusBadge,
  StatusBeacon
} from "@forge/ui";
import { getMessages } from "../../i18n";
import { userError } from "../../shared/user-error";
import { ModelLogo } from "../../shared/components/ModelLogo";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";
import { MarkdownMessage } from "../../shared/components/MarkdownMessage";
import {
  readNodeAssignment,
  readNodeExecutorLabel,
  executionMembers,
  formatNodeRoleLabel,
  formatChatTime,
  formatDuration,
  ExecutionTraceSection,
  VerificationOutputSection,
  nodeRole
} from "./TaskExecutionTrace";
import { getStatusText, getStatusTone, renderTaskModelSummary } from "./task-presentation";
import { readLocal, saveLocal } from "./task-drafts";
import { reviewLayout } from "./TaskReview";
import { parseDecisionPrompt } from "./decision-cards";
import { TaskDecisionCard } from "./TaskDecisionCard";
import { nativeResumeCommand } from "./native-session";
import { readAutomationTaskReport } from "./automation-task-report";
import { AutomationTraceBlock } from "./AutomationStageView";

export type OptimisticConversationTurn = {
  id: string;
  text: string;
  imageCount?: number;
  recipient?: string;
  createdAt: string;
  queued?: boolean;
};

export const USER_MESSAGE_COLLAPSE_CHARS = 640;
export const USER_MESSAGE_COLLAPSE_LINES = 14;
const USER_MESSAGE_PREVIEW_CHARS = 320;
const USER_MESSAGE_PREVIEW_LINES = 6;

export function shouldCollapseUserMessage(text: string): boolean {
  return (
    text.length > USER_MESSAGE_COLLAPSE_CHARS ||
    text.split(/\r?\n/).length > USER_MESSAGE_COLLAPSE_LINES
  );
}

export function buildUserMessagePreview(text: string): string {
  const lines = text.split(/\r?\n/);
  let preview = lines.slice(0, USER_MESSAGE_PREVIEW_LINES).join("\n");
  if (preview.length > USER_MESSAGE_PREVIEW_CHARS) {
    preview = preview.slice(0, USER_MESSAGE_PREVIEW_CHARS);
  }
  return `${preview.trimEnd()}…`;
}

export function TaskConversation({
  scope, locale, selectedTask, selectedRuns, optimisticTurn = null, isBusy, onRetry, onSubmitDecision,
  onFillDecision, onWithdraw, onClearQueue, onResumeQueue, evidenceRunId, onToggleEvidence, children
}: {
  scope: string;
  locale: "zh" | "en";
  selectedTask: Task;
  selectedRuns: WorkflowRunWithNodes[];
  optimisticTurn?: OptimisticConversationTurn | null;
  isBusy: boolean;
  onRetry: (task: Task, feedback?: string) => void;
  onSubmitDecision?: (reply: string) => void;
  onFillDecision?: (reply: string) => void;
  onWithdraw?: (index: number) => Promise<boolean>;
  onClearQueue?: () => Promise<boolean>;
  onResumeQueue?: () => void;
  evidenceRunId?: string;
  onToggleEvidence?: (runId: string, trigger: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  const isZh = locale === "zh";
  const hints = getMessages(locale).receiptHints;
  const views = getMessages(locale).taskViews;
  const preparingLabel = selectedTask.collaborationMode === "smart" ? views.smart : renderTaskModelSummary(selectedTask);
  const [viewByRun, setViewByRun] = useState<Record<string, string>>({});
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [resumeCopyError, setResumeCopyError] = useState<string | null>(null);
  const [expandedMessageIds, setExpandedMessageIds] = useState<Record<string, boolean>>({});
  const queueRef = useRef<HTMLElement>(null);
  const [runningNowMs, setRunningNowMs] = useState<number>(() => Date.now());
  const latestRun = selectedRuns.at(-1) ?? null;
  const pending = selectedTask.execution?.pending ?? [];
  const inlineReview = reviewLayout(selectedTask, latestRun) === "inline";
  const hasRunningNode = Boolean(
    selectedTask?.status === "running" ||
      latestRun?.nodeRuns.some((node) => node.status === "running")
  );
  const latestRunScrollSignature = `${latestRun
    ? `${latestRun.workflowRun.id}:${latestRun.workflowRun.status}:${latestRun.nodeRuns
        .map(
          (n) =>
            `${n.status}:${n.output?.length ?? 0}:${n.trace?.length ?? 0}:${n.errorMessage?.length ?? 0}`
        )
        .join("|")}`
    : ""}:${optimisticTurn?.id ?? ""}:${pending.length}`;
  useEffect(() => {
    if (!hasRunningNode || typeof window === "undefined") {
      return undefined;
    }
    setRunningNowMs(Date.now());
    const interval = window.setInterval(() => {
      setRunningNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [hasRunningNode]);

  useEffect(() => {
    const stream = messagesEndRef.current?.closest(".codex-thread-scroll");
    if (!stream) return;
    const top = readLocal<number | null>(scope + ":scroll:" + selectedTask.id, null);
    stream.scrollTop = top ?? stream.scrollHeight;
  }, [scope, latestRunScrollSignature, selectedRuns.length, selectedTask?.id]);

  function didNotRun(node: NodeRun, run: WorkflowRunWithNodes["workflowRun"]) {
    return node.status === "queued" && (run.status === "failed" || run.status === "cancelled");
  }

  function renderEvidenceButton(runId: string) {
    return onToggleEvidence && (
      <ForgeButton variant="ghost" type="button" size="sm" aria-pressed={evidenceRunId === runId}
        onClick={event => onToggleEvidence(runId, event.currentTarget)}>
        <WorkspaceIcon name="checklist" />{views.evidence}
      </ForgeButton>
    );
  }

  function renderReviewer(run: WorkflowRunWithNodes["workflowRun"]) {
    const reviewer = readNodeAssignment(run, "reviewer");
    return reviewer?.executorLabel && (
      <span className="team-reviewer">
        <span aria-hidden="true">→</span>
        <ModelLogo brand={reviewer.localCliPreset ?? reviewer.modelProvider} />
        {reviewer.executorLabel.replace(/^Local CLI\s*·\s*/, "")} · {isZh ? "评审" : "Reviewer"}
      </span>
    );
  }

  function renderNodeRunCard(
    nodeRun: NodeRun,
    workflowRun: WorkflowRunWithNodes["workflowRun"],
    index: number,
    total: number
  ) {
    const modelLabel = readNodeExecutorLabel(workflowRun, nodeRun);
    const assignment = readNodeAssignment(workflowRun, nodeRun.nodeId);
    const roleLabel = nodeRole(workflowRun, nodeRun, selectedTask, index, total, isZh);
    const isRunning = nodeRun.status === "running";
    const isCopied = copiedMessageId === nodeRun.id;
    const durationLabel = formatDuration(
      nodeRun.startedAt,
      nodeRun.finishedAt,
      isRunning ? runningNowMs : null
    );

    return (
      <article
        className={`codex-node-card status-${nodeRun.status}`}
        key={nodeRun.id}
      >
        <header className="codex-node-card-header">
          <div className="codex-node-card-title">
            <ModelLogo brand={assignment?.localCliPreset ?? assignment?.modelProvider}
              fallback={<WorkspaceIcon name={nodeRun.nodeId === "merge" ? "fork" : "tasks"} />} />
            <span>{modelLabel}</span>
            {index === total - 1 && nodeRun.nodeId === "execute" && renderReviewer(workflowRun)}
          </div>
          <div className="codex-node-card-meta">
            {durationLabel ? (
              <ForgeHint className="codex-duration-tag" hint={hints.duration}>{durationLabel}</ForgeHint>
            ) : null}
            {nodeRun.attemptCount && nodeRun.attemptCount > 1 ? (
              <span className="orca-mode-tag">
                {isZh ? `第 ${nodeRun.attemptCount} 次尝试` : `Try #${nodeRun.attemptCount}`}
              </span>
            ) : null}
            {nodeRun.output ? (
              <ForgeButton
                variant="custom"
                aria-label={isZh ? "复制回复" : "Copy reply"}
                className={`codex-chat-copy-btn codex-node-copy-btn${isCopied ? " is-copied" : ""}`}
                onClick={() => void handleCopyMessage(nodeRun.id, nodeRun.output!)}
                type="button"
              >
                {isCopied
                  ? isZh
                    ? "✓ 已复制"
                    : "✓ Copied"
                  : isZh
                    ? "复制"
                    : "Copy"}
              </ForgeButton>
            ) : null}
            <span className="team-node-state">
              <StatusBeacon size="sm" tone={getStatusTone(nodeRun.status)} pulse={isRunning} />
              {didNotRun(nodeRun, workflowRun) ? views.notRun : getStatusText(nodeRun.status, isZh)}
            </span>
          </div>
        </header>
        <strong className="team-node-role">{roleLabel}</strong>

        {nodeRun.errorMessage ? (
          <DiagnosticCallout
            message={userError(nodeRun.errorMessage, locale)}
            title={isZh ? "节点执行异常" : "Node execution error"}
          />
        ) : null}

        <ExecutionTraceSection
          isRunning={isRunning}
          isZh={isZh}
          nodeStatus={nodeRun.status}
          trace={nodeRun.trace ?? []}
        />

        <VerificationOutputSection
          verificationOutput={nodeRun.verificationOutput}
          isZh={isZh}
        />

        <div className="codex-node-card-body">
          {nodeRun.output ? (
            <MarkdownMessage
              content={nodeRun.output}
              isStreaming={isRunning}
              locale={locale}
            />
          ) : (
            <span className="team-node-placeholder">
              {isRunning
                ? isZh ? "正在准备输出…" : "Preparing output…"
                : didNotRun(nodeRun, workflowRun) ? views.stoppedRun
                : nodeRun.status === "queued"
                  ? isZh ? "等待开始" : "Waiting to start"
                  : isZh ? "暂无输出" : "No output"}
            </span>
          )}
        </div>
      </article>
    );
  }

  async function handleCopyMessage(messageId: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessageId(messageId);
      setTimeout(() => {
        setCopiedMessageId((current) => (current === messageId ? null : current));
      }, 1800);
      return true;
    } catch {
      return false;
    }
  }

  function toggleUserMessage(messageKey: string) {
    setExpandedMessageIds((current) => ({
      ...current,
      [messageKey]: !current[messageKey]
    }));
  }

  function renderSingleAssistantBubble(
    nodeRun: NodeRun,
    workflowRun: WorkflowRunWithNodes["workflowRun"],
    task: Task,
    isLatestTurn: boolean
  ) {
    const { started, standby } = executionMembers(workflowRun, [nodeRun]);
    const modelLabel = started.length > 1 ? started.join(" → ") : readNodeExecutorLabel(workflowRun, nodeRun);
    const timeLabel = formatChatTime(
      nodeRun.finishedAt || nodeRun.startedAt || workflowRun.updatedAt
    );
    const isRunning = nodeRun.status === "running";
    const isThinking = isRunning || (nodeRun.status === "queued" && !didNotRun(nodeRun, workflowRun));
    const durationLabel = formatDuration(
      nodeRun.startedAt,
      nodeRun.finishedAt,
      isRunning ? runningNowMs : null
    );
    const isCopied = copiedMessageId === nodeRun.id;
    const trace = nodeRun.trace ?? [];
    const report = !workflowRun.hasDirectPlan && nodeRun.output ? readAutomationTaskReport(nodeRun.output) : null;
    const reportTone = report
      ? report.status === "partial" || report.status === "blocked"
        ? "warning"
        : getStatusTone(report.status)
      : null;
    const diagnosticMessage = nodeRun.errorMessage
      ? userError(nodeRun.errorMessage, locale)
      : !report &&
          (nodeRun.status === "failed" || nodeRun.status === "blocked") &&
          !nodeRun.reviewFeedback?.trim()
        ? nodeRun.status === "blocked"
          ? isZh
            ? "执行已阻塞，但未返回具体原因。请展开执行步骤查看详情或重试。"
            : "Execution was blocked without a specific reason. Inspect execution steps or retry."
          : isZh
            ? "执行失败，但未返回具体错误信息。请展开执行步骤查看详情或重试。"
            : "Execution failed without an error message. Inspect execution steps or retry."
        : null;
    const resumeCommand = isLatestTurn && !report ? nativeResumeCommand(task, workflowRun, nodeRun) : null;
    const resumeCopyId = `${nodeRun.id}-resume`;
    const decisionPrompt =
      isLatestTurn &&
      nodeRun.status === "succeeded" &&
      task.status !== "running" &&
      Boolean(onSubmitDecision) &&
      !report && nodeRun.output
        ? parseDecisionPrompt(nodeRun.output)
        : null;

    return (
      <div
        className={`codex-chat-row is-assistant status-${nodeRun.status}`}
        key={nodeRun.id}
      >
        <div
          className={`codex-chat-bubble is-assistant${
            isThinking ? " is-running" : ""
          }`}
        >
          <div className="codex-chat-meta">
            <div className="codex-chat-sender">
              <StatusBeacon
                pulse={isRunning}
                size="sm"
                tone={reportTone ?? getStatusTone(nodeRun.status)}
              />
              <strong>{modelLabel}</strong>
              {standby.length > 0 && <span className="team-reviewer">
                {workflowRun.status === "running" ? views.standby : views.unused} · {standby.join(" · ")}
              </span>}
              {renderReviewer(workflowRun)}
              {nodeRun.sessionId && !resumeCommand ? (
                <ForgeHint
                  className="codex-session-pill"
                  hint={
                    isZh
                      ? `原生会话 ${nodeRun.sessionId}`
                      : `Native session ${nodeRun.sessionId}`
                  }
                >
                  {isZh ? "原生会话" : "Session"}
                </ForgeHint>
              ) : null}
              {nodeRun.attemptCount && nodeRun.attemptCount > 1 ? (
                <span className="codex-chat-mini-tag">
                  {isZh
                    ? `第 ${nodeRun.attemptCount} 次尝试`
                    : `Try #${nodeRun.attemptCount}`}
                </span>
              ) : null}
            </div>
            <div className="codex-chat-meta-right">
              {durationLabel ? (
                <ForgeHint
                  hint={hints.duration}
                  className="codex-duration-tag"
                  data-testid={`node-duration-${nodeRun.id}`}
                >
                  {durationLabel}
                </ForgeHint>
              ) : null}
              {nodeRun.output ? (
                <ForgeButton variant="custom"
                  aria-label={isZh ? "复制回复" : "Copy reply"}
                  className={`codex-chat-copy-btn${isCopied ? " is-copied" : ""}`}
                  onClick={() =>
                    void handleCopyMessage(nodeRun.id, nodeRun.output!)
                  }
                  type="button"
                >
                  {isCopied
                    ? isZh
                      ? "✓ 已复制"
                      : "✓ Copied"
                    : isZh
                      ? "复制"
                      : "Copy"}
                </ForgeButton>
              ) : null}
              {nodeRun.status !== "succeeded" && !report ? (
                <StatusBadge tone={getStatusTone(nodeRun.status)}>
                  {didNotRun(nodeRun, workflowRun) ? views.notRun : getStatusText(nodeRun.status, isZh)}
                </StatusBadge>
              ) : null}
              {timeLabel ? (
                <span className="codex-chat-time">{timeLabel}</span>
              ) : null}
            </div>
          </div>

          {readNodeAssignment(workflowRun, "reviewer")?.executorLabel && onToggleEvidence ? (
            <div>{renderEvidenceButton(workflowRun.id)}</div>
          ) : null}

          {resumeCommand ? (
            <div className="codex-resume-action">
              <ForgeButton size="xs" variant="ghost" type="button" disabled={isBusy}
                data-forge-hint={views.resumeCommandHint}
                onClick={async () => setResumeCopyError(await handleCopyMessage(resumeCopyId, resumeCommand) ? null : resumeCopyId)}>
                {copiedMessageId === resumeCopyId ? (isZh ? "已复制" : "Copied") : views.copyResumeCommand}
              </ForgeButton>
              {resumeCopyError === resumeCopyId ? (
                <div role="status">{views.copyResumeFailed}<code>{resumeCommand}</code></div>
              ) : null}
            </div>
          ) : null}

          {diagnosticMessage && !report ? (
            <DiagnosticCallout
              action={
                isLatestTurn &&
                task.status !== "running" &&
                !isBusy ? (
                  <ForgeButton
                    className="codex-chat-retry-btn"
                    onClick={() => void onRetry(task, nodeRun.reviewFeedback?.trim() || undefined)}
                    size="xs"
                    variant="secondary"
                  >
                    {isZh ? "重试" : "Retry"}
                  </ForgeButton>
                ) : null
              }
              className="codex-chat-error"
              message={diagnosticMessage}
              title={
                task.executorType === "local-cli"
                  ? isZh
                    ? "本机 CLI 执行诊断"
                    : "Local CLI Diagnostic"
                  : isZh
                    ? "模型执行诊断"
                    : "Model Diagnostic"
              }
              tone={nodeRun.status === "blocked" ? "warning" : "danger"}
            />
          ) : null}

          {!report ? <ExecutionTraceSection
            isRunning={isRunning}
            isZh={isZh}
            nodeStatus={nodeRun.status}
            trace={trace}
          /> : null}

          {report ? (
            <article className="codex-automation-report">
              <header className="codex-automation-report-head">
                <h3>{report.title}</h3>
                <div className="codex-automation-report-meta">
                  <StatusBadge tone={reportTone ?? getStatusTone(report.status)}>
                    {views.automationStatus[report.status]}
                  </StatusBadge>
                  <time dateTime={report.startedAt}>
                    {new Intl.DateTimeFormat(isZh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(report.startedAt))}
                  </time>
                </div>
              </header>
              <div className="automation-report-prose"><MarkdownMessage content={report.body} locale={locale} /></div>
              {report.goal ? (
                <ForgeDetails className="codex-automation-report-goal">
                  <ForgeSummary>{views.automationGoal}</ForgeSummary>
                  <MarkdownMessage content={report.goal} locale={locale} />
                </ForgeDetails>
              ) : null}
              <AutomationTraceBlock running={false} locale={locale} trace={trace} />
              {nodeRun.errorMessage && report.status !== "partial" && isLatestTurn && task.status !== "running" && !isBusy ? (
                <div><ForgeButton size="xs" variant="secondary" onClick={() => onRetry(task, nodeRun.reviewFeedback?.trim() || undefined)}>
                  {isZh ? "重试" : "Retry"}
                </ForgeButton></div>
              ) : null}
            </article>
          ) : nodeRun.output ? (
            <div className="codex-chat-body">
              <MarkdownMessage
                content={nodeRun.output}
                hideDecisionBlock={decisionPrompt?.source === "protocol"}
                isStreaming={isRunning}
                locale={locale}
              />
            </div>
          ) : isThinking ? (
            <div className="codex-chat-thinking">
              <span className="codex-thinking-wave" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <span>
                {trace.length > 0
                  ? isZh
                    ? `${modelLabel} 正在执行工具并生成回复...`
                    : `${modelLabel} is running tools...`
                  : isZh
                    ? `${modelLabel} 正在思考与回复...`
                    : `${modelLabel} is thinking...`}
              </span>
            </div>
          ) : !nodeRun.errorMessage ? (
            <p className="codex-chat-empty-reply">
              {didNotRun(nodeRun, workflowRun) ? views.stoppedRun : isZh ? "暂无回复内容" : "No response"}
            </p>
          ) : null}

          <VerificationOutputSection
            verificationOutput={nodeRun.verificationOutput}
            isZh={isZh}
          />
          {decisionPrompt && onSubmitDecision ? (
            <TaskDecisionCard
              disabled={isBusy}
              key={nodeRun.id}
              locale={locale}
              onFillComposer={onFillDecision}
              onSubmit={onSubmitDecision}
              prompt={decisionPrompt}
            />
          ) : null}
          {isLatestTurn && inlineReview && children}
        </div>
      </div>
    );
  }

  function renderUserMessageBubble(
    text: string,
    timestamp: string | null | undefined,
    verifyCommands?: string[],
    key?: string,
    queuedIndex?: number,
    teamGoal = false
  ) {
    const message = parseTaskImages(text);
    const timeLabel = formatChatTime(timestamp);
    const messageKey = key ?? `message-${message.text.slice(0, 64)}`;
    const collapsible = shouldCollapseUserMessage(message.text);
    const isExpanded = !collapsible || Boolean(expandedMessageIds[messageKey]);
    const displayedText = isExpanded
      ? message.text
      : buildUserMessagePreview(message.text);
    return (
      <div className="codex-chat-row is-user" key={key}>
        <div className={teamGoal ? "team-goal" : "codex-chat-bubble is-user"}>
          <div className="codex-chat-meta">
            <div className="codex-chat-sender">
              <strong>{teamGoal ? (isZh ? "任务目标" : "Goal") : (isZh ? "我" : "You")}</strong>
            </div>
            {queuedIndex !== undefined ? (
              <div className="codex-chat-meta-right">
                <StatusBadge showBeacon={false} tone="neutral">
                  {selectedTask.status === "running" ? views.queuedAfterRun : views.queuedUntilResumed}
                </StatusBadge>
                {onWithdraw ? <ForgeButton size="xs" variant="ghost" type="button" disabled={isBusy}
                  aria-label={views.withdrawFollowUp(queuedIndex + 1)}
                  onClick={async () => {
                    if (await onWithdraw(queuedIndex)) {
                      requestAnimationFrame(() => (queueRef.current ?? messagesEndRef.current)?.focus({ preventScroll: true }));
                    }
                  }}>
                  {views.withdraw}
                </ForgeButton> : null}
              </div>
            ) : timeLabel ? (
              <span className="codex-chat-time">{timeLabel}</span>
            ) : null}
          </div>
          <div className="codex-chat-body">
            <div
              className={`codex-user-message${collapsible && !isExpanded ? " is-collapsed" : ""}`}
              data-collapsed={collapsible && !isExpanded ? "true" : undefined}
            >
              {teamGoal && displayedText === selectedTask.title
                ? <h2>{displayedText}</h2>
                : <MarkdownMessage content={displayedText} locale={locale} />}
            </div>
            {collapsible ? (
              <div className="codex-user-message-toggle">
                <ForgeButton
                  aria-expanded={isExpanded}
                  className="codex-user-message-toggle-btn"
                  onClick={() => toggleUserMessage(messageKey)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {isExpanded
                    ? isZh
                      ? "收起内容"
                      : "Show less"
                    : isZh
                      ? "展开完整内容"
                      : "Show full message"}
                </ForgeButton>
                {!isExpanded ? (
                  <span className="codex-user-message-fold-hint">
                    {isZh
                      ? `已折叠长消息 · 共 ${message.text.length.toLocaleString()} 字符`
                      : `Long message folded · ${message.text.length.toLocaleString()} chars`}
                  </span>
                ) : null}
              </div>
            ) : null}
            {selectedTask.projectId && message.ids.map((id, index) => {
              const url = taskImageUrl(selectedTask.projectId!, id);
              return <a key={index} href={url} target="_blank" rel="noreferrer">
                <img className="task-sent-image" loading="lazy" src={url} alt={(isZh ? "附图 " : "Image ") + (index + 1)} />
              </a>;
            })}
          </div>
          {verifyCommands && verifyCommands.length > 0 ? (
            <div className="orca-verify-chips">
              <span className="orca-verify-label">
                {isZh ? "自动验证：" : "Verify:"}
              </span>
              {verifyCommands.map((cmd) => (
                <code key={cmd}>{cmd}</code>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  function renderRunExecutionTimeline(
    run: WorkflowRunWithNodes,
    task: Task,
    isLatestTurn: boolean
  ) {
    const orderedNodes = [...run.nodeRuns].sort(
      (left, right) => left.sortOrder - right.sortOrder
    );

    if (orderedNodes.length === 1) {
      return renderSingleAssistantBubble(
        orderedNodes[0]!,
        run.workflowRun,
        task,
        isLatestTurn
      );
    }

    const parallelBranches = orderedNodes.filter(
      (n) => n.nodeId.startsWith("parallel-") || n.nodeId.startsWith("worker-")
    );
    const aggregateNode = orderedNodes.find(
      (n) => n.nodeId === "synthesize" || n.nodeId === "merge"
    );
    const completed = orderedNodes.filter(node => node.status === "succeeded").length;
    const isDevelopmentRun = parallelBranches.some((node) =>
      node.nodeId.startsWith("worker-")
    );
    const runId = run.workflowRun.id;
    const finalNode = aggregateNode ?? orderedNodes.at(-1);
    const result = run.workflowRun.status === "succeeded" && finalNode?.status === "succeeded" && finalNode.output?.trim()
      ? finalNode : undefined;
    const focused = viewByRun[runId] === undefined
      ? result : orderedNodes.find(node => node.id === viewByRun[runId]);
    const completedBranches = parallelBranches.filter(node => node.status === "succeeded").length;
    const investigation = parallelBranches.some(node => node.nodeId === "parallel-evidence");
    const lead = aggregateNode && readNodeExecutorLabel(run.workflowRun, aggregateNode);
    const phase = result && focused === result ? investigation ? views.parallelAnalysis + " · " + views.finalResult : views.finalResult
      : aggregateNode?.status === "running"
        ? isDevelopmentRun ? (isZh ? "正在合并与验证" : "Merging & verifying")
          : (isZh ? `${lead} 正在汇总` : `${lead} is synthesizing`)
        : parallelBranches.length
          ? isDevelopmentRun
            ? (isZh ? "并行开发与合并" : "Parallel development & merge")
            : investigation ? views.parallelAnalysis : (isZh ? "并行提案与汇总" : "Parallel proposals & synthesis")
          : (isZh ? "接力协作" : "Agent handoff");
    const elapsed = investigation && formatDuration(run.workflowRun.createdAt,
      run.workflowRun.status === "running" ? null : run.workflowRun.updatedAt, runningNowMs);
    const progress = (
      <div className="team-run-header">
        <div className="agent-progress" aria-live={isLatestTurn ? "polite" : "off"}>
          <strong>{phase}</strong>
          {investigation && <span>{views.startedAgents(parallelBranches.filter(n => (n.attemptCount ?? 0) > 0).length)}</span>}
          <span>{completed}/{orderedNodes.length} {isZh ? "步完成" : "steps complete"}</span>
          {elapsed && <span aria-live="off">{isZh ? "总耗时" : "Elapsed"} {elapsed}</span>}
        </div>
        {renderEvidenceButton(runId)}
      </div>
    );

    const modelCounts = new Map<string, number>();
    for (const node of orderedNodes) {
      if (node.nodeId === "synthesize" || node.nodeId === "merge") continue;
      const model = readNodeExecutorLabel(run.workflowRun, node);
      modelCounts.set(model, (modelCounts.get(model) ?? 0) + 1);
    }
    function shortRoleLabel(node: NodeRun, index: number) {
      const full = nodeRole(run.workflowRun, node, task, index, orderedNodes.length, isZh);
      const stripped = full
        .replace(isZh ? /^第\s*\d+\s*步\s*·\s*/ : /^Step\s*\d+\s*·\s*/i, "")
        .trim();
      const value = stripped || full;
      return value.length > 14 ? `${value.slice(0, 13).trimEnd()}…` : value;
    }
    const switcher = orderedNodes.length > 1 && (
      <SegmentedControl
        aria-label={views.outputs}
        className="agent-results"
        size="sm"
        value={focused?.id ?? "all"}
        onChange={id => setViewByRun(current => ({ ...current, [runId]: id }))}
        options={[
          { value: "all", label: views.overview },
          ...orderedNodes.map((node, index) => {
            const model = readNodeExecutorLabel(run.workflowRun, node);
            const duplicateModel = (modelCounts.get(model) ?? 0) > 1;
            const label =
              node.nodeId === "synthesize"
                ? views.synthesis
                : node.nodeId === "merge"
                  ? formatNodeRoleLabel(node.nodeId, orderedNodes.length, index, isZh)
                  : duplicateModel
                    ? `${index + 1}. ${model} · ${shortRoleLabel(node, index)}`
                    : `${index + 1}. ${model}`;
            const assignment = readNodeAssignment(run.workflowRun, node.nodeId);
            return {
              value: node.id, label,
              hint: nodeRole(run.workflowRun, node, task, index, orderedNodes.length, isZh),
              icon: node === aggregateNode ? <WorkspaceIcon name={isDevelopmentRun ? "fork" : "layers"} /> :
                <ModelLogo brand={assignment?.localCliPreset ?? assignment?.modelProvider} />
            };
          })
        ]}
      />
    );
    function renderResults() {
      if (focused) {
        return renderNodeRunCard(focused, run.workflowRun, orderedNodes.indexOf(focused), orderedNodes.length);
      }
      if (parallelBranches.length >= 2) {
        return (
          <>
            <div className="codex-parallel-grid">
              {parallelBranches.map((nodeRun, idx) =>
                renderNodeRunCard(
                  nodeRun,
                  run.workflowRun,
                  idx,
                  parallelBranches.length
                )
              )}
            </div>
            {aggregateNode && !didNotRun(aggregateNode, run.workflowRun) ? (
              <>
                <div className="codex-handoff-connector" data-status={aggregateNode.status}>
                  <span>{completedBranches}/{parallelBranches.length} {isDevelopmentRun
                    ? isZh ? "份改动就绪" : "changes ready"
                    : investigation ? isZh ? "份证据就绪" : "evidence sets ready"
                    : isZh ? "份提案就绪" : "proposals ready"}</span>
                  <span aria-hidden="true">→</span>
                  <span>{isDevelopmentRun ? (isZh ? "合并与验证" : "Merge & verify")
                    : isZh ? `${lead} 汇总` : `Synthesis by ${lead}`}</span>
                </div>
                {aggregateNode.status !== "queued" && renderNodeRunCard(
                  aggregateNode,
                  run.workflowRun,
                  orderedNodes.indexOf(aggregateNode),
                  orderedNodes.length
                )}
              </>
            ) : null}
          </>
        );
      }
      return orderedNodes.map((nodeRun, idx) => (
        <div className="codex-sequential-step" key={nodeRun.id}>
          {idx > 0 && !didNotRun(nodeRun, run.workflowRun) ? (
            <div className="codex-handoff-connector" data-status={nodeRun.status}>
              <span>{readNodeExecutorLabel(run.workflowRun, orderedNodes[idx - 1]!)}</span>
              <span aria-hidden="true">→</span>
              <span>{readNodeExecutorLabel(run.workflowRun, nodeRun)}</span>
              {nodeRun.status === "queued" && (isZh ? "等待交接" : "Waiting for handoff")}
            </div>
          ) : null}
          {renderNodeRunCard(nodeRun, run.workflowRun, idx, orderedNodes.length)}
        </div>
      ));
    }

    const finalDecisionNode = aggregateNode ?? [...orderedNodes].reverse().find((node) => node.status === "succeeded" && Boolean(node.output));
    const multiNodeDecisionPrompt =
      isLatestTurn &&
      task.status !== "running" &&
      Boolean(onSubmitDecision) &&
      finalDecisionNode?.status === "succeeded" &&
      finalDecisionNode.output
        ? parseDecisionPrompt(finalDecisionNode.output)
        : null;

    return (
      <div className="codex-chat-row is-assistant is-collab-row">
        <div className="codex-collab-stage">
          {progress}
          {switcher}
          {renderResults()}
          {multiNodeDecisionPrompt && finalDecisionNode && onSubmitDecision ? (
            <TaskDecisionCard
              disabled={isBusy}
              key={finalDecisionNode.id}
              locale={locale}
              onFillComposer={onFillDecision}
              onSubmit={onSubmitDecision}
              prompt={multiNodeDecisionPrompt}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="codex-thread-scroll" key={selectedTask.id} data-testid="task-chat-stream"
      onScroll={e => {
        const el = e.currentTarget;
        saveLocal(scope + ":scroll:" + selectedTask.id, el.scrollHeight - el.scrollTop - el.clientHeight < 24 ? null : el.scrollTop);
      }}>
      <div className="codex-chat-stream" key={selectedTask.id}>
        {selectedRuns.length === 0 ? (
          <>
            {renderUserMessageBubble(
              selectedTask.body,
              selectedTask.createdAt,
              selectedTask.verifyCommands,
              `user-initial-${selectedTask.id}`
            )}
            <div className="codex-chat-row is-assistant">
              <div className="codex-chat-bubble is-assistant is-idle">
                {selectedTask.status === "running" || (isBusy && selectedTask.status === "init") ? (
                  <div className="codex-chat-thinking">
                    <span className="codex-thinking-wave" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>
                      {isZh
                        ? `${preparingLabel} 正在回复中...`
                        : `${preparingLabel} is replying...`}
                    </span>
                  </div>
                ) : (
                  <p className="codex-chat-empty-reply">
                    {selectedTask.status === "init" ? views.queuedHint : isZh
                      ? "在下方输入消息即可开始对话。"
                      : "Send a message below to start chatting."}
                  </p>
                )}
              </div>
            </div>
          </>
        ) : (
          selectedRuns.map((run, runIndex) => {
            const sortedNodes = [...run.nodeRuns].sort(
              (left, right) => left.sortOrder - right.sortOrder
            );
            const turnFeedback = sortedNodes[0]?.reviewFeedback?.trim() ?? "";
            const isLatestTurn = runIndex === selectedRuns.length - 1;

            return (
              <div
                className="codex-chat-turn"
                key={run.workflowRun.id}
              >
                {runIndex === 0 ? (
                  renderUserMessageBubble(
                    turnFeedback
                      ? `${selectedTask.body}\n\n${turnFeedback}`
                      : selectedTask.body,
                    run.workflowRun.createdAt,
                    selectedTask.verifyCommands,
                    `user-turn-${run.workflowRun.id}`,
                    undefined,
                    sortedNodes.length > 1
                  )
                ) : turnFeedback ? (
                  renderUserMessageBubble(
                    turnFeedback,
                    run.workflowRun.createdAt,
                    undefined,
                    `user-turn-${run.workflowRun.id}`
                  )
                ) : (
                  <div className="codex-chat-divider">
                    <span>
                      {isZh ? "重新运行" : "Re-run"}
                      {formatChatTime(run.workflowRun.createdAt)
                        ? ` · ${formatChatTime(run.workflowRun.createdAt)}`
                        : ""}
                    </span>
                  </div>
                )}

                {sortedNodes.length > 0 ? (
                  !isLatestTurn &&
                  (run.workflowRun.status === "failed" ||
                    run.workflowRun.status === "cancelled") ? (
                    <ForgeDetails className="codex-superseded-run">
                      <ForgeSummary className="codex-superseded-summary">
                        <StatusBadge
                          showBeacon={false}
                          tone={getStatusTone(run.workflowRun.status)}
                        >
                          {getStatusText(run.workflowRun.status, isZh)}
                        </StatusBadge>
                        <span>
                          {isZh
                            ? "早期未完成尝试已折叠（点击展开详情）"
                            : "Earlier attempt folded (click to inspect)"}
                        </span>
                      </ForgeSummary>
                      <div className="codex-superseded-body">
                        {renderRunExecutionTimeline(run, selectedTask, isLatestTurn)}
                      </div>
                    </ForgeDetails>
                  ) : (
                    renderRunExecutionTimeline(run, selectedTask, isLatestTurn)
                  )
                ) : (
                  <div className="codex-chat-row is-assistant">
                    <div className="codex-chat-bubble is-assistant">
                      <div className="codex-chat-thinking">
                        <span
                          className="codex-thinking-dots"
                          aria-hidden="true"
                        >
                          <i />
                          <i />
                          <i />
                        </span>
                        <span>
                          {isZh ? "等待回复..." : "Waiting for reply..."}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
        {pending.length ? (
          <section className="codex-queued-follow-ups" aria-label={views.queuedFollowUps} ref={queueRef} tabIndex={-1}>
            <div className="codex-queued-follow-ups-head">
              <span>{views.queuedFollowUps} · {pending.length}</span>
              <div>
                {onResumeQueue && selectedTask.status !== "running" ? (
                  <ForgeButton size="xs" variant="secondary" type="button" disabled={isBusy} onClick={onResumeQueue}>
                    {isZh ? "继续执行" : "Resume queue"}
                  </ForgeButton>
                ) : null}
                {onClearQueue && pending.length > 1 ? (
                  <ForgeButton size="xs" variant="ghost" type="button" disabled={isBusy} onClick={async () => {
                    if (await onClearQueue()) requestAnimationFrame(() => messagesEndRef.current?.focus({ preventScroll: true }));
                  }}>
                    {isZh ? "清空指令" : "Clear queue"}
                  </ForgeButton>
                ) : null}
              </div>
            </div>
            {pending.map((message, index) => renderUserMessageBubble(message, null, undefined, `queued-${index}-${message}`, index))}
          </section>
        ) : null}
        {optimisticTurn ? (
          <div className="codex-chat-turn" data-testid="optimistic-chat-turn" key={optimisticTurn.id}>
            {renderUserMessageBubble(
              optimisticTurn.imageCount
                ? `${optimisticTurn.text}\n\n[${isZh ? `正在上传 ${optimisticTurn.imageCount} 张附图…` : `Uploading ${optimisticTurn.imageCount} image(s)…`}]`
                : optimisticTurn.text,
              optimisticTurn.createdAt,
              undefined,
              `user-${optimisticTurn.id}`
            )}
            <div className="codex-chat-row is-assistant">
              <div className="codex-chat-bubble is-assistant is-running">
                <div className="codex-chat-thinking">
                  <span className="codex-thinking-wave" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>
                    {optimisticTurn.queued
                      ? isZh
                        ? "正在加入待追加指令队列..."
                        : "Queueing follow-up instruction..."
                      : isZh
                        ? `${optimisticTurn.recipient || preparingLabel} 正在准备执行...`
                        : `Starting ${optimisticTurn.recipient || preparingLabel}...`}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {!inlineReview && children}
        <div ref={messagesEndRef} tabIndex={-1} />
      </div>
    </div>
  );
}
