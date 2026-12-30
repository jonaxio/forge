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
  formatFailedAutomationHint,
  formatFailedAutomationSummary,
  formatLegacyPeerWarning,
  userError
} from "../../shared/user-error";
import { MarkdownMessage } from "../../shared/components/MarkdownMessage";
import { SavedAutomationPermissions } from "./AutomationPermissions";
import { filterVisibleTrace, TraceTimelineList } from "./TaskExecutionTrace";

type RunFilter = "all" | "findings" | "incomplete" | "unread";

function linkedRun(automationId: string) {
  if (typeof window === "undefined") return "";
  const query = new URLSearchParams(window.location.search);
  return query.get("automation") === automationId ? query.get("run") ?? "" : "";
}

export const automationStatusTone: Record<AutomationRun["status"], StatusBadgeTone> = {
  running: "info", succeeded: "success", failed: "danger", cancelled: "neutral",
  partial: "warning", blocked: "warning"
};

function incomplete(run: AutomationRun) {
  return run.status === "failed" || run.status === "partial" || run.status === "blocked";
}

type Props = {
  project: Project;
  automationId: string;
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

function buildCopyMarkdown(item: AutomationEntry, run: AutomationRun, status: string): string {
  const parts = [`# ${item.config.name} (${run.startedAt})`, status, run.result.summary];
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
            <TraceTimelineList isZh={zh} trace={items} />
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

export function AutomationStageView({
  project,
  automationId,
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
  const [runFilter, setRunFilter] = useState<RunFilter>("all");
  const [selectedRunId, setSelectedRunId] = useState(() => linkedRun(automationId));
  const [runDetailsById, setRunDetailsById] = useState<Record<string, AutomationRun>>({});
  const timeline = useRef<HTMLDivElement>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [outdatedPeers, setOutdatedPeers] = useState<OutdatedPeerInstance[]>([]);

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

  const filteredRuns = useMemo(() => {
    const all = item?.runs ?? [];
    if (runFilter === "findings") return all.filter((r) => r.result.findings.length > 0);
    if (runFilter === "incomplete") return all.filter(incomplete);
    if (runFilter === "unread") return all.filter((r) => r.unread || r.id === selectedRunId);
    return all;
  }, [item?.runs, runFilter, selectedRunId]);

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
  const cachedActiveDetail = activeSummaryId ? runDetailsById[activeSummaryId] : undefined;

  useEffect(() => {
    if (!activeSummaryId || !activeNeedsTrace) return;
    if (activeSummaryStatus !== "running" && cachedActiveDetail && cachedActiveDetail.status !== "running") {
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
  }, [project.id, automationId, activeSummaryId, activeSummaryStatus, activeNeedsTrace, cachedActiveDetail, version, revision]);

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

  const statusText = (status: AutomationRun["status"]) => copy.automationStatus[status];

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
      await navigator.clipboard.writeText(buildCopyMarkdown(item, run, statusText(run.status)));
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
  const hasIncomplete = item.runs.some(incomplete);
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
  const failedRunHint = activeRun ? formatFailedAutomationHint(activeRun, zh) : null;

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
                      ? "已启用"
                      : "Active"
                    : zh
                      ? "已暂停"
                      : "Paused"}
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
              onClick={() =>
                void submit({ op: "enable", id: item.id, enabled: !item.enabled })
              }
            >
              {item.enabled ? (zh ? "暂停" : "Pause") : zh ? "恢复" : "Resume"}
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
                            ? `第 ${num} 次执行 · ${time(run.startedAt)} · ${statusText(run.status)}${findingsCount > 0 ? ` · ${findingsCount} 条发现` : ""}${run.unread ? " · 未读" : ""}`
                            : `Run #${num} · ${time(run.startedAt)} · ${statusText(run.status)}${findingsCount > 0 ? ` · ${findingsCount} finding${findingsCount === 1 ? "" : "s"}` : ""}${run.unread ? " · Unread" : ""}`
                        }
                        variant="custom"
                      >
                        <StatusBeacon
                          size="sm"
                          pulse={run.status === "running"}
                          tone={automationStatusTone[run.status]}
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
              ) : activeRun ? (
                <article
                  key={activeRun.id}
                  className={`automation-stage-run${activeRun.status === "running" ? " is-running" : ""}`}
                >
                  <div className="automation-stage-run-head">
                    <div className="automation-stage-run-meta">
                      <div className="automation-card-title-row">
                        <StatusBadge
                          pulse={activeRun.status === "running"}
                          tone={automationStatusTone[activeRun.status]}
                        >
                          {statusText(activeRun.status)}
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
                          {time(activeRun.startedAt)}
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
                          {activeRun.result.worktreePath ? (
                    <ForgeAlert tone="info">
                      {zh
                        ? `本轮改动保存在独立 worktree：${activeRun.result.worktreePath}`
                        : `Unapplied changes remain in isolated worktree: ${activeRun.result.worktreePath}`}
                    </ForgeAlert>
                  ) : null}
                  {activeRun.result.protectedViolationFiles?.length ? (
                    <ForgeAlert tone="warning">
                      {zh
                        ? `检测到并发脏工作区受保护文件被改动：${activeRun.result.protectedViolationFiles.join(", ")}`
                        : `Protected pre-existing dirty files were modified: ${activeRun.result.protectedViolationFiles.join(", ")}`}
                    </ForgeAlert>
                  ) : null}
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
                          {activeRun.status !== "succeeded" && !running ? (
                            <ForgeButton
                              size="sm"
                              disabled={busy}
                              onClick={() => void submit({ op: "run", id: item.id })}
                            >
                              {zh ? "重新运行" : "Retry"}
                            </ForgeButton>
                          ) : null}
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
                        </>
                      )}
                    </div>
                  </div>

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

                  {activeRun.result.worktreePath ? (
                    <ForgeAlert tone="info">
                      {zh
                        ? `本轮改动保存在独立 worktree：${activeRun.result.worktreePath}`
                        : `Unapplied changes remain in isolated worktree: ${activeRun.result.worktreePath}`}
                    </ForgeAlert>
                  ) : null}
                  {activeRun.result.protectedViolationFiles?.length ? (
                    <ForgeAlert tone="warning">
                      {zh
                        ? `检测到并发脏工作区受保护文件被改动：${activeRun.result.protectedViolationFiles.join(", ")}`
                        : `Protected pre-existing dirty files were modified: ${activeRun.result.protectedViolationFiles.join(", ")}`}
                    </ForgeAlert>
                  ) : null}
                  {activeRun.result.summary ? (
                    <section className="automation-run-section">
                      <div className="automation-run-section-head">
                        <span className="automation-run-section-label">
                          {zh ? "执行摘要" : "Summary"}
                        </span>
                      </div>
                      <div className="automation-report-prose">
                        <MarkdownMessage
                          content={
                            activeRun.status === "failed" || activeRun.status === "blocked"
                              ? formatFailedAutomationSummary(activeRun, locale)
                              : activeRun.status === "cancelled"
                                ? zh
                                  ? "已手动停止本次执行。"
                                  : "Run stopped by user."
                                : activeRun.result.summary
                          }
                          locale={locale}
                        />
                      </div>
                    </section>
                  ) : null}

                  {activeRun.result.errorDetail ? (
                    <ForgeDetails className="automation-trace-details automation-error-details">
                      <ForgeSummary className="automation-trace-summary">
                        <StatusBeacon size="sm" tone="danger" />
                        <span>{zh ? "查看错误详情" : "View error details"}</span>
                      </ForgeSummary>
                      <pre className="automation-trace-detail automation-error-pre">
                        {activeRun.result.errorDetail}
                      </pre>
                    </ForgeDetails>
                  ) : null}

                  {failedRunHint ? <small>{failedRunHint}</small> : null}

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
                                {persistedState && persistedState.status !== "open" ? (
                                  <StatusBadge
                                    showBeacon={false}
                                    tone={persistedState.status === "acknowledged" ? "info" : "neutral"}
                                  >
                                    {persistedState.status === "acknowledged"
                                      ? zh ? "已确认" : "Acknowledged"
                                      : persistedState.status === "snoozed"
                                        ? zh ? "已暂缓" : "Snoozed"
                                        : persistedState.status === "ignored"
                                          ? zh ? "已忽略" : "Ignored"
                                          : zh ? "已解决" : "Resolved"}
                                  </StatusBadge>
                                ) : null}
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
                  ? `针对第 ${runNumberById.get(followUpTargetRun.id)} 次执行（${time(followUpTargetRun.startedAt)}）的结果继续追问或下达指令…（Enter 发送）`
                  : `Follow up on run #${runNumberById.get(followUpTargetRun.id)} (${time(followUpTargetRun.startedAt)})… (Enter to send)`
              }
              rows={2}
              value={followUp}
            />
            <div className="automation-followup-bar">
              <small>
                {followUpTargetRun.result.sessionId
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
