import { StatusBadge, ForgeButton, ForgeInput } from "@forge/ui";
import { useState } from "react";
import type { AttentionInboxItem, Task, WorkflowRunWithNodes } from "@forge/sdk";
import { getMessages } from "../../i18n";
import { getOrderedWorkflowRuns } from "./runs";

type AttentionInboxPanelProps = {
  directTasks?: Task[];
  onOpenDirectTask?: (task: Task) => void;
  locale: "zh" | "en";
  items: AttentionInboxItem[];
  planningErrorIds?: ReadonlySet<string>;
  workflowRunsByTaskId: Record<string, WorkflowRunWithNodes[]>;
  onOpenRun: (selection: { taskId: string; workflowRunId: string }) => void;
  onLocate?: (item: AttentionInboxItem) => void;
  onApproveNode: (item: AttentionInboxItem) => Promise<void>;
  onRequestChangesNode: (item: AttentionInboxItem, feedback: string) => Promise<void>;
  onRetryNode: (item: AttentionInboxItem) => Promise<void>;
  onAcceptTask: (item: AttentionInboxItem) => Promise<void>;
  onOpenClarification: (item: AttentionInboxItem) => void;
};

export function getInboxRunAction(
  { kind, taskId, workflowRunId }: AttentionInboxItem,
  runs: AttentionInboxPanelProps["workflowRunsByTaskId"],
  open: AttentionInboxPanelProps["onOpenRun"]
) {
  if (!taskId) return;
  if (kind === "task_acceptance") {
    const latest = getOrderedWorkflowRuns(runs[taskId] ?? [])[0]?.workflowRun;
    if (latest?.taskId !== taskId || latest.status !== "succeeded" || !latest.id) return;
    return () => open({ taskId, workflowRunId: latest.id });
  }
  if (!kind.startsWith("node_") || !workflowRunId) return;
  if (!runs[taskId]?.some(({ workflowRun }) => workflowRun.id === workflowRunId)) return;
  return () => open({ taskId, workflowRunId });
}

export function createInboxActionRunner(update: (ids: Set<string>) => void) {
  const pending = new Set<string>();
  return async (id: string, action: () => Promise<void>) => {
    if (pending.has(id)) return;
    pending.add(id);
    update(new Set(pending));
    try {
      await action();
    } finally {
      pending.delete(id);
      update(new Set(pending));
    }
  };
}

const groups = ["issues", "clarify", "review", "accept"] as const;
type Group = typeof groups[number];

function InboxDetail({ detail, locale }: { detail: string; locale: "zh" | "en" }) {
  const [full, setFull] = useState(false);
  const copy = getMessages(locale).workspace;
  const long = detail.length > 260;
  return (
    <div>
      <p className="attention-inbox-detail">{long && !full ? detail.slice(0, 260) + "…" : detail}</p>
      {long && (
        <ForgeButton type="button" size="xs" variant="ghost" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? copy.hideFullDetail : copy.showFullDetail}
        </ForgeButton>
      )}
    </div>
  );
}

export function AttentionInboxPanel({
  directTasks = [],
  onOpenDirectTask,
  locale,
  items,
  planningErrorIds,
  workflowRunsByTaskId,
  onOpenRun,
  onLocate,
  onApproveNode,
  onRequestChangesNode,
  onRetryNode,
  onAcceptTask,
  onOpenClarification
}: AttentionInboxPanelProps) {
  const isZh = locale === "zh";
  const [feedbackById, setFeedbackById] = useState<Record<string, string>>({});
  const [view, setView] = useState<Group | "all" | "first">("first");
  const [busyIds, setBusyIds] = useState(() => new Set<string>());
  const [runAction] = useState(() => createInboxActionRunner(setBusyIds));

  const count = items.length + directTasks.length;
  const copy = getMessages(locale);
  const counts = { issues: 0, clarify: 0, review: 0, accept: 0 };
  function itemGroup(item: AttentionInboxItem): Group {
    switch (item.kind) {
      case "node_review": return "review";
      case "task_acceptance": return "accept";
      case "requirement_clarification": return planningErrorIds?.has(item.requirementId) ? "issues" : "clarify";
      default: return "issues";
    }
  }
  const directGroup = (task: Task) => task.status === "failed" ? "issues" : "accept";
  for (const item of items) counts[itemGroup(item)]++;
  for (const task of directTasks) counts[directGroup(task)]++;
  const available = groups.filter(group => counts[group] > 0);
  const filter = view === "first" || view === "all" ? null : view;
  if (count < 2 && view !== "first") setView("first");
  else if (filter && (!counts[filter] || available.length < 2)) setView("all");
  const expanded = view !== "first";
  if (count === 0) {
    return null;
  }

  return (
    <section
      className="attention-inbox-panel"
      aria-label={isZh ? "待处理例外队列" : "Attention Inbox"}
      data-testid="attention-inbox"
    >
      <div className="attention-inbox-header">
        <div>
          <p className="studio-label">
            {copy.workspace.attention}
          </p>
          <h3>
            {isZh
              ? `当前有 ${count} 项需要你处理`
              : `${count} item${count > 1 ? "s need" : " needs"} your attention`}
          </h3>
        </div>
        {count > 1 && <ForgeButton type="button" aria-expanded={view === "all"} variant="secondary" onClick={() => setView(view === "all" ? "first" : "all")}>
          {view === "all" ? (isZh ? "收起" : "Collapse") : (isZh ? "查看全部" : "Show all")}
        </ForgeButton>}
      </div>
      {available.length > 1 && (
        <div className="attention-inbox-actions">
          {available.map(group => (
            <ForgeButton key={group} type="button" size="xs" aria-pressed={filter === group}
              variant={filter === group ? "secondary" : "ghost"}
              onClick={() => setView(filter === group ? "first" : group)}>
              {copy.workspace.inboxGroups[group]} {counts[group]}
            </ForgeButton>
          ))}
        </div>
      )}

      <div className="attention-inbox-list">
        {directTasks.filter(task => !filter || directGroup(task) === filter).map((task, index) => (
          <article hidden={!expanded && items.length + index > 0} className="attention-inbox-item" key={task.id}>
            <div className="attention-inbox-copy">
              <div className="integration-card-title">
                <StatusBadge showBeacon={false} tone={task.status === "failed" ? "danger" : "info"}>
                  {copy.taskStatus[task.status]}
                </StatusBadge>
                <strong>{task.title}</strong>
              </div>
            </div>
            <div className="attention-inbox-actions">
              <ForgeButton onClick={() => onOpenDirectTask?.(task)}>{isZh ? "查看任务" : "Open Task"}</ForgeButton>
            </div>
          </article>
        ))}
        {items.filter(item => !filter || itemGroup(item) === filter).map((item, index) => {
          const isBusy = busyIds.has(item.id);
          const openRun = getInboxRunAction(item, workflowRunsByTaskId, onOpenRun);
          const isPlanningError =
            item.kind === "requirement_clarification" &&
            Boolean(planningErrorIds?.has(item.requirementId));
          const badge =
            item.kind === "node_review"
              ? { label: isZh ? "待评审" : "Review", tone: "warning" as const }
              : item.kind === "node_blocked"
                ? { label: isZh ? "已阻塞" : "Blocked", tone: "danger" as const }
                : item.kind === "node_failed"
                  ? { label: isZh ? "失败" : "Failed", tone: "danger" as const }
                  : item.kind === "task_acceptance"
                    ? { label: copy.taskViews.reviewStatus, tone: "info" as const }
                    : isPlanningError
                      ? { label: isZh ? "拆解失败" : "Plan failed", tone: "danger" as const }
                      : { label: isZh ? "待澄清" : "Clarify", tone: "warning" as const };

          return (
            <article hidden={!expanded && index > 0} className="attention-inbox-item" key={item.id}>
              <div className="attention-inbox-copy">
                <div className="integration-card-title">
                  <StatusBadge showBeacon={false} tone={badge.tone}>{badge.label}</StatusBadge>
                  {isBusy && <span role="status">{copy.workspace.processing}</span>}
                  {item.taskTitle && item.requirementTitle ? (
                    <span className="attention-inbox-req">{item.requirementTitle}</span>
                  ) : null}
                  <strong>{isZh && item.taskTitle ? [item.taskTitle, item.nodeId].filter(Boolean).join(" · ") : item.summary}</strong>
                  {typeof item.attemptCount === "number" && item.attemptCount > 0 ? (
                    <StatusBadge showBeacon={false}>
                      {isZh ? `尝试 #${item.attemptCount}` : `Attempt #${item.attemptCount}`}
                    </StatusBadge>
                  ) : null}
                </div>
                {item.detail && <InboxDetail detail={item.detail} locale={locale} />}
              </div>

              <div className="attention-inbox-actions">
                {onLocate && item.kind !== "requirement_clarification" && (item.taskId || item.requirementId) ? (
                  <ForgeButton
                    type="button"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => onLocate(item)}
                  >
                    {copy.workspace.locateInWorkspace}
                  </ForgeButton>
                ) : null}
                {openRun && (
                  <ForgeButton type="button" variant="ghost" aria-haspopup="dialog" disabled={isBusy} onClick={openRun}>
                    {copy.workspace.viewRun}
                  </ForgeButton>
                )}
                {item.kind === "node_review" ? (
                  <>
                    <ForgeInput
                      aria-label={isZh ? "打回修改意见" : "Change request feedback"}
                      className="attention-feedback-input"
                      disabled={isBusy}
                      onChange={(event) =>
                        setFeedbackById((prev) => ({
                          ...prev,
                          [item.id]: event.target.value
                        }))
                      }
                      placeholder={
                        isZh ? "打回意见（可选）" : "Feedback if requesting changes..."
                      }
                      type="text"
                      value={feedbackById[item.id] ?? ""}
                    />
                    <ForgeButton variant="ember"
                      disabled={isBusy}
                      onClick={() => void runAction(item.id, () => onApproveNode(item))}
                      type="button"
                    >
                      {isZh ? "通过" : "Approve"}
                    </ForgeButton>
                    <ForgeButton
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction(item.id, () =>
                          onRequestChangesNode(item, feedbackById[item.id] ?? "")
                        )
                      }
                      type="button"
                    >
                      {isZh ? "打回重跑" : "Request Changes"}
                    </ForgeButton>
                  </>
                ) : item.kind === "node_blocked" || item.kind === "node_failed" ? (
                  <ForgeButton variant="ember"
                    disabled={isBusy}
                    onClick={() => void runAction(item.id, () => onRetryNode(item))}
                    type="button"
                  >
                    {isZh ? "重试节点" : "Retry Node"}
                  </ForgeButton>
                ) : item.kind === "task_acceptance" ? (
                  <ForgeButton variant="ember"
                    disabled={isBusy}
                    onClick={() => void runAction(item.id, () => onAcceptTask(item))}
                    type="button"
                  >
                    {item.taskId ? copy.taskViews.complete : copy.workspace.acceptRequirement}
                  </ForgeButton>
                ) : (
                  <ForgeButton
                    variant={isPlanningError ? "ember" : "secondary"}
                    aria-label={
                      isPlanningError
                        ? copy.workspace.retryDecompositionAriaLabel(item.requirementTitle)
                        : copy.workspace.answerClarificationAriaLabel(item.requirementTitle)
                    }
                    onClick={() => onOpenClarification(item)}
                    type="button"
                  >
                    {isPlanningError
                      ? copy.workspace.retryDecomposition
                      : copy.workspace.answerClarification}
                  </ForgeButton>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
