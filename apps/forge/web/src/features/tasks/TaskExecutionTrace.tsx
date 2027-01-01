import { useEffect, useRef } from "react";
import type { NodeRun, NodeRunTraceItem, Task, WorkflowRunWithNodes } from "@forge/sdk";
import { ForgeDetails, ForgeSummary, StatusBeacon } from "@forge/ui";
import { z } from "zod";
import { getMessages } from "../../i18n";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";

export function filterVisibleTrace(
  trace: NodeRunTraceItem[] | null | undefined
): NodeRunTraceItem[] {
  if (!trace || trace.length === 0) {
    return [];
  }
  return trace.filter(
    (item) =>
      item.id !== "usage" &&
      !item.id.endsWith(":usage") &&
      item.id !== "resumed"
  );
}

const assignmentSchema = z.object({
  executorLabel: z.string().nullish(),
  model: z.string().nullish(),
  localCliPreset: z.string().nullish(),
  modelProvider: z.string().nullish(),
  role: z.string().nullish()
});

export function readNodeAssignment(run: WorkflowRunWithNodes["workflowRun"], id: string) {
  return assignmentSchema.safeParse(run.executorAssignments?.[id]).data;
}

function assignedLabel(run: WorkflowRunWithNodes["workflowRun"], id: string) {
  const assignment = readNodeAssignment(run, id);
  return assignment?.model?.trim() || assignment?.executorLabel?.replace(/^(?:Local CLI|Model API)\s*·\s*/, "");
}

function retryLabel(run: WorkflowRunWithNodes["workflowRun"], attempt: number) {
  return assignedLabel(run, "upgrade-" + Math.min(attempt - 1, 2)) || assignedLabel(run, "upgrade-1");
}

export function executionMembers(run: WorkflowRunWithNodes["workflowRun"], nodes: NodeRun[]) {
  const started = new Set<string>();
  const standby = new Set<string>();
  for (const node of nodes) {
    if (node.nodeId === "merge" || !(node.attemptCount ?? node.startedAt)) continue;
    const label = assignedLabel(run, node.nodeId);
    if (label) started.add(label);
    if (node.nodeId !== "execute") continue;
    for (const attempt of [2, 3]) {
      const upgrade = retryLabel(run, attempt);
      if (!upgrade) continue;
      if (attempt <= (node.attemptCount ?? 1)) started.add(upgrade);
      else standby.add(upgrade);
    }
  }
  const reviewer = assignedLabel(run, "reviewer");
  return { started: [...started], standby: [...standby].filter(label => !started.has(label) && label !== reviewer) };
}

export function readNodeExecutorLabel(
  workflowRun: WorkflowRunWithNodes["workflowRun"],
  nodeRun: NodeRun
): string {
  const retry = nodeRun.nodeId === "execute" && (nodeRun.attemptCount ?? 0) > 1 &&
    retryLabel(workflowRun, nodeRun.attemptCount!);
  return retry || assignedLabel(workflowRun, nodeRun.nodeId) || nodeRun.nodeId;
}

export function resolveNodeCustomRole(
  collaborators: Task["collaborators"] | undefined,
  nodeId: string
): string | null {
  if (!collaborators?.length) {
    return null;
  }
  const indexed = /^(?:step|parallel|worker)-(\d+)$/.exec(nodeId);
  if (indexed) {
    const role = collaborators[Number(indexed[1]) - 1]?.role?.trim();
    return role || null;
  }
  const duty = nodeId === "plan" ? "plan" : nodeId === "execute" ? "execute" : nodeId === "review" ? "review" : null;
  if (duty) {
    const role = collaborators.find((collaborator) => collaborator.duty === duty)?.role?.trim();
    return role || null;
  }
  return null;
}

export function nodeRole(run: WorkflowRunWithNodes["workflowRun"], node: NodeRun, task: Task, index: number, total: number, zh: boolean) {
  if (node.nodeId === "synthesize" && node.dependsOn.includes("parallel-evidence")) {
    return getMessages(zh ? "zh" : "en").taskViews.evidenceSynthesis;
  }
  const assignment = readNodeAssignment(run, node.nodeId);
  const custom = node.nodeId === "merge" || node.nodeId === "synthesize" ? null
    : assignment && "role" in assignment ? assignment.role : resolveNodeCustomRole(task.collaborators, node.nodeId);
  return formatNodeRoleLabel(node.nodeId, total, index, zh, custom);
}

export function formatNodeRoleLabel(
  nodeId: string,
  totalNodes: number,
  index: number,
  isZh: boolean,
  customRole?: string | null
): string {
  const trimmedRole = customRole?.trim();
  if (trimmedRole) return trimmedRole;
  if (nodeId === "plan") return isZh ? "只读规划" : "Plan (read only)";
  if (nodeId === "execute") {
    return isZh ? "任务执行" : "Execute";
  }
  if (nodeId === "synthesize") {
    return isZh ? "综合对比与汇总" : "Compare & Synthesize";
  }
  if (nodeId === "merge") {
    return isZh ? "合并与验证" : "Merge & Verify";
  }
  if (nodeId === "parallel-evidence") return getMessages(isZh ? "zh" : "en").taskViews.sampleAnalysis;
  if (nodeId === "parallel-causes") return getMessages(isZh ? "zh" : "en").taskViews.causeAnalysis;
  if (nodeId.startsWith("parallel-")) {
    return isZh ? `并行方案 #${index + 1}` : `Proposal #${index + 1}`;
  }
  if (nodeId.startsWith("worker-")) {
    const suffix = Number(nodeId.slice("worker-".length));
    const number = Number.isFinite(suffix) && suffix > 0 ? suffix : index + 1;
    return isZh ? `并行开发 #${number}` : `Worker #${number}`;
  }
  if (nodeId.startsWith("step-")) {
    if (index === 0) {
      return totalNodes === 2
        ? isZh
          ? "第 1 步 · 执行实现"
          : "Step 1 · Implement"
        : isZh
          ? "第 1 步 · 规划初稿"
          : "Step 1 · Plan & Draft";
    }
    if (index === totalNodes - 1) {
      return isZh
        ? `第 ${index + 1} 步 · 审查完善`
        : `Step ${index + 1} · Review & Refine`;
    }
    return isZh
      ? `第 ${index + 1} 步 · 深化完善`
      : `Step ${index + 1} · Refine`;
  }
  return nodeId;
}

export function formatChatTime(iso: string | null | undefined): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function formatDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
  nowMs: number | null
): string | null {
  if (!startedAt) {
    return null;
  }
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) {
    return null;
  }
  const end = finishedAt
    ? new Date(finishedAt).getTime()
    : nowMs ?? Date.now();
  if (Number.isNaN(end) || end < start) {
    return null;
  }
  const elapsedMs = end - start;
  if (elapsedMs < 1000) {
    return `${Math.max(100, Math.round(elapsedMs / 100) * 100)}ms`;
  }
  const totalSeconds = elapsedMs / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function getTraceKindIcon(
  kind: NodeRunTraceItem["kind"]
): "terminal" | "file" | "spark" | "done" | "plug" {
  switch (kind) {
    case "command":
      return "terminal";
    case "file_change":
      return "file";
    case "reasoning":
      return "spark";
    case "status":
      return "done";
    default:
      return "plug";
  }
}

function getTraceKindLabel(kind: NodeRunTraceItem["kind"], isZh: boolean): string {
  switch (kind) {
    case "command":
      return isZh ? "命令" : "Shell";
    case "file_change":
      return isZh ? "文件" : "File";
    case "reasoning":
      return isZh ? "思考" : "Think";
    case "status":
      return isZh ? "状态" : "Status";
    default:
      return isZh ? "工具" : "Tool";
  }
}

function getTraceStatusLabel(status: NodeRunTraceItem["status"], isZh: boolean): string {
  if (status === "running") return isZh ? "执行中" : "Running";
  if (status === "failed") return isZh ? "失败" : "Failed";
  return isZh ? "完成" : "Done";
}

export function traceTitle(item: NodeRunTraceItem, isZh: boolean) {
  const title = item.kind === "command" ? simplifyShellCommandTitle(item.title) : item.title;
  if (isZh && item.kind === "reasoning") {
    if (title === "Thinking" || title === "Reasoning") return "深度思考";
    if (title.startsWith("Thinking · ")) return title.replace(/^Thinking · /, "深度思考 · ");
  }
  if (item.id.startsWith("checks:")) return (isZh ? "验证通过 " : "Checks passed ") + title;
  if (isZh && item.id.startsWith("review:")) return title.replace(/^Review failed/, "评审失败").replace(/^Review/, "只读评审");
  if (isZh && item.id.startsWith("routing:") && (item.title.includes(" · Handoff · ") || item.title.startsWith("Plan · "))) {
    return title.replace(/^Plan · /, "规划 · ").replace(/^Execute task with /, "实现 · ")
      .replace(" · Handoff · ", " · ").replace(" · Read only", " · 只读");
  }
  if (!isZh || !item.id.startsWith("routing:")) return title;
  if (/^(Sample analysis|Root cause analysis|Evidence synthesis) · /.test(title)) {
    return title.replace(/^Sample analysis/, "数据与日志").replace(/^Root cause analysis/, "源码与根因")
      .replace(/^Evidence synthesis/, "汇总证据").replace("Local CLI · ", "").replace(" · Read only", " · 只读")
      .replace(" · powerful", " · 强力档").replace(" · standard", " · 标准档").replace(" · fast", " · 轻量档");
  }
  const categories: Record<string, string> = { simple: "简单任务", standard: "常规任务", complex: "复杂任务" };
  const goals: Record<string, string> = { balanced: "均衡", cost: "节省用量", quality: "质量优先", speed: "速度优先" };
  const tiers: Record<string, string> = { fast: "轻量", standard: "标准", powerful: "强力" };
  const match = /^Execute task with (.+?) · (simple|standard|complex) \/ (balanced|cost|quality|speed) · (.+?) · (fast|standard|powerful)$/.exec(item.title);
  if (!match) return title;
  const model = match[4]!.replace(/^Local CLI · /, "");
  return [model, categories[match[2]!], goals[match[3]!], tiers[match[5]!] + "档"].join(" · ");
}

const SHELL_WRAPPER_PATTERN = /^(?:\/[\w./-]+\/)?(?:ba|z)?sh\s+-(?:l)?c\s+/i;

function simplifyShellCommandTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  const match = /^((?:Shell|Bash|bash|exec|run_command|command|Tool):\s*)([\s\S]+)$/i.exec(trimmed);
  const prefix = match?.[1] ?? "";
  const command = match?.[2] ?? trimmed;
  if (!SHELL_WRAPPER_PATTERN.test(command)) {
    return rawTitle;
  }
  let unwrapped = command.replace(SHELL_WRAPPER_PATTERN, "").trim();
  const quoted = /^(["'])([\s\S]*)\1$/.exec(unwrapped);
  if (quoted) {
    unwrapped = quoted[2]!.trim();
  }
  return prefix + unwrapped;
}

interface ParsedThinkingMetrics {
  tokens: number | null;
  seconds: number | null;
  rawMeta: string | null;
}

function parseMetricOnlyReasoning(item: NodeRunTraceItem): ParsedThinkingMetrics | null {
  if (item.kind !== "reasoning") {
    return null;
  }
  if (item.output?.trim() || item.detail?.trim()) {
    return null;
  }
  const title = item.title.trim();
  if (title === "Thinking" || title === "Reasoning") {
    return { tokens: null, seconds: null, rawMeta: null };
  }
  const match = /^(?:Thinking|Reasoning)\s*·\s*(.+)$/i.exec(title);
  if (!match) {
    return null;
  }
  const rawMeta = match[1]!.trim();
  const tokenMatch = /([\d,]+)\s*tokens?\b/i.exec(rawMeta);
  const secondsMatch = /([\d.]+)\s*s\b/i.exec(rawMeta);
  const parsedTokens = tokenMatch ? Number(tokenMatch[1]!.replace(/,/g, "")) : null;
  const parsedSeconds = secondsMatch ? Number(secondsMatch[1]!) : null;
  return {
    tokens: typeof parsedTokens === "number" && Number.isFinite(parsedTokens) ? parsedTokens : null,
    seconds: typeof parsedSeconds === "number" && Number.isFinite(parsedSeconds) ? parsedSeconds : null,
    rawMeta
  };
}

function formatThinkingMetricsSummary(
  tokens: number | null,
  seconds: number | null,
  rawMeta: string | null
): string | null {
  const parts: string[] = [];
  if (typeof tokens === "number" && tokens > 0) {
    parts.push(`${tokens.toLocaleString()} tokens`);
  }
  if (typeof seconds === "number" && seconds > 0) {
    parts.push(`${seconds.toFixed(1)}s`);
  }
  if (parts.length > 0) {
    return parts.join(" · ");
  }
  return rawMeta;
}

type TraceSegment =
  | { type: "reasoning"; item: NodeRunTraceItem }
  | {
      type: "thinking_metrics";
      id: string;
      status: NodeRunTraceItem["status"];
      count: number;
      tokens: number | null;
      seconds: number | null;
      rawMeta: string | null;
    }
  | { type: "operations"; id: string; items: NodeRunTraceItem[] };

function buildTraceSegments(trace: NodeRunTraceItem[]): TraceSegment[] {
  const segments: TraceSegment[] = [];
  for (const item of trace) {
    if (item.kind === "reasoning") {
      const metrics = parseMetricOnlyReasoning(item);
      if (metrics) {
        const previous = segments.at(-1);
        const canMerge =
          item.status === "succeeded" &&
          previous?.type === "thinking_metrics" &&
          previous.status === "succeeded" &&
          (metrics.tokens !== null || metrics.seconds !== null || !metrics.rawMeta) &&
          (previous.tokens !== null || previous.seconds !== null || !previous.rawMeta);
        if (canMerge) {
          previous.count += 1;
          if (metrics.tokens !== null) {
            previous.tokens = (previous.tokens ?? 0) + metrics.tokens;
          }
          if (metrics.seconds !== null) {
            previous.seconds = (previous.seconds ?? 0) + metrics.seconds;
          }
        } else {
          segments.push({
            type: "thinking_metrics",
            id: item.id,
            status: item.status,
            count: 1,
            tokens: metrics.tokens,
            seconds: metrics.seconds,
            rawMeta: metrics.rawMeta
          });
        }
        continue;
      }
      segments.push({ type: "reasoning", item });
      continue;
    }
    const previous = segments.at(-1);
    if (previous?.type === "operations") {
      previous.items.push(item);
    } else {
      segments.push({ type: "operations", id: `ops-${item.id}`, items: [item] });
    }
  }
  return segments;
}

function summarizeOperationsGroup(items: NodeRunTraceItem[], isZh: boolean): string {
  const activeOp = [...items].reverse().find((item) => item.status === "running");
  if (activeOp) {
    return isZh
      ? `正在执行：${traceTitle(activeOp, true)}（共 ${items.length} 步）`
      : `Running: ${traceTitle(activeOp, false)} (${items.length} steps)`;
  }

  const commands = items.filter((item) => item.kind === "command").length;
  const tools = items.filter((item) => item.kind === "tool_call").length;
  const files = items.filter((item) => item.kind === "file_change").length;
  const statuses = items.filter((item) => item.kind === "status").length;

  const parts: string[] = [];
  if (commands > 0) parts.push(isZh ? `${commands} 条命令` : `${commands} ${commands === 1 ? "command" : "commands"}`);
  if (tools > 0) parts.push(isZh ? `${tools} 次工具` : `${tools} ${tools === 1 ? "tool" : "tools"}`);
  if (files > 0) parts.push(isZh ? `${files} 处文件变更` : `${files} ${files === 1 ? "file edit" : "file edits"}`);
  if (statuses > 0) parts.push(isZh ? `${statuses} 条状态` : `${statuses} status`);

  if (parts.length === 1) {
    if (commands === items.length) return isZh ? `已执行 ${commands} 条命令` : `Ran ${parts[0]}`;
    if (tools === items.length) return isZh ? `已调用 ${tools} 次工具` : `Ran ${parts[0]}`;
    if (files === items.length) return isZh ? `已变更 ${files} 处文件` : `Applied ${parts[0]}`;
    return isZh ? `已记录 ${statuses} 条状态` : `Recorded ${parts[0]}`;
  }

  return isZh
    ? `已执行 ${items.length} 步操作（${parts.join(" · ")}）`
    : `Ran ${items.length} operations (${parts.join(" · ")})`;
}

function resolveOperationPayload(
  item: NodeRunTraceItem,
  displayTitle: string,
  isZh: boolean
): { text: string; label: string } | null {
  const rawOutput = item.output ?? "";
  const trimmedOutput = rawOutput.trim();
  const trimmedDetail = item.detail?.trim() ?? "";
  const strippedTitle = displayTitle
    .replace(/^(?:Shell|Bash|Edit|Read|Tool):\s*/i, "")
    .replace(/(?:…|\.{3})$/, "")
    .trim();
  const hasExtraDetail =
    Boolean(trimmedDetail) &&
    trimmedDetail !== displayTitle &&
    trimmedDetail !== strippedTitle &&
    !displayTitle.includes(trimmedDetail);

  if (trimmedOutput) {
    return {
      text: hasExtraDetail ? `$ ${trimmedDetail}\n\n${rawOutput}` : rawOutput,
      label: isZh ? "查看输出" : "Output"
    };
  }
  if (hasExtraDetail) {
    return {
      text: trimmedDetail,
      label: isZh ? "查看详情" : "Details"
    };
  }
  return null;
}

function renderOperationTitle(displayTitle: string) {
  const match = /^([A-Za-z0-9_.-]+:\s+)(.+)$/.exec(displayTitle);
  if (!match) {
    return (
      <span className="codex-trace-op-title" data-forge-hint={displayTitle}>
        {displayTitle}
      </span>
    );
  }
  return (
    <span className="codex-trace-op-title" data-forge-hint={displayTitle}>
      <span className="codex-trace-op-verb">{match[1]}</span>
      <span className="codex-trace-op-arg">{match[2]}</span>
    </span>
  );
}

function renderOperationRow(item: NodeRunTraceItem, isZh: boolean) {
  const displayTitle = traceTitle(item, isZh);
  const payload = resolveOperationPayload(item, displayTitle, isZh);
  const durationLabel =
    item.status !== "running" && item.startedAt && item.finishedAt
      ? formatDuration(item.startedAt, item.finishedAt, null)
      : null;
  const duration = durationLabel ? (
    <span className="codex-trace-op-duration">{durationLabel}</span>
  ) : null;
  const glyph = (
    <span
      aria-label={getTraceKindLabel(item.kind, isZh)}
      className={`codex-trace-glyph kind-${item.kind}`}
    >
      {item.status === "running" ? (
        <StatusBeacon pulse size="sm" tone="info" />
      ) : (
        <WorkspaceIcon name={getTraceKindIcon(item.kind)} />
      )}
    </span>
  );
  const stateLabel =
    item.status !== "succeeded" ? (
      <span className={`codex-trace-state status-${item.status}`}>
        {getTraceStatusLabel(item.status, isZh)}
      </span>
    ) : null;

  if (!payload) {
    return (
      <div className={`codex-trace-op-row status-${item.status}`}>
        {glyph}
        {renderOperationTitle(displayTitle)}
        {duration}
        {stateLabel}
      </div>
    );
  }

  return (
    <ForgeDetails className={`codex-trace-op-details status-${item.status}`}>
      <ForgeSummary className="codex-trace-op-row codex-trace-op-summary">
        {glyph}
        {renderOperationTitle(displayTitle)}
        {duration}
        {stateLabel}
        <span className="codex-trace-output-hint">
          <span className="when-closed">{payload.label}</span>
          <span className="when-open">{isZh ? "收起" : "Hide"}</span>
        </span>
      </ForgeSummary>
      <pre className="codex-trace-output-pre">{payload.text}</pre>
    </ForgeDetails>
  );
}

function renderThinkingMetricsRow(
  segment: Extract<TraceSegment, { type: "thinking_metrics" }>,
  isZh: boolean
) {
  const isRunning = segment.status === "running";
  const baseLabel = isRunning
    ? isZh
      ? "正在深度思考"
      : "Thinking"
    : isZh
      ? "深度思考"
      : "Thinking";
  const metaText = formatThinkingMetricsSummary(
    segment.tokens,
    segment.seconds,
    segment.rawMeta
  );
  const stateLabel =
    segment.status !== "succeeded" ? (
      <span className={`codex-trace-state status-${segment.status}`}>
        {getTraceStatusLabel(segment.status, isZh)}
      </span>
    ) : null;

  return (
    <li
      className={`codex-trace-thinking-entry status-${segment.status}`}
      data-testid="trace-thinking-metrics"
      key={segment.id}
    >
      <div className="codex-trace-thinking-row">
        <span
          aria-label={getTraceKindLabel("reasoning", isZh)}
          className="codex-trace-glyph kind-reasoning"
        >
          {isRunning ? (
            <StatusBeacon pulse size="sm" tone="info" />
          ) : (
            <WorkspaceIcon name="spark" />
          )}
        </span>
        <span className="codex-trace-thinking-label">{baseLabel}</span>
        {segment.count > 1 ? (
          <span className="codex-trace-thinking-count">×{segment.count}</span>
        ) : null}
        {metaText ? (
          <span className="codex-trace-thinking-meta">{metaText}</span>
        ) : null}
        {stateLabel}
      </div>
    </li>
  );
}

function renderReasoningItem(item: NodeRunTraceItem, isZh: boolean) {
  const displayTitle = traceTitle(item, isZh);
  const trimmedOutput = (item.output ?? item.detail ?? "").trim();
  const hasExtendedBody = Boolean(trimmedOutput) && trimmedOutput !== item.title.trim();
  const rawTitlePrefix = item.title.trim().replace(/(?:…|\.{3})$/, "").trim();
  const titleIsRedundant =
    item.title === "Thinking" ||
    item.title === "Reasoning" ||
    (Boolean(rawTitlePrefix) && trimmedOutput.includes(rawTitlePrefix));
  const stateLabel =
    item.status !== "succeeded" ? (
      <span className={`codex-trace-state status-${item.status}`}>
        {getTraceStatusLabel(item.status, isZh)}
      </span>
    ) : null;
  const glyph = (
    <span
      aria-label={getTraceKindLabel("reasoning", isZh)}
      className="codex-trace-glyph kind-reasoning"
    >
      {item.status === "running" ? (
        <StatusBeacon pulse size="sm" tone="info" />
      ) : (
        <WorkspaceIcon name="spark" />
      )}
    </span>
  );

  if (hasExtendedBody && titleIsRedundant) {
    return (
      <li className={`codex-trace-item status-${item.status} is-reasoning`} key={item.id}>
        <div className="codex-trace-reasoning-row">
          {glyph}
          <div className="codex-trace-reasoning-body" data-testid="trace-reasoning-body">
            {trimmedOutput}
          </div>
          {stateLabel}
        </div>
      </li>
    );
  }

  return (
    <li className={`codex-trace-item status-${item.status} is-reasoning`} key={item.id}>
      <div className="codex-trace-item-head">
        {glyph}
        <span className="codex-trace-title">{trimmedOutput || displayTitle}</span>
        {stateLabel}
      </div>
      {hasExtendedBody ? (
        <div className="codex-trace-reasoning-body is-indented" data-testid="trace-reasoning-body">
          {trimmedOutput}
        </div>
      ) : null}
    </li>
  );
}

export function TraceTimelineList({
  trace,
  isZh,
  isRunning = false
}: {
  trace: NodeRunTraceItem[];
  isZh: boolean;
  isRunning?: boolean;
}) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const previousCountRef = useRef(0);
  const hasReasoning = trace.some((item) => item.kind === "reasoning");
  const segments = buildTraceSegments(trace);

  useEffect(() => {
    const el = listRef.current;
    if (!el || !isRunning) {
      previousCountRef.current = trace.length;
      return;
    }
    const grew = trace.length > previousCountRef.current;
    previousCountRef.current = trace.length;
    if (!grew) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 80) {
      el.scrollTop = el.scrollHeight;
    }
  }, [isRunning, trace.length]);

  return (
    <ul className="codex-trace-list" ref={listRef}>
      {segments.map((segment) => {
        if (segment.type === "thinking_metrics") {
          return renderThinkingMetricsRow(segment, isZh);
        }
        if (segment.type === "reasoning") {
          return renderReasoningItem(segment.item, isZh);
        }

        const { items, id } = segment;
        const shouldCollapseBatch = hasReasoning && items.length > 1;
        if (!shouldCollapseBatch) {
          return items.map((op) => (
            <li className={`codex-trace-op-entry status-${op.status}`} key={op.id}>
              {renderOperationRow(op, isZh)}
            </li>
          ));
        }

        const groupFailedCount = items.filter((item) => item.status === "failed").length;
        const groupRunning = items.some((item) => item.status === "running");

        return (
          <li className="codex-trace-ops-entry" key={id}>
            <ForgeDetails
              className={`codex-trace-ops-group${groupRunning ? " is-running" : ""}${
                groupFailedCount > 0 ? " has-failed" : ""
              }`}
              data-testid="trace-ops-group"
            >
              <ForgeSummary className="codex-trace-ops-summary">
                <span className="codex-trace-glyph is-group">
                  {groupRunning ? (
                    <StatusBeacon pulse size="sm" tone="info" />
                  ) : (
                    <WorkspaceIcon name="layers" />
                  )}
                </span>
                <span className="codex-trace-ops-summary-text">
                  {summarizeOperationsGroup(items, isZh)}
                </span>
                {groupFailedCount > 0 ? (
                  <span className="codex-trace-ops-failed">
                    {isZh ? `${groupFailedCount} 项失败` : `${groupFailedCount} failed`}
                  </span>
                ) : null}
                <span className="codex-trace-ops-hint">
                  <span className="when-closed">{isZh ? "展开" : "Expand"}</span>
                  <span className="when-open">{isZh ? "收起" : "Collapse"}</span>
                </span>
              </ForgeSummary>
              <ul className="codex-trace-ops-list">
                {items.map((op) => (
                  <li className={`codex-trace-op-entry status-${op.status}`} key={op.id}>
                    {renderOperationRow(op, isZh)}
                  </li>
                ))}
              </ul>
            </ForgeDetails>
          </li>
        );
      })}
    </ul>
  );
}

export function ExecutionTraceSection({
  trace,
  isRunning,
  isZh,
  nodeStatus
}: {
  trace: NodeRunTraceItem[];
  isRunning: boolean;
  isZh: boolean;
  nodeStatus?: NodeRun["status"];
}) {
  const visibleTrace = filterVisibleTrace(trace);
  if (visibleTrace.length === 0) {
    return null;
  }
  const activeStep = [...visibleTrace].reverse().find((item) => item.status === "running");
  const failedCount = visibleTrace.filter((item) => item.status === "failed").length;
  const reasoningCount = visibleTrace.filter((item) => item.kind === "reasoning").length;
  const executed = visibleTrace.length === 1 ? "1 step executed" : `${visibleTrace.length} steps executed`;

  const summaryText = activeStep
    ? activeStep.kind === "reasoning"
      ? isZh
        ? `正在思考：${traceTitle(activeStep, isZh)}（第 ${visibleTrace.length} 步）`
        : `Thinking: ${traceTitle(activeStep, isZh)} (step ${visibleTrace.length})`
      : isZh
        ? `正在执行：${traceTitle(activeStep, isZh)}（第 ${visibleTrace.length} 步）`
        : `Running: ${traceTitle(activeStep, isZh)} (step ${visibleTrace.length})`
    : reasoningCount > 0 && failedCount > 0
      ? isZh
        ? `已执行 ${visibleTrace.length} 个步骤（含 ${reasoningCount} 段思考，${failedCount} 项失败）`
        : `${executed} (${reasoningCount} thinking, ${failedCount} failed)`
      : failedCount > 0
        ? isZh
          ? `已执行 ${visibleTrace.length} 个步骤（${failedCount} 项失败）`
          : `${executed} (${failedCount} failed)`
        : reasoningCount > 0
          ? isZh
            ? `已执行 ${visibleTrace.length} 个步骤（含 ${reasoningCount} 段思考）`
            : `${executed} (${reasoningCount} thinking)`
          : isZh
            ? `已执行 ${visibleTrace.length} 个步骤`
            : executed;

  const beaconTone = activeStep || isRunning
    ? "info"
    : failedCount > 0
      ? nodeStatus === "succeeded"
        ? "warning"
        : "danger"
      : "success";

  return (
    <ForgeDetails
      className={`codex-trace-box${isRunning ? " is-running" : ""}`}
      data-testid="node-execution-trace"
      open={reasoningCount > 0 && (isRunning || failedCount > 0)}
    >
      <ForgeSummary className="codex-trace-summary">
        <StatusBeacon
          pulse={Boolean(activeStep)}
          size="sm"
          tone={beaconTone}
        />
        <span className="codex-trace-summary-text">{summaryText}</span>
      </ForgeSummary>
      <TraceTimelineList isRunning={isRunning} isZh={isZh} trace={visibleTrace} />
    </ForgeDetails>
  );
}

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;

export function stripAnsiText(value: string): string {
  return value.replace(ANSI_ESCAPE_PATTERN, "");
}

const verificationCommandSchema = z.object({
  command: z.string(),
  passed: z.boolean(),
  exitCode: z.number().nullable().optional(),
  durationMs: z.number().nullable().optional(),
  stdout: z.string().nullable().optional(),
  stderr: z.string().nullable().optional()
});

const verificationEvaluationSchema = z.object({
  passed: z.boolean(),
  summary: z.string().optional(),
  failedCriteria: z.array(z.string()).optional(),
  feedback: z.string().nullable().optional()
});

const verificationOutputSchema = z.object({
  verifyCommands: z.array(verificationCommandSchema).optional(),
  evaluation: verificationEvaluationSchema.nullable().optional()
});

type VerificationCommand = z.infer<typeof verificationCommandSchema>;
type VerificationEvaluation = z.infer<typeof verificationEvaluationSchema>;

function parseVerificationOutput(raw: string): {
  verifyCommands: VerificationCommand[];
  evaluation: VerificationEvaluation | null;
} | null {
  try {
    const parsed = verificationOutputSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return null;
    }
    const verifyCommands = parsed.data.verifyCommands ?? [];
    const evaluation = parsed.data.evaluation ?? null;
    if (verifyCommands.length === 0 && !evaluation) {
      return null;
    }
    return { verifyCommands, evaluation };
  } catch {
    return null;
  }
}

function formatMilliseconds(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    return null;
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function totalVerificationDuration(commands: VerificationCommand[]): string | null {
  let total = 0;
  let hasDuration = false;
  for (const command of commands) {
    if (
      typeof command.durationMs === "number" &&
      Number.isFinite(command.durationMs) &&
      command.durationMs >= 0
    ) {
      total += command.durationMs;
      hasDuration = true;
    }
  }
  return hasDuration ? formatMilliseconds(total) : null;
}

export function VerificationOutputSection({
  verificationOutput,
  isZh
}: {
  verificationOutput?: string | null;
  isZh: boolean;
}) {
  const raw = verificationOutput ?? "";
  if (!raw.trim()) {
    return null;
  }
  const parsed = parseVerificationOutput(raw);

  if (!parsed) {
    const plain = stripAnsiText(raw).trim();
    if (!plain) {
      return null;
    }
    return (
      <ForgeDetails
        className="codex-verify-panel codex-verify-fallback"
        data-testid="verification-output"
      >
        <ForgeSummary className="codex-verify-summary">
          <StatusBeacon size="sm" tone="neutral" />
          <span className="codex-verify-summary-text">
            {isZh ? "验证命令输出" : "Verification output"}
          </span>
        </ForgeSummary>
        <pre className="codex-verify-plain">{plain}</pre>
      </ForgeDetails>
    );
  }

  const { verifyCommands, evaluation } = parsed;
  const failedCommands = verifyCommands.filter((command) => !command.passed).length;
  const evaluationFailed = evaluation?.passed === false;
  const allPassed = failedCommands === 0 && !evaluationFailed;
  const totalDuration = totalVerificationDuration(verifyCommands);

  let summary: string;
  if (allPassed) {
    summary =
      verifyCommands.length > 0
        ? isZh
          ? `自动验证通过 · ${verifyCommands.length}/${verifyCommands.length}`
          : `Verification passed · ${verifyCommands.length}/${verifyCommands.length}`
        : isZh
          ? "自动验证通过"
          : "Verification passed";
  } else if (failedCommands > 0) {
    summary = isZh
      ? `自动验证未通过 · ${failedCommands}/${verifyCommands.length} 失败`
      : `Verification failed · ${failedCommands}/${verifyCommands.length} failed`;
  } else {
    summary = isZh ? "自动验证未通过 · 评审未通过" : "Verification failed · Review failed";
  }
  if (totalDuration) {
    summary += isZh ? ` · 总耗时 ${totalDuration}` : ` · ${totalDuration} total`;
  }

  return (
    <ForgeDetails
      className={`codex-verify-panel${allPassed ? " is-passed" : " is-failed"}`}
      data-testid="verification-output"
      open={!allPassed}
    >
      <ForgeSummary className="codex-verify-summary">
        <StatusBeacon size="sm" tone={allPassed ? "success" : "danger"} />
        <span className="codex-verify-summary-text">{summary}</span>
      </ForgeSummary>
      <div className="codex-verify-body">
        {verifyCommands.length > 0 ? (
          <ul className="codex-verify-commands">
            {verifyCommands.map((result, index) => {
              const duration = formatMilliseconds(result.durationMs);
              const stdout = stripAnsiText(result.stdout ?? "");
              const stderr = stripAnsiText(result.stderr ?? "");
              return (
                <li
                  className={`codex-verify-command${result.passed ? " is-passed" : " is-failed"}`}
                  key={`${index}-${result.command}`}
                >
                  <div className="codex-verify-command-head">
                    <span className="codex-verify-mark" aria-hidden="true">
                      {result.passed ? "✓" : "✕"}
                    </span>
                    <code className="codex-verify-command-text">{result.command}</code>
                    <span className="codex-verify-command-meta">
                      {duration ? <span className="codex-verify-duration">{duration}</span> : null}
                      {typeof result.exitCode === "number" ? (
                        <span className="codex-verify-exit">exit {result.exitCode}</span>
                      ) : null}
                    </span>
                  </div>
                  {stdout.trim() ? (
                    <pre className="codex-verify-log" data-stream="stdout">
                      {stdout}
                    </pre>
                  ) : null}
                  {stderr.trim() ? (
                    <pre className="codex-verify-log is-stderr" data-stream="stderr">
                      {stderr}
                    </pre>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {evaluation ? (
          <div
            className={`codex-verify-evaluation${evaluation.passed ? " is-passed" : " is-failed"}`}
            data-testid="verification-evaluation"
          >
            <div className="codex-verify-command-head">
              <span className="codex-verify-mark" aria-hidden="true">
                {evaluation.passed ? "✓" : "✕"}
              </span>
              <span className="codex-verify-evaluation-title">
                {evaluation.summary?.trim() || (isZh ? "验收评审" : "Exit review")}
              </span>
            </div>
            {evaluation.failedCriteria?.length ? (
              <ul className="codex-verify-criteria">
                {evaluation.failedCriteria.map((criterion, index) => (
                  <li key={`${index}-${criterion}`}>{criterion}</li>
                ))}
              </ul>
            ) : null}
            {evaluation.feedback?.trim() ? (
              <pre className="codex-verify-log">{stripAnsiText(evaluation.feedback)}</pre>
            ) : null}
          </div>
        ) : null}
      </div>
    </ForgeDetails>
  );
}
