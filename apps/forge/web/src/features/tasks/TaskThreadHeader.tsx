import { getMessages } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import type { Task } from "@forge/sdk";
import { ExecutorBadge, ForgeButton, IconButton, MoreHorizontalIcon, StatusBadge } from "@forge/ui";
import { getMergeButtonLabel, type MergeProgressPhase } from "../../shared/components/MergeProgressBanner";
import { getStatusTone, getTaskProtocolKind, renderTaskModelSummary } from "./task-presentation";

type TaskThreadHeaderProps = {
  selectedTask: Task;
  hasTeamGoal?: boolean;
  busy: boolean;
  mergePhase?: MergeProgressPhase;
  isZh: boolean;
  openTaskModelDialog: (task: Task) => void;
  handleAcceptTask: (task: Task, revision?: string, force?: boolean) => Promise<unknown>;
  onApplyChanges: (task: Task) => Promise<void>;
  handleRunTask: (task: Task) => Promise<void>;
  handleDeleteTask: (task: Task) => Promise<void>;
};

export function TaskThreadHeader({
  selectedTask, hasTeamGoal, busy, mergePhase, isZh, openTaskModelDialog, handleAcceptTask, onApplyChanges, handleRunTask, handleDeleteTask
}: TaskThreadHeaderProps) {
  const { taskHints, taskStatus, taskViews } = getMessages(isZh ? "zh" : "en");
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const workspace = selectedTask.execution?.workspace;
  const canComplete = selectedTask.status === "pending_acceptance" && !selectedTask.execution?.pending.length;
  const unapplied = workspace && !workspace.applied && !selectedTask.execution?.pending.length &&
    (canComplete || selectedTask.status === "completed");

  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);

  useEffect(() => {
    if (!isMoreMenuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(event.target as Node)
      ) {
        setIsMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMoreMenuOpen]);

  function getCollaborationBadge(task: Task): string {
    const count = task.collaborators?.length ?? 1;
    if (task.collaborationMode === "smart") return isZh ? "智能分配" : "Smart";
    if (task.collaborationMode === "development") return isZh ? "并行开发" : "Parallel development";
    if (count <= 1 || task.collaborationMode === "single") {
      return isZh ? "单模型" : "Single";
    }
    if (task.execution?.strategy === "pair") return isZh ? "双模型执行与评审" : "Paired review";
    if (task.collaborationMode === "parallel") {
      return isZh ? `并行对比 · ${count} 模型` : `Parallel · ${count}`;
    }
    return isZh ? `接力协作 · ${count} 模型` : `Handoff · ${count}`;
  }

  return (
    <header className={unapplied ? "codex-thread-header has-isolated-changes" : "codex-thread-header"}>
      <div className="codex-thread-header-left">
        {hasTeamGoal && selectedTask.taskNumber && selectedTask.title === selectedTask.body
          ? <h3 data-forge-hint={selectedTask.title}>{isZh ? "任务" : "Task"} #{selectedTask.taskNumber}</h3>
          : <h3>{selectedTask.title}</h3>}
        <div className="codex-thread-header-pills">
          <StatusBadge tone={getStatusTone(selectedTask.status)}>
            {selectedTask.status === "init" ? taskViews.summary.init : taskStatus[selectedTask.status]}
          </StatusBadge>
          {workspace && !workspace.applied ? (
            <StatusBadge
              showBeacon={false}
              tone="warning"
              data-forge-hint={isZh ? `独立工作树（尚未合入主目录）：${workspace.path}` : `Isolated worktree (not yet applied): ${workspace.path}`}
            >
              {isZh ? "独立目录 · 待合入" : "Worktree · Unapplied"}
            </StatusBadge>
          ) : workspace?.applied ? (
            <StatusBadge
              showBeacon={false}
              tone="success"
              data-forge-hint={
                isZh
                  ? `独立工作树改动已合入主目录：${workspace.root}`
                  : `Worktree changes merged into main directory: ${workspace.root}`
              }
            >
              {isZh ? "已合入主目录" : "Merged to main"}
            </StatusBadge>
          ) : selectedTask.execution?.directory ? (
            <StatusBadge
              showBeacon={false}
              tone="neutral"
              data-forge-hint={
                isZh
                  ? `直接在项目主目录执行：${selectedTask.execution.directory}`
                  : `Executed directly in main project directory: ${selectedTask.execution.directory}`
              }
            >
              {isZh ? "主目录" : "Main dir"}
            </StatusBadge>
          ) : null}
          <ExecutorBadge
            appearance="chip"
            disabled={
              selectedTask.status === "running" ||
              busy
            }
            kind={getTaskProtocolKind(selectedTask)}
            label={
              (selectedTask.collaborators?.length ?? 1) > 1
                ? getCollaborationBadge(selectedTask)
                : renderTaskModelSummary(selectedTask)
            }
            onClick={() => openTaskModelDialog(selectedTask)}
            running={selectedTask.status === "running"}
            showChevron
            size="sm"
            data-forge-hint={isZh ? "切换执行模型" : "Switch task models"}
          />
        </div>
      </div>

      <div className="codex-thread-controls">
        {(unapplied || Boolean(mergePhase)) && (
          <ForgeButton
            className={`codex-header-primary-btn forge-merge-btn${mergePhase ? " is-merging" : ""}`}
            disabled={busy}
            aria-busy={Boolean(mergePhase) || undefined}
            leadingIcon={mergePhase ? <span className="forge-merge-btn-spinner" aria-hidden="true" /> : undefined}
            data-forge-hint={canComplete ? taskHints.applyAndComplete : taskHints.apply}
            onClick={() => void onApplyChanges(selectedTask)}
            size="sm"
            variant="ember"
          >
            {mergePhase
              ? getMergeButtonLabel(mergePhase, isZh)
              : canComplete
                ? taskViews.applyAndComplete
                : taskViews.applyToProject}
          </ForgeButton>
        )}
        {canComplete && !unapplied && !mergePhase ? (
          <ForgeButton
            className="codex-header-primary-btn"
            disabled={busy}
            data-forge-hint={taskHints.accept}
            onClick={() => void handleAcceptTask(selectedTask)}
            size="sm"
            variant="ember"
          >
            {taskViews.complete}
          </ForgeButton>
        ) : selectedTask.status === "init" ? (
          <ForgeButton
            className="codex-header-primary-btn"
            disabled={busy}
            onClick={() => void handleRunTask(selectedTask)}
            size="sm"
            variant="ember"
          >
            {isZh ? "开始执行" : "Run"}
          </ForgeButton>
        ) : null}

        <div className="codex-more-menu-wrap" ref={moreMenuRef}>
          <IconButton
            active={isMoreMenuOpen}
            aria-expanded={isMoreMenuOpen}
            aria-haspopup="menu"
            aria-label={isZh ? "更多操作" : "More actions"}
            className={`codex-more-btn${
              isMoreMenuOpen ? " is-open" : ""
            }`}
            data-testid="task-more-actions"
            onClick={() => setIsMoreMenuOpen((prev) => !prev)}
            size="sm"
          >
            <MoreHorizontalIcon />
          </IconButton>
          {isMoreMenuOpen ? (
            <div className="codex-more-popover" role="menu">
              {unapplied && canComplete ? (
                <ForgeButton variant="custom"
                  data-forge-hint={taskHints.completeOnly}
                  disabled={busy}
                  onClick={() => {
                    setIsMoreMenuOpen(false);
                    void handleAcceptTask(selectedTask, undefined, true);
                  }}
                  role="menuitem"
                  type="button"
                >
                  {taskViews.completeOnly}
                </ForgeButton>
              ) : null}
              <ForgeButton variant="custom"
                disabled={
                  selectedTask.status === "running" ||
                  busy
                }
                onClick={() => {
                  setIsMoreMenuOpen(false);
                  openTaskModelDialog(selectedTask);
                }}
                role="menuitem"
                type="button"
              >
                {isZh ? "切换模型…" : "Switch models…"}
              </ForgeButton>
              {selectedTask.status !== "running" ? (
                <ForgeButton variant="custom"
                  data-forge-hint={taskHints.rerun}
                  disabled={busy}
                  onClick={() => {
                    setIsMoreMenuOpen(false);
                    void handleRunTask(selectedTask);
                  }}
                  role="menuitem"
                  type="button"
                >
                  {isZh ? "重新运行" : "Re-run"}
                </ForgeButton>
              ) : null}
              {selectedTask.mode === "direct" ? (
                <ForgeButton variant="custom"
                  className="is-danger"
                  disabled={busy || selectedTask.status === "running"}
                  onClick={() => {
                    setIsMoreMenuOpen(false);
                    void handleDeleteTask(selectedTask);
                  }}
                  role="menuitem"
                  type="button"
                >
                  {isZh ? "删除对话" : "Delete"}
                </ForgeButton>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
