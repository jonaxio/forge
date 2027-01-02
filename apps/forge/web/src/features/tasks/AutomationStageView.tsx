import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatAutomationSchedule, normalizeAutomationSchedule } from "@forge/core";
import {
  changeAutomation,
  getAutomationRun,
  getInstanceStatus,
  listAutomations,
  type AutomationCommand,
  type AutomationEntry,
  type AutomationFindingState,
  type AutomationFindingStatus,
  type AutomationRun,
  type AutomationRunStep,
  type NodeRunTraceItem,
  type OutdatedPeerInstance,
  type Project,
  type Task,
  type TaskCollaborationMode
} from "@forge/sdk";
import {
  ForgeAlert,
  ForgeButton,
  ForgeDetails,
  ForgeSelect,
  ForgeSummary,
  ForgeTextarea,
  SegmentedControl,
  StatusBadge,
  StatusBeacon,
  type StatusBadgeTone
} from "@forge/ui";
import { getMessages, type Locale } from "../../i18n";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";
import {
  formatAutomationRunSummary,
  formatLegacyPeerWarning,
  isRestartInterruptedAutomationRun,
  userError
} from "../../shared/user-error";
import { MarkdownMessage } from "../../shared/components/MarkdownMessage";
import { SavedAutomationPermissions } from "./AutomationPermissions";
import { filterVisibleTrace, TraceTimelineList } from "./TaskExecutionTrace";
import { getStatusTone } from "./task-presentation";

type RunFilter = "all" | "findings" | "incomplete" | "unread";

function linkedRun(automationId: string) {
  if (typeof window === "undefined") return "";
  const query = new URLSearchParams(window.location.search);
  return query.get("automation") === automationId ? query.get("run") ?? "" : "";
}

const automationStatusTone: Record<AutomationRun["status"], StatusBadgeTone> = {
  running: "info", succeeded: "success", failed: "danger", cancelled: "neutral",
  partial: "warning", blocked: "warning"
};

export function automationRunOutcome(
  run: AutomationRun,
  taskStatuses: ReadonlyMap<string, Task["status"]>,
  locale: Locale
) {
  const copy = getMessages(locale).taskViews;
  const needsAction = run.status !== "running" && run.status !== "succeeded";
  const linked = needsAction && run.result.taskId ? taskStatuses.get(run.result.taskId) : undefined;
  const followUp = linked === "running" || linked === "pending_acceptance" || linked === "completed"
    ? linked : undefined;
  const status = copy.automationStatus[run.status];
  return {
    label: followUp ? copy.automationFollowUp[followUp] : status,
    original: followUp ? copy.originalRun(status) : undefined,
    tone: followUp ? getStatusTone(followUp) : automationStatusTone[run.status],
    pulse: (followUp ?? run.status) === "running",
    incomplete: needsAction && run.status !== "cancelled" && followUp !== "completed",
    showNextSteps: needsAction && !followUp
  };
}

type Props = {
  project: Project;
  automationId: string;
  taskStatuses: ReadonlyMap<string, Task["status"]>;
  locale: Locale;
  templates: { id: string; name: string }[];
  version: number;
  onEditAutomation: (entry: AutomationEntry) => void;
  onDuplicateAutomation: (entry: AutomationEntry) => void;
  onOpenAutomationsModal: () => void;
  onOpenConversation: (task: Task, followUp?: string) => Promise<void> | void;
  onDeleted: () => void;
};

function formatElapsed(startedAt: string, finishedAt: string | null, nowMs: number): string {
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return "";
  const end = finishedAt ? Date.parse(finishedAt) : nowMs;
  const totalSec = Math.max(0, Math.floor((end - start) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  const hours = Math.floor(mins / 60);
  if (hours === 0) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  return `${hours}h ${String(mins % 60).padStart(2, "0")}m`;
}

function buildCopyMarkdown(
  item: AutomationEntry,
  run: AutomationRun,
  outcome: ReturnType<typeof automationRunOutcome>,
  locale: Locale
): string {
  const parts = [
    `# ${item.config.name} (${run.startedAt})`, outcome.label, outcome.original,
    outcome.original ? formatAutomationRunSummary(run, locale) : run.result.summary
  ];
  if (run.result.findings.length > 0) {
    parts.push(
      run.result.findings
        .map((f, index) => `## ${index + 1}. ${f.title}\n\n${f.action}`)
        .join("\n\n")
    );
  }
  return parts.filter(Boolean).join("\n\n");
}

function parseExecutorDisplay(
  raw?: string,
  collaborationMode?: TaskCollaborationMode
): { protocol?: "CLI" | "API" | "CHAIN" | "SYNC" | "SMART"; label: string } | null {
  const text = raw?.trim();
  if (!text) return null;
  if (collaborationMode === "sequential") return { protocol: "CHAIN", label: text };
  if (collaborationMode === "parallel") return { protocol: "SYNC", label: text };
  if (collaborationMode === "smart") return { protocol: "SMART", label: text };
  if (/^Local CLI\s*·\s*/i.test(text)) {
    return { protocol: "CLI", label: text.replace(/^Local CLI\s*·\s*/i, "").trim() };
  }
  if (/^Model API\s*·\s*/i.test(text)) {
    return { protocol: "API", label: text.replace(/^Model API\s*·\s*/i, "").trim() };
  }
  return { label: text };
}

export function formatCollaborationBadge(
  mode: TaskCollaborationMode | undefined,
  count: number,
  zh: boolean
): string {
  if (count <= 1) return "";
  const label =
    mode === "parallel"
      ? zh ? "并行协作" : "Parallel"
      : mode === "sequential"
        ? zh ? "接力协作" : "Handoff"
        : zh ? "智能分配" : "Smart";
  return zh ? `${label} · ${count} 个 Agent` : `${label} · ${count} agents`;
}

const stepStatusTone: Record<AutomationRunStep["status"], StatusBadgeTone> = {
  running: "info",
  succeeded: "success",
  failed: "danger",
  blocked: "warning",
  cancelled: "neutral",
  skipped: "neutral"
};

function stepDutyLabel(duty: AutomationRunStep["duty"], zh: boolean): string {
  switch (duty) {
    case "plan":
      return zh ? "规划" : "Plan";
    case "execute":
      return zh ? "执行" : "Execute";
    case "review":
      return zh ? "评审" : "Review";
    case "propose":
      return zh ? "独立提案" : "Propose";
    case "synthesize":
      return zh ? "汇总" : "Synthesize";
    default:
      return "";
  }
}

export function AutomationStepsBlock({
  steps,
  locale,
  nowMs
}: {
  steps?: AutomationRunStep[];
  locale: Locale;
  nowMs: number;
}) {
  if (!steps || steps.length === 0) return null;
  const zh = locale === "zh";
  const statusLabel = (status: AutomationRunStep["status"]) =>
    status === "running"
      ? zh ? "执行中" : "Running"
      : status === "succeeded"
        ? zh ? "完成" : "Done"
        : status === "blocked"
          ? zh ? "受阻" : "Blocked"
          : status === "cancelled"
            ? zh ? "已取消" : "Cancelled"
            : status === "skipped"
              ? zh ? "已跳过" : "Skipped"
              : zh ? "失败" : "Failed";

  return (
    <section className="automation-run-section automation-steps-section">
      <div className="automation-run-section-head">
        <span className="automation-run-section-label">
          {zh ? `多 Agent 协作过程 · ${steps.length} 步` : `Multi-agent steps · ${steps.length}`}
        </span>
      </div>
      <div className="automation-steps-list">
        {steps.map((step, index) => {
          const duty = stepDutyLabel(step.duty, zh);
          const duration = formatElapsed(step.startedAt, step.finishedAt ?? null, nowMs);
          const isRunning = step.status === "running";
          const hasDetails = Boolean(
            step.output?.trim() || step.errorDetail?.trim() || (step.trace && step.trace.length > 0)
          );
          return (
            <div
              className={`automation-step-card${isRunning ? " is-running" : ""}`}
              key={`${step.id}-${index}`}
            >
              <div className="automation-step-head">
                <div className="automation-step-title">
                  <StatusBeacon
                    size="sm"
                    pulse={isRunning}
                    tone={stepStatusTone[step.status]}
                  />
                  <span className="automation-step-index">{index + 1}.</span>
                  <strong>{step.label}</strong>
                  {duty ? <span className="automation-step-duty">{duty}</span> : null}
                  {step.role ? <span className="automation-step-role">{step.role}</span> : null}
                </div>
                <div className="automation-step-meta">
                  {duration ? <span className="automation-run-duration">{duration}</span> : null}
                  <StatusBadge showBeacon={false} tone={stepStatusTone[step.status]}>
                    {statusLabel(step.status)}
                  </StatusBadge>
                </div>
              </div>
              {isRunning ? (
                <AutomationTraceBlock
                  liveOutput={step.liveOutput}
                  locale={locale}
                  running
                  trace={step.trace}
                />
              ) : hasDetails ? (
                <ForgeDetails className="automation-step-details">
                  <ForgeSummary className="automation-step-summary">
                    {zh ? "查看本步输出与过程" : "View step output & trace"}
                  </ForgeSummary>
                  <div className="automation-step-body">
                    {step.errorDetail ? (
                      <pre className="automation-trace-detail automation-error-pre">
                        {step.errorDetail}
                      </pre>
                    ) : null}
                    {step.output ? (
                      <div className="automation-report-prose automation-step-prose">
                        <MarkdownMessage content={step.output} locale={locale} />
                      </div>
                    ) : null}
                    <AutomationTraceBlock locale={locale} running={false} trace={step.trace} />
                  </div>
                </ForgeDetails>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function AutomationTraceBlock({
  trace,
  liveOutput,
  running,
  locale
}: {
  trace?: NodeRunTraceItem[];
  liveOutput?: string;
  running: boolean;
  locale: Locale;
}) {
  const zh = locale === "zh";
  const items = filterVisibleTrace(trace);
  const hasLiveOutput = running && Boolean(liveOutput?.trim());
  const reasoningCount = items.filter((step) => step.kind === "reasoning").length;

  if (items.length === 0 && !hasLiveOutput) {
    return running ? (
      <div className="automation-live-empty">
        <StatusBeacon size="sm" pulse tone="info" />
        <span>
          {zh
            ? "正在执行中，实时思考与执行步骤会自动显示在这里…"
            : "Running — live thinking and execution steps will appear here…"}
        </span>
      </div>
    ) : null;
  }

  return (
    <div className="automation-trace-wrap">
      {items.length > 0 ? (
        <ForgeDetails
          className="automation-trace-details"
          open={running && reasoningCount > 0}
        >
          <ForgeSummary className="automation-trace-summary">
            <StatusBeacon
              size="sm"
              pulse={running}
              tone={running ? "info" : "neutral"}
            />
            <span>
              {running
                ? zh
                  ? reasoningCount > 0
                    ? `正在执行 · 已记录 ${items.length} 个步骤（含 ${reasoningCount} 段思考）`
                    : `正在执行 · 已记录 ${items.length} 个步骤`
                  : `Running · ${items.length} steps`
                : zh
                  ? reasoningCount > 0
                    ? `查看完整执行步骤 · 共 ${items.length} 步（含 ${reasoningCount} 段思考）`
                    : `查看完整执行步骤 · 共 ${items.length} 步`
                  : `View execution steps · ${items.length} steps`}
            </span>
          </ForgeSummary>
          <div className="automation-trace-list">
            <TraceTimelineList isRunning={running} isZh={zh} trace={items} />
          </div>
        </ForgeDetails>
      ) : null}

      {hasLiveOutput ? (
        <div className="automation-live-output">
          <span className="automation-live-output-label">
            {zh ? "实时输出预览" : "Live output"}
          </span>
          <pre>{liveOutput}</pre>
        </div>
      ) : null}
    </div>
  );
}

export function AutomationRunNextSteps({
  run,
  locale,
  running,
  busy,
  continuing,
  onRetry,
  onContinue,
  onEdit
}: {
  run: AutomationRun;
  locale: Locale;
  running: boolean;
  busy: boolean;
  continuing: boolean;
  onRetry: () => void;
  onContinue: () => void;
  onEdit: () => void;
}) {
  if (run.status === "running" || run.status === "succeeded") return null;
  const zh = locale === "zh";
  const hasSession = Boolean(run.result.sessionId);
  const isExecute = run.result.mode === "execute";
  const hasOfflineSandbox = Boolean(
    run.result.codexSandbox && run.result.codexSandbox !== "workspace-write" && hasSession
  );
  const hasProtectedViolations = (run.result.protectedViolationFiles?.length ?? 0) > 0;
  const interruptedByRestart = isRestartInterruptedAutomationRun(run);
  const tone: "warning" | "danger" | "neutral" =
    interruptedByRestart
      ? "warning"
      : run.status === "failed"
        ? "danger"
        : run.status === "cancelled"
          ? "neutral"
          : "warning";

  const continueLabel = continuing
    ? zh
      ? "正在打开…"
      : "Opening…"
    : run.result.taskId
      ? zh
        ? "打开完整对话"
        : "Open conversation"
      : zh
        ? "继续对话"
        : "Continue conversation";
  const retryLabel = zh ? "重新运行" : "Retry";

  let title = "";
  let description = "";

  if (interruptedByRestart) {
    title = zh ? "服务重启导致本轮中断" : "Run interrupted by Forge restart";
    if (hasOfflineSandbox) {
      description = zh
        ? "Forge 服务重启时终止了正在执行的进程，但重启前的 CLI 会话与步骤已保留。点「继续对话」将在工作区只写沙箱下接着当前进度处理，或点「重新运行」新开一轮。"
        : "Forge restarted while this run was executing, preserving its CLI session and steps. Click Continue conversation to resume safely in the workspace-write sandbox, or Retry to start a fresh run.";
    } else if (hasSession) {
      description = zh
        ? "Forge 服务重启时终止了正在执行的进程，重启前的 CLI 会话与步骤已保留。点「继续对话」可接着当前进度继续完成，或点「重新运行」新开一轮。"
        : "Forge restarted while this run was executing, preserving its CLI session and steps. Click Continue conversation to resume where it stopped, or Retry to start a fresh run.";
    } else {
      description = zh
        ? "Forge 服务重启时终止了正在执行的进程。请确认工作区当前变更后点「重新运行」，或点「继续对话」带入已保留的记录继续处理。"
        : "Forge restarted while this run was executing. Review current workspace changes and click Retry, or click Continue conversation to build on the preserved log.";
    }
  } else if (run.status === "partial") {
    title = zh ? "本轮已结束，尚有未闭环项" : "Run finished with remaining items";
    if (hasOfflineSandbox) {
      description = zh
        ? "本轮已结束并保存了报告与 CLI 会话。点「继续对话」将在工作区只写沙箱下安全接着处理剩余项；如需从头新跑一轮，点「重新运行」。"
        : "This run has finished and saved its report and CLI session. Click Continue conversation to handle remaining items safely in the workspace-write sandbox, or Retry to start a fresh run.";
    } else if (hasSession) {
      description = zh
        ? "本轮已结束并保留了报告与 CLI 上下文。想接着当前结果处理剩余项，点「继续对话」；想从头新跑一轮，点「重新运行」。"
        : "This run has finished with its report and CLI context saved. Click Continue conversation to follow up on remaining items, or Retry to start a fresh run.";
    } else {
      description = zh
        ? "本轮已结束，部分目标尚未闭环。可点「继续对话」带入本轮报告继续处理，或点「重新运行」从头新跑一轮。"
        : "This run has finished with some items remaining. Click Continue conversation to carry this report into a thread, or Retry to start a fresh run.";
    }
  } else if (run.status === "failed") {
    title = zh ? "本轮执行失败，已停止" : "Run failed and stopped";
    if (hasOfflineSandbox) {
      description = zh
        ? "已保留中断前的 CLI 会话与步骤。可直接点「重新运行」重开一轮，或点「继续对话」在工作区只写沙箱下接着排查。"
        : "The CLI session and steps were saved. Click Retry to start a fresh run, or Continue conversation to debug safely in the workspace-write sandbox.";
    } else if (hasSession) {
      description = zh
        ? "可直接点「重新运行」重开一轮，或点「继续对话」沿用失败前的步骤与会话继续排查。"
        : "Click Retry to start a fresh run, or Continue conversation to inspect and resume from the saved session.";
    } else {
      description = zh
        ? "请先查看下方错误原因，再点「重新运行」重试，或点「继续对话」带入记录继续排查。"
        : "Check the error details below, then click Retry to run again or Continue conversation to investigate.";
    }
  } else if (run.status === "blocked") {
    title = zh ? "本轮因环境或权限受阻，已停止" : "Run blocked by environment or permissions";
    description = zh
      ? "请先查看下方受阻原因，按需调整权限或配置后再点「重新运行」，也可点「继续对话」手动接手。"
      : "Review the blocker below and adjust permissions or settings before clicking Retry, or click Continue conversation to take over.";
  } else {
    title = zh ? "本轮已手动停止" : "Run was stopped";
    description = zh
      ? "可随时点「重新运行」从头新跑一轮，或点「继续对话」基于已有记录继续处理。"
      : "Click Retry to start a fresh run at any time, or Continue conversation to build on the captured output.";
  }

  const workspaceCaution =
    isExecute && hasProtectedViolations
      ? zh
        ? `运行期间检测到 ${run.result.protectedViolationFiles!.length} 个原本未提交的文件发生变化，重新运行或提交前建议先核对 git status / git diff。`
        : `${run.result.protectedViolationFiles!.length} pre-existing uncommitted files changed during this run. Review git status / git diff before committing or retrying.`
      : isExecute
        ? zh
          ? "重新运行会新开一轮执行；如需避免重复改动，请先确认工作区当前变更。"
          : "Retry starts a new run; check current workspace changes first to avoid duplicate edits."
        : "";

  const continueIsPrimary =
    (run.status === "partial" || (interruptedByRestart && hasSession)) && !run.result.taskId;
  const retryIsPrimary = !continueIsPrimary && run.status !== "partial";

  return (
    <section
      aria-label={zh ? "本轮状态与下一步操作" : "Run outcome and next actions"}
      className={`automation-next-steps is-${tone}`}
      data-testid="automation-next-steps"
    >
      <div className="automation-next-steps-copy">
        <div className="automation-next-steps-head">
          <StatusBeacon size="sm" tone={tone} />
          <strong>{title}</strong>
        </div>
        <p>{description}</p>
        {workspaceCaution ? <p className="automation-next-steps-note">{workspaceCaution}</p> : null}
        {running ? (
          <p className="automation-next-steps-note">
            {zh
              ? "当前已有新一轮正在运行中，等待其结束后可再次重新运行。"
              : "Another run is currently in progress; wait for it to finish before retrying."}
          </p>
        ) : null}
      </div>

      <div className="automation-actions automation-next-steps-actions">
        {continueIsPrimary ? (
          <>
            <ForgeButton
              size="sm"
              trailingIcon={<WorkspaceIcon name="arrow" />}
              variant="ember"
              disabled={busy}
              onClick={onContinue}
            >
              {continueLabel}
            </ForgeButton>
            <ForgeButton
              leadingIcon={<WorkspaceIcon name="quick" />}
              size="sm"
              variant="secondary"
              disabled={busy || running}
              onClick={onRetry}
            >
              {retryLabel}
            </ForgeButton>
          </>
        ) : (
          <>
            <ForgeButton
              leadingIcon={<WorkspaceIcon name="quick" />}
              size="sm"
              variant={retryIsPrimary && !running ? "ember" : "secondary"}
              disabled={busy || running}
              onClick={onRetry}
            >
              {retryLabel}
            </ForgeButton>
            {run.status === "blocked" ? (
              <ForgeButton
                leadingIcon={<WorkspaceIcon name="pen" />}
                size="sm"
                variant="secondary"
                disabled={busy || running}
                onClick={onEdit}
              >
                {zh ? "编辑配置" : "Edit settings"}
              </ForgeButton>
            ) : null}
            <ForgeButton
              size="sm"
              trailingIcon={<WorkspaceIcon name="arrow" />}
              variant="secondary"
              disabled={busy}
              onClick={onContinue}
            >
              {continueLabel}
            </ForgeButton>
          </>
        )}
      </div>
    </section>
  );
}

export function AutomationRunWarnings({
  run,
  locale
}: {
  run: AutomationRun;
  locale: Locale;
}) {
  const zh = locale === "zh";
  const worktreePath = run.result.worktreePath;
  const protectedFiles = run.result.protectedViolationFiles ?? [];
  if (!worktreePath && protectedFiles.length === 0) return null;

  return (
    <div className="automation-run-warnings" data-testid="automation-run-warnings">
      {worktreePath ? (
        <ForgeAlert tone="info">
          {zh
            ? `本轮改动保存在独立 worktree：${worktreePath}`
            : `Unapplied changes remain in isolated worktree: ${worktreePath}`}
        </ForgeAlert>
      ) : null}
      {protectedFiles.length > 0 ? (
        <ForgeAlert className="automation-protected-alert" tone="warning">
          <div className="automation-protected-alert-body">
            <strong>
              {zh
                ? `检测到 ${protectedFiles.length} 个原本未提交的文件在运行期间发生改动`
                : `${protectedFiles.length} pre-existing uncommitted files changed during this run`}
            </strong>
            <p className="automation-protected-alert-hint">
              {zh
                ? "这通常来自并发会话修改或本轮触及已有脏文件；提交前建议核对 git diff。"
                : "This usually comes from concurrent session edits or this run touching dirty files. Review git diff before committing."}
            </p>
            {protectedFiles.length <= 3 ? (
              <ul className="automation-protected-file-list">
                {protectedFiles.map((file) => (
                  <li key={file}>
                    <code>{file}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <ForgeDetails className="automation-protected-details">
                <ForgeSummary className="automation-protected-summary">
                  {zh
                    ? `查看涉及的 ${protectedFiles.length} 个文件`
                    : `View ${protectedFiles.length} affected files`}
                </ForgeSummary>
                <ul className="automation-protected-file-list is-scrollable">
                  {protectedFiles.map((file) => (
                    <li key={file}>
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
              </ForgeDetails>
            )}
          </div>
        </ForgeAlert>
      ) : null}
    </div>
  );
}

export function shouldFetchAutomationRunDetail(input: {
  activeSummaryId: string;
  activeSummaryStatus: AutomationRun["status"] | "";
  activeNeedsTrace: boolean;
  cachedDetail?: AutomationRun;
}): boolean {
  if (!input.activeSummaryId || !input.activeNeedsTrace) return false;
  if (
    input.activeSummaryStatus !== "running" &&
    input.cachedDetail &&
    input.cachedDetail.status !== "running"
  ) {
    return false;
  }
  return true;
}

export function AutomationStageView({
  project,
  automationId,
  taskStatuses,
  locale,
  templates,
  version,
  onEditAutomation,
  onDuplicateAutomation,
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
  const [copiedRunId, setCopiedRunId] = useState("");
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [template, setTemplate] = useState("");
  const [removing, setRemoving] = useState(false);
  const [followUp, setFollowUp] = useState("");
  const followUpInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [runFilter, setRunFilter] = useState<RunFilter>("all");
  const [selectedRunId, setSelectedRunId] = useState(() => linkedRun(automationId));
  const [runDetailsById, setRunDetailsById] = useState<Record<string, AutomationRun>>({});
  const runDetailsRef = useRef(runDetailsById);
  runDetailsRef.current = runDetailsById;
  const timeline = useRef<HTMLDivElement>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [outdatedPeers, setOutdatedPeers] = useState<OutdatedPeerInstance[]>([]);

  useEffect(() => {
    const el = followUpInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [followUp, selectedRunId]);

  useEffect(() => {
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
  }, [version, revision]);

  useEffect(() => {
    function restoreRun() {
      setSelectedRunId(linkedRun(automationId));
      setRunFilter("all");
    }
    window.addEventListener("popstate", restoreRun);
    return () => window.removeEventListener("popstate", restoreRun);
  }, [automationId]);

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

  const running = Boolean(item?.running) || Boolean(item?.runs.some((r) => r.status === "running"));

  useEffect(() => {
    if (!running) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const outcomeFor = useCallback(
    (run: AutomationRun) => automationRunOutcome(run, taskStatuses, locale),
    [taskStatuses, locale]
  );
  const filteredRuns = useMemo(() => {
    const all = item?.runs ?? [];
    if (runFilter === "findings") return all.filter((r) => r.result.findings.length > 0);
    if (runFilter === "incomplete") return all.filter(run => outcomeFor(run).incomplete);
    if (runFilter === "unread") return all.filter((r) => r.unread || r.id === selectedRunId);
    return all;
  }, [item?.runs, runFilter, selectedRunId, outcomeFor]);

  const activeRunSummary = useMemo(() => {
    const source = filteredRuns.length > 0 ? filteredRuns : (item?.runs ?? []);
    if (selectedRunId) {
      const exact = source.find((r) => r.id === selectedRunId);
      if (exact) return exact;
    }
    return source[0] ?? null;
  }, [filteredRuns, item?.runs, selectedRunId]);

  const activeRun = useMemo(() => {
    if (!activeRunSummary) return null;
    const detailed = runDetailsById[activeRunSummary.id];
    if (!detailed) return activeRunSummary;
    // Prefer fresher summary fields while preserving loaded trace detail.
    return {
      ...activeRunSummary,
      result: {
        ...activeRunSummary.result,
        trace: activeRunSummary.result.trace ?? detailed.result.trace,
        steps: activeRunSummary.result.steps
          ? activeRunSummary.result.steps.map((step, index) => ({
              ...step,
              trace: step.trace ?? detailed.result.steps?.[index]?.trace
            }))
          : detailed.result.steps
      }
    };
  }, [activeRunSummary, runDetailsById]);

  const activeSummaryId = activeRunSummary?.id ?? "";
  const activeSummaryStatus = activeRunSummary?.status ?? "";
  const activeNeedsTrace = Boolean(
    activeRunSummary &&
      !activeRunSummary.result.trace &&
      (activeSummaryStatus === "running" ||
        (activeRunSummary.result.traceCount ?? 0) > 0 ||
        Boolean(activeRunSummary.result.steps?.some((step) => !step.trace && (step.traceCount ?? 0) > 0)))
  );
  useEffect(() => {
    const cachedDetail = activeSummaryId ? runDetailsRef.current[activeSummaryId] : undefined;
    if (
      !shouldFetchAutomationRunDetail({
        activeSummaryId,
        activeSummaryStatus,
        activeNeedsTrace,
        cachedDetail
      })
    ) {
      return;
    }
    let active = true;
    getAutomationRun(project.id, automationId, activeSummaryId)
      .then((detail) => {
        if (!active) return;
        setRunDetailsById((prev) => ({ ...prev, [detail.id]: detail }));
      })
      .catch(() => {
        // Keep summary visible if detail fetch fails transiently.
      });
    return () => {
      active = false;
    };
  }, [project.id, automationId, activeSummaryId, activeSummaryStatus, activeNeedsTrace, version, revision]);

  const findingStateByKey = useMemo(() => {
    const map = new Map<string, AutomationFindingState>();
    for (const entry of item?.findingStates ?? []) {
      map.set(entry.key, entry);
    }
    return map;
  }, [item?.findingStates]);

  const syncRunUrl = useCallback((runId: string, push = false) => {
    const url = new URL(window.location.href);
    url.searchParams.set("project", project.shortId ?? project.id);
    url.searchParams.delete("task");
    url.searchParams.set("automation", automationId);
    if (runId) url.searchParams.set("run", runId);
    else url.searchParams.delete("run");
    if (url.href === window.location.href) return;
    if (push) window.history.pushState(null, "", url);
    else window.history.replaceState(window.history.state, "", url);
  }, [automationId, project.id, project.shortId]);

  const visibleRunId = !item ? selectedRunId : filteredRuns.length ? activeRun?.id ?? "" : "";
  useEffect(() => {
    syncRunUrl(visibleRunId);
  }, [visibleRunId, syncRunUrl]);

  useEffect(() => {
    timeline.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({
      block: "nearest", inline: "nearest"
    });
  }, [activeRun?.id, runFilter]);

  const followUpTargetRun = useMemo(() => {
    if (activeRun && activeRun.status !== "running") return activeRun;
    return item?.runs.find((r) => r.status !== "running") ?? null;
  }, [activeRun, item?.runs]);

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

  function handleSelectRun(run: AutomationRun) {
    syncRunUrl(run.id, true);
    setSelectedRunId(run.id);
    if (run.unread && item?.id === automationId) {
      void submit({ op: "read", id: automationId, runId: run.id });
    }
  }

  async function submit(command: AutomationCommand) {
    const blocksActions = command.op !== "read" || !command.runId;
    if (blocksActions) setBusy(true);
    setError("");
    try {
      const result = await changeAutomation(project.id, command);
      if (command.op === "delete") {
        onDeleted();
        return result;
      }
      if (command.op === "run") {
        setSelectedRunId("");
        setRunFilter("all");
      }
      setRemoving(false);
      refresh((n) => n + 1);
      return result;
    } catch (cause) {
      setError(userError(cause, locale));
      return null;
    } finally {
      if (blocksActions) setBusy(false);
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

  async function handleCopyReport(run: AutomationRun) {
    if (!item || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(buildCopyMarkdown(item, run, outcomeFor(run), locale));
      setCopiedRunId(run.id);
      window.setTimeout(() => {
        setCopiedRunId((prev) => (prev === run.id ? "" : prev));
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  async function handleFollowUpSubmit() {
    const trimmed = followUp.trim();
    if (!trimmed || !followUpTargetRun || busy) return;
    setFollowUp("");
    await handleContinue(followUpTargetRun, undefined, trimmed);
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

  const totalRuns = item.runs.length;
  const runNumberById = new Map(item.runs.map((r, index) => [r.id, totalRuns - index]));
  const hasFindings = item.runs.some((r) => r.result.findings.length > 0);
  const hasIncomplete = runFilter === "incomplete" || item.runs.some(run => outcomeFor(run).incomplete);
  const activeRunNumber = activeRun ? (runNumberById.get(activeRun.id) ?? 0) : 0;
  const activeExecutor = activeRun
    ? parseExecutorDisplay(activeRun.result.executor, activeRun.result.collaborationMode)
    : null;
  const teamBadge = formatCollaborationBadge(
    item.config.collaborationMode,
    item.config.collaborators?.length ?? 0,
    zh
  );
  const activeDuration = activeRun
    ? activeRun.status === "running"
      ? (zh ? "已运行 " : "Elapsed ") + formatElapsed(activeRun.startedAt, null, nowMs)
      : (zh ? "耗时 " : "Duration ") + formatElapsed(activeRun.startedAt, activeRun.finishedAt, nowMs)
    : "";
  const legacyPeerWarning = formatLegacyPeerWarning(outdatedPeers, zh);
  const activeOutcome = activeRun && outcomeFor(activeRun);

  return (
    <div className="automation-stage" data-testid="automation-stage-view">
      <header className="automation-stage-header">
        <div className="automation-stage-header-inner">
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
                      ? "定时已启用"
                      : "Schedule active"
                    : zh
                      ? "定时已暂停"
                      : "Schedule paused"}
              </StatusBadge>
              {item.unread > 0 ? (
                <StatusBadge showBeacon={false} tone="ember">
                  {zh ? `${item.unread} 条未读` : `${item.unread} unread`}
                </StatusBadge>
              ) : null}
            </div>
            <div className="automation-list-meta">
              <span className="automation-meta-chip">
                <WorkspaceIcon name="loop" />
                <span>{formatAutomationSchedule(normalizeAutomationSchedule(item.config), locale)}</span>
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
              {teamBadge ? (
                <span className="automation-mode-pill automation-team-pill">{teamBadge}</span>
              ) : null}
              <SavedAutomationPermissions locale={locale} sandbox={item.effectiveCodexSandbox} />
            </div>
          </div>

          <div className="automation-actions automation-stage-actions">
            {running ? (
              <ForgeButton
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => void submit({ op: "cancel", id: item.id })}
              >
                {zh ? "停止运行" : "Stop run"}
              </ForgeButton>
            ) : (
              <ForgeButton
                leadingIcon={<WorkspaceIcon name="quick" />}
                size="sm"
                variant="ember"
                disabled={busy}
                onClick={() => void submit({ op: "run", id: item.id })}
              >
                {zh ? "立即执行" : "Run now"}
              </ForgeButton>
            )}
            <ForgeButton
              size="sm"
              disabled={busy}
              title={
                item.enabled
                  ? zh
                    ? "仅暂停后续定时调度，仍可随时手动点击「立即执行」"
                    : "Pause future scheduled triggers; you can still run manually anytime"
                  : zh
                    ? "开启按计划自动运行（不会重跑上次已结束的任务）"
                    : "Enable automatic scheduled runs (does not resume the previous finished run)"
              }
              onClick={() =>
                void submit({ op: "enable", id: item.id, enabled: !item.enabled })
              }
            >
              {item.enabled
                ? zh
                  ? "暂停定时"
                  : "Pause schedule"
                : zh
                  ? "开启定时"
                  : "Enable schedule"}
            </ForgeButton>
            <ForgeButton
              leadingIcon={<WorkspaceIcon name="pen" />}
              size="sm"
              disabled={busy || running}
              onClick={() => onEditAutomation(item)}
            >
              {zh ? "编辑" : "Edit"}
            </ForgeButton>
            <ForgeButton
              size="sm"
              disabled={busy}
              onClick={() => onDuplicateAutomation(item)}
            >
              {zh ? "复制配置" : "Duplicate"}
            </ForgeButton>
            <ForgeButton size="sm" onClick={onOpenAutomationsModal}>
              {zh ? "管理全部" : "Manage all"}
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
        </div>
      </header>

      <div className="automation-stage-body">
        <div className="automation-stage-body-inner">
          {error ? <ForgeAlert tone="danger">{error}</ForgeAlert> : null}
          {legacyPeerWarning ? <ForgeAlert tone="warning">{legacyPeerWarning}</ForgeAlert> : null}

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
            <ForgeSummary className="automation-goal-summary">
              <span className="automation-goal-summary-label">
                {zh ? "持续目标" : "Recurring goal"}
              </span>
              <span className="automation-goal-summary-preview">
                {item.config.goal}
              </span>
            </ForgeSummary>
            <p className="automation-stage-goal-text">{item.config.goal}</p>
          </ForgeDetails>

          <div className="automation-history-toolbar">
            <div className="automation-history-head-left">
              <strong>
                {copy.runHistory} · {totalRuns}
              </strong>
              {totalRuns > 1 ? (
                <SegmentedControl
                  aria-label={zh ? "筛选执行历史" : "Filter run history"}
                  onChange={(next) => {
                    setRunFilter(next);
                    setSelectedRunId("");
                  }}
                  options={[
                    { value: "all", label: zh ? "全部" : "All" },
                    ...(hasFindings ? [{ value: "findings" as const, label: zh ? "有发现" : "Findings" }] : []),
                    ...(hasIncomplete ? [{ value: "incomplete" as const, label: zh ? "未完成" : "Incomplete" }] : []),
                    ...(item.unread > 0 || runFilter === "unread" ? [{ value: "unread" as const, label: zh ? `未读 (${item.unread})` : `Unread (${item.unread})` }] : [])
                  ]}
                  size="sm"
                  value={runFilter}
                />
              ) : null}
            </div>
            {item.unread > 0 ? (
              <ForgeButton
                size="sm"
                disabled={busy}
                onClick={() => void submit({ op: "read", id: item.id })}
              >
                {zh ? "全部标为已读" : "Mark all read"}
              </ForgeButton>
            ) : null}
          </div>

          {totalRuns === 0 ? (
            <div className="automation-empty">
              <span className="automation-empty-icon" aria-hidden="true">
                <WorkspaceIcon name="history" />
              </span>
              <strong>{zh ? "还没有执行记录" : "No runs yet"}</strong>
              <p>
                {zh
                  ? "点击上方「立即执行」可马上跑一次，实时步骤、输出与完整报告会显示在这里。"
                  : "Click Run now above to trigger a run and inspect live steps and full results here."}
              </p>
            </div>
          ) : (
            <>
              {filteredRuns.length > 0 ? (
                <div
                  aria-label={zh ? "切换历史执行轮次" : "Select run"}
                  className="automation-run-timeline"
                  ref={timeline}
                  role="tablist"
                >
                  {filteredRuns.map((run) => {
                    const selected = activeRun?.id === run.id;
                    const outcome = outcomeFor(run);
                    const num = runNumberById.get(run.id) ?? 0;
                    const findingsCount = run.result.findings.length;
                    return (
                      <ForgeButton
                        aria-selected={selected}
                        className={`automation-run-pill${selected ? " is-selected" : ""}${run.unread ? " is-unread" : ""}`}
                        key={run.id}
                        onClick={() => handleSelectRun(run)}
                        role="tab"
                        title={
                          zh
                            ? `第 ${num} 次执行 · ${time(run.startedAt)} · ${outcome.label}${findingsCount > 0 ? ` · ${findingsCount} 条发现` : ""}${run.unread ? " · 未读" : ""}`
                            : `Run #${num} · ${time(run.startedAt)} · ${outcome.label}${findingsCount > 0 ? ` · ${findingsCount} finding${findingsCount === 1 ? "" : "s"}` : ""}${run.unread ? " · Unread" : ""}`
                        }
                        variant="custom"
                      >
                        <StatusBeacon
                          size="sm"
                          pulse={outcome.pulse}
                          tone={outcome.tone}
                        />
                        <span className="automation-run-pill-num">#{num}</span>
                        <span>{time(run.startedAt)}</span>
                        {findingsCount > 0 ? (
                          <span className="automation-run-pill-badge">
                            {zh
                              ? `${findingsCount} 条发现`
                              : `${findingsCount} ${findingsCount === 1 ? "finding" : "findings"}`}
                          </span>
                        ) : null}
                        {run.unread ? (
                          <span className="automation-run-pill-unread-tag">
                            {zh ? "未读" : "New"}
                          </span>
                        ) : null}
                      </ForgeButton>
                    );
                  })}
                </div>
              ) : null}

              {filteredRuns.length === 0 ? (
                <div className="automation-empty">
                  <p>{zh ? "当前筛选条件下没有执行记录。" : "No runs match this filter."}</p>
                </div>
              ) : activeRun && activeOutcome ? (
                <article
                  key={activeRun.id}
                  className={`automation-stage-run${activeRun.status === "running" ? " is-running" : ""}`}
                >
                  <div className="automation-stage-run-head">
                    <div className="automation-stage-run-meta">
                      <div className="automation-card-title-row">
                        <StatusBadge pulse={activeOutcome.pulse} tone={activeOutcome.tone}>
                          {activeOutcome.label}
                        </StatusBadge>
                        {activeRun.unread ? (
                          <StatusBadge showBeacon={false} tone="ember">
                            {zh ? "未读" : "New"}
                          </StatusBadge>
                        ) : null}
                        <strong className="automation-run-heading">
                          {zh ? `第 ${activeRunNumber} 次执行` : `Run #${activeRunNumber}`}
                        </strong>
                        <span className="automation-run-timestamp">
                          {activeRun.finishedAt
                            ? zh
                              ? `${time(activeRun.startedAt)} 开始 · ${time(activeRun.finishedAt)} 结束`
                              : `Started ${time(activeRun.startedAt)} · Ended ${time(activeRun.finishedAt)}`
                            : time(activeRun.startedAt)}
                        </span>
                      </div>

                      <div className="automation-run-telemetry">
                        {activeExecutor ? (
                          <span className="automation-run-executor">
                            {activeExecutor.protocol ? (
                              <span className="automation-protocol-tag">
                                {activeExecutor.protocol}
                              </span>
                            ) : null}
                            <span>{activeExecutor.label}</span>
                          </span>
                        ) : null}
                        {activeRun.result.routingReason ? (
                          <span className="automation-routing-reason">
                            {activeRun.result.routingReason}
                          </span>
                        ) : null}
                        {activeRun.result.codexSandbox && <span>{copy.sandboxNames[activeRun.result.codexSandbox]}</span>}
                        {activeRun.result.workspaceMode === "worktree" ? (
                          <span>{zh ? "独立 Worktree" : "Isolated worktree"}</span>
                        ) : null}
                        {activeRun.result.usage?.total ? (
                          <span>
                            {activeRun.result.usage.cachedInputTokens
                              ? zh
                                ? `Tokens ${activeRun.result.usage.total.toLocaleString()}（缓存 ${activeRun.result.usage.cachedInputTokens.toLocaleString()}）`
                                : `Tokens ${activeRun.result.usage.total.toLocaleString()} (cached ${activeRun.result.usage.cachedInputTokens.toLocaleString()})`
                              : `Tokens ${activeRun.result.usage.total.toLocaleString()}`}
                          </span>
                        ) : null}
                        {activeDuration ? (
                          <span className="automation-run-duration">
                            {activeDuration}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="automation-actions">
                      {activeRun.unread ? (
                        <ForgeButton
                          size="sm"
                          disabled={busy}
                          onClick={() => void submit({ op: "read", id: item.id, runId: activeRun.id })}
                        >
                          {zh ? "标为已读" : "Mark read"}
                        </ForgeButton>
                      ) : null}
                      {activeRun.status === "running" ? (
                        <ForgeButton
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() => void submit({ op: "cancel", id: item.id })}
                        >
                          {zh ? "停止运行" : "Stop run"}
                        </ForgeButton>
                      ) : (
                        <>
                          {activeRun.result.summary ? (
                            <ForgeButton
                              leadingIcon={<WorkspaceIcon name="file" />}
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleCopyReport(activeRun)}
                            >
                              {copiedRunId === activeRun.id
                                ? zh
                                  ? "已复制"
                                  : "Copied"
                                : zh
                                  ? "复制报告"
                                  : "Copy report"}
                            </ForgeButton>
                          ) : null}
                          {!activeOutcome.showNextSteps ? (
                            <ForgeButton
                              size="sm"
                              trailingIcon={<WorkspaceIcon name="arrow" />}
                              variant={activeRun.result.taskId ? "secondary" : "ember"}
                              disabled={busy}
                              onClick={() => void handleContinue(activeRun)}
                            >
                              {continuingRunId === activeRun.id
                                ? zh
                                  ? "正在打开…"
                                  : "Opening…"
                                : activeRun.result.taskId
                                  ? zh
                                    ? "打开完整对话"
                                    : "Open conversation"
                                  : zh
                                    ? "继续对话"
                                    : "Continue conversation"}
                            </ForgeButton>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>

                  {activeOutcome.showNextSteps ? (
                    <AutomationRunNextSteps
                      busy={busy}
                      continuing={continuingRunId === activeRun.id}
                      locale={locale}
                      onContinue={() => void handleContinue(activeRun)}
                      onEdit={() => onEditAutomation(item)}
                      onRetry={() => void submit({ op: "run", id: item.id })}
                      run={activeRun}
                      running={running}
                    />
                  ) : null}

                  {activeRun.status === "running" ? (
                    activeRun.result.steps && activeRun.result.steps.length > 0 ? (
                      <AutomationStepsBlock
                        locale={locale}
                        nowMs={nowMs}
                        steps={activeRun.result.steps}
                      />
                    ) : (
                      <AutomationTraceBlock liveOutput={activeRun.result.liveOutput} locale={locale} running trace={activeRun.result.trace} />
                    )
                  ) : null}

                  <AutomationRunWarnings locale={locale} run={activeRun} />
                  {activeRun.result.summary || activeOutcome.original ? (
                    <section className="automation-run-section">
                      <div className="automation-run-section-head">
                        <span className="automation-run-section-label">
                          {activeOutcome.original ?? (zh ? "执行摘要" : "Summary")}
                        </span>
                      </div>
                      <div className="automation-report-prose">
                        <MarkdownMessage
                          content={formatAutomationRunSummary(activeRun, locale)}
                          locale={locale}
                        />
                      </div>
                    </section>
                  ) : null}

                  {activeRun.result.errorDetail ? (
                    <ForgeDetails className="automation-trace-details automation-error-details">
                      <ForgeSummary className="automation-trace-summary">
                        <StatusBeacon
                          size="sm"
                          tone={isRestartInterruptedAutomationRun(activeRun) ? "warning" : "danger"}
                        />
                        <span>
                          {isRestartInterruptedAutomationRun(activeRun)
                            ? zh
                              ? "查看中断前的技术日志"
                              : "View technical log before restart"
                            : zh
                              ? "查看错误详情"
                              : "View error details"}
                        </span>
                      </ForgeSummary>
                      <pre className="automation-trace-detail automation-error-pre">
                        {activeRun.result.errorDetail}
                      </pre>
                    </ForgeDetails>
                  ) : null}

                  {activeRun.result.findings.length > 0 ? (
                    <section className="automation-run-section automation-stage-findings">
                      <div className="automation-run-section-head">
                        <span className="automation-run-section-label">
                          {activeRun.result.mode === "execute"
                            ? zh
                              ? `本轮发现与处理 · ${activeRun.result.findings.length}`
                              : `Findings & actions · ${activeRun.result.findings.length}`
                            : zh
                              ? `发现与建议 · ${activeRun.result.findings.length}`
                              : `Findings · ${activeRun.result.findings.length}`}
                        </span>
                      </div>

                      <div className="automation-findings-list">
                        {activeRun.result.findings.map((finding, index) => {
                          const decide = (decision: "task" | "requirement" | "dismiss") =>
                            void submit({
                              op: "decide",
                              id: item.id,
                              runId: activeRun.id,
                              key: finding.key,
                              decision,
                              workflowFileId: template || undefined
                            });
                          const findingContinuing =
                            continuingRunId === `${activeRun.id}:${finding.key}`;
                          const persistedState = findingStateByKey.get(finding.key);
                          const updateFindingState = (status: AutomationFindingStatus, snoozedHours?: number) =>
                            void submit({
                              op: "finding_state",
                              id: item.id,
                              key: finding.key,
                              status,
                              ...(snoozedHours ? { snoozedHours } : {})
                            });
                          return (
                            <div className="automation-finding-card" key={finding.key}>
                              <div className="automation-finding-card-head">
                                <span className="automation-finding-index">
                                  {String(index + 1).padStart(2, "0")}
                                </span>
                                <strong className="automation-finding-title">
                                  {finding.title}
                                </strong>
                                {persistedState && persistedState.seenCount > 1 ? (
                                  <StatusBadge showBeacon={false} tone="neutral">
                                    {zh ? `累计 ${persistedState.seenCount} 次` : `Seen ${persistedState.seenCount}x`}
                                  </StatusBadge>
                                ) : null}
                                {(() => {
                                  const effectiveStatus =
                                    persistedState?.status ??
                                    (finding.status === "resolved" ? "resolved" : "open");
                                  if (effectiveStatus === "open") return null;
                                  return (
                                    <StatusBadge
                                      showBeacon={false}
                                      tone={
                                        effectiveStatus === "resolved"
                                          ? "success"
                                          : effectiveStatus === "acknowledged"
                                            ? "info"
                                            : "neutral"
                                      }
                                    >
                                      {effectiveStatus === "acknowledged"
                                        ? zh ? "已确认" : "Acknowledged"
                                        : effectiveStatus === "snoozed"
                                          ? zh ? "已暂缓" : "Snoozed"
                                          : effectiveStatus === "ignored"
                                            ? zh ? "已忽略" : "Ignored"
                                            : zh ? "已解决" : "Resolved"}
                                    </StatusBadge>
                                  );
                                })()}
                                {activeRun.result.mode === "review" && finding.decision ? (
                                  <StatusBadge
                                    showBeacon={false}
                                    tone={finding.decision === "dismiss" ? "neutral" : "success"}
                                  >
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
                                  </StatusBadge>
                                ) : null}
                              </div>
                              <div className="automation-finding-body automation-report-prose">
                                <MarkdownMessage content={finding.action} locale={locale} />
                              </div>
                              <div className="automation-finding-actions">
                                <div className="automation-actions">
                                  <ForgeButton
                                    size="sm"
                                    trailingIcon={<WorkspaceIcon name="arrow" />}
                                    disabled={busy}
                                    onClick={() => void handleContinue(activeRun, finding.key)}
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

                                  {activeRun.result.mode !== "review" ? (
                                    <>
                                      {persistedState?.status !== "acknowledged" ? (
                                        <ForgeButton
                                          size="sm"
                                          disabled={busy}
                                          onClick={() => updateFindingState("acknowledged")}
                                        >
                                          {zh ? "已知晓" : "Ack"}
                                        </ForgeButton>
                                      ) : null}
                                      {persistedState?.status !== "snoozed" ? (
                                        <ForgeButton
                                          size="sm"
                                          disabled={busy}
                                          onClick={() => updateFindingState("snoozed", 24)}
                                        >
                                          {zh ? "暂缓 24h" : "Snooze 24h"}
                                        </ForgeButton>
                                      ) : null}
                                      {persistedState?.status !== "ignored" ? (
                                        <ForgeButton
                                          size="sm"
                                          disabled={busy}
                                          onClick={() => updateFindingState("ignored")}
                                        >
                                          {zh ? "永久忽略" : "Ignore"}
                                        </ForgeButton>
                                      ) : (
                                        <ForgeButton
                                          size="sm"
                                          disabled={busy}
                                          onClick={() => updateFindingState("open")}
                                        >
                                          {zh ? "重新跟踪" : "Reopen"}
                                        </ForgeButton>
                                      )}
                                    </>
                                  ) : null}
                                  {activeRun.result.mode === "review" && !finding.decision ? (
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
                                  ) : null}
                                </div>

                                {activeRun.result.mode === "review" &&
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
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}
                  {activeRun.status !== "running" ? (
                    activeRun.result.steps && activeRun.result.steps.length > 0 ? (
                      <AutomationStepsBlock
                        locale={locale}
                        nowMs={nowMs}
                        steps={activeRun.result.steps}
                      />
                    ) : (
                      <AutomationTraceBlock locale={locale} running={false} trace={activeRun.result.trace} />
                    )
                  ) : null}
                </article>
              ) : null}
            </>
          )}
        </div>
      </div>

      {followUpTargetRun ? (
        <div className="automation-stage-composer">
          <div className="codex-chat-composer-box automation-followup-box">
            <ForgeTextarea
              aria-label={zh ? "针对本次巡检继续对话" : "Follow up on selected run"}
              className="automation-followup-input"
              disabled={busy}
              onChange={(event) => setFollowUp(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={
                zh
                  ? `针对第 ${runNumberById.get(followUpTargetRun.id)} 次执行继续追问…`
                  : `Follow up on run #${runNumberById.get(followUpTargetRun.id)}…`
              }
              ref={followUpInputRef}
              rows={1}
              value={followUp}
            />
            <div className="automation-followup-bar">
              <span
                className="automation-followup-context"
                data-forge-hint={
                  followUpTargetRun.result.sessionId
                    ? zh
                      ? `第 ${runNumberById.get(followUpTargetRun.id)} 次执行（${time(followUpTargetRun.startedAt)}）· 带入完整报告、执行步骤与 CLI 会话上下文`
                      : `Run #${runNumberById.get(followUpTargetRun.id)} (${time(followUpTargetRun.startedAt)}) · Includes report, steps, and CLI session context`
                    : zh
                      ? `第 ${runNumberById.get(followUpTargetRun.id)} 次执行（${time(followUpTargetRun.startedAt)}）· 带入完整报告与执行步骤`
                      : `Run #${runNumberById.get(followUpTargetRun.id)} (${time(followUpTargetRun.startedAt)}) · Includes report and execution steps`
                }
              >
                <span className="automation-followup-context-num">
                  #{runNumberById.get(followUpTargetRun.id)}
                </span>
                <span>
                  {followUpTargetRun.result.sessionId
                    ? zh
                      ? "续接会话上下文"
                      : "Session context"
                    : zh
                      ? "带入执行上下文"
                      : "Run context"}
                </span>
              </span>
              <ForgeButton
                aria-label={busy ? (zh ? "正在转入对话…" : "Opening…") : zh ? "继续对话" : "Send follow-up"}
                className={`codex-chat-send-btn${followUp.trim() && !busy ? " is-ready" : ""}`}
                data-forge-hint={zh ? "发送并转入多轮对话 (Enter)" : "Send follow-up (Enter)"}
                disabled={busy || !followUp.trim()}
                onClick={() => void handleFollowUpSubmit()}
                type="button"
                variant="custom"
              >
                <svg
                  aria-hidden="true"
                  className="codex-send-arrow"
                  fill="none"
                  height="15"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2.2"
                  viewBox="0 0 16 16"
                  width="15"
                >
                  <path d="M8 13V3" />
                  <path d="M3.5 7.5L8 3l4.5 4.5" />
                </svg>
              </ForgeButton>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
