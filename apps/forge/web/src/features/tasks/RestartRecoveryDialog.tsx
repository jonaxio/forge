import { useEffect, useMemo, useState } from "react";
import type { AutomationEntry, AutomationRun, Task, WorkflowRunWithNodes } from "@forge/sdk";
import { ForgeAlert, ForgeButton, ForgeDialog, StatusBadge } from "@forge/ui";
import type { Locale } from "../../i18n";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";
import {
  isRestartInterruptedAutomationRun,
  isRestartInterruptedError,
  userError
} from "../../shared/user-error";
import { readLocal, saveLocal } from "./task-drafts";

export type InterruptedWorkItem =
  | {
      key: string;
      kind: "automation";
      title: string;
      finishedAt: string | null;
      hasSession: boolean;
      automation: AutomationEntry;
      run: AutomationRun;
    }
  | {
      key: string;
      kind: "task";
      title: string;
      finishedAt: string | null;
      hasSession: boolean;
      task: Task;
      workflowRunId: string;
      failedNodeId: string | null;
    };

const MAX_DISMISSED_KEYS = 100;

export function restartDismissedStorageKey(projectId: string) {
  return `forge:restart-recovery-dismissed:${projectId}`;
}

export function collectRestartInterruptedItems({
  projectId,
  tasks,
  workflowRunsByTaskId,
  automations
}: {
  projectId: string;
  tasks: Task[];
  workflowRunsByTaskId: Record<string, WorkflowRunWithNodes[]>;
  automations: AutomationEntry[];
}): InterruptedWorkItem[] {
  const items: InterruptedWorkItem[] = [];

  for (const automation of automations) {
    if (automation.projectId !== projectId) continue;
    if (automation.running || automation.runs.some((run) => run.status === "running")) continue;
    const latestRun = automation.runs[0];
    if (!latestRun) continue;
    if (latestRun.result.taskId) continue;
    if (!isRestartInterruptedAutomationRun(latestRun)) continue;
    items.push({
      key: `automation:${automation.id}:${latestRun.id}`,
      kind: "automation",
      title: automation.config.name,
      finishedAt: latestRun.finishedAt ?? latestRun.startedAt,
      hasSession: Boolean(latestRun.result.sessionId),
      automation,
      run: latestRun
    });
  }

  for (const task of tasks) {
    if (task.projectId !== projectId || task.mode !== "direct" || task.status !== "failed") {
      continue;
    }
    const latestRun = workflowRunsByTaskId[task.id]?.[0];
    if (!latestRun) continue;
    const failedNode = latestRun.nodeRuns.find(
      (node) => node.status === "failed" && isRestartInterruptedError(node.errorMessage)
    );
    if (!failedNode) continue;
    items.push({
      key: `task:${task.id}:${latestRun.workflowRun.id}`,
      kind: "task",
      title: task.title,
      finishedAt: failedNode.finishedAt ?? latestRun.workflowRun.updatedAt ?? task.updatedAt,
      hasSession: Boolean(failedNode.sessionId),
      task,
      workflowRunId: latestRun.workflowRun.id,
      failedNodeId: failedNode.nodeId
    });
  }

  return items.sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
}

function formatInterruptedTime(iso: string | null, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
}

function itemActionLabel(item: InterruptedWorkItem, zh: boolean): string {
  if (item.kind === "automation" && !item.hasSession) {
    return zh ? "重新运行" : "Run again";
  }
  return zh ? "继续执行" : "Resume";
}

type RestartRecoveryDialogProps = {
  projectId: string;
  locale: Locale;
  items: InterruptedWorkItem[];
  onInspect: (item: InterruptedWorkItem) => void;
  onResume: (item: InterruptedWorkItem) => Promise<void>;
};

export function RestartRecoveryDialog({
  projectId,
  locale,
  items,
  onInspect,
  onResume
}: RestartRecoveryDialogProps) {
  const zh = locale === "zh";
  const storageKey = restartDismissedStorageKey(projectId);
  const [dismissedKeys, setDismissedKeys] = useState<string[]>(() =>
    readLocal<string[]>(storageKey, [])
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setDismissedKeys(readLocal<string[]>(storageKey, []));
    setBusyKey(null);
    setError("");
  }, [storageKey]);

  const dismissedSet = useMemo(() => new Set(dismissedKeys), [dismissedKeys]);
  const visibleItems = useMemo(
    () => items.filter((item) => !dismissedSet.has(item.key)),
    [items, dismissedSet]
  );

  function rememberDismissed(keys: string[]) {
    if (keys.length === 0) return;
    setDismissedKeys((current) => {
      const merged = [...new Set([...current, ...keys])].slice(-MAX_DISMISSED_KEYS);
      saveLocal(storageKey, merged);
      return merged;
    });
  }

  function handleDismissAll() {
    if (busyKey) return;
    rememberDismissed(visibleItems.map((item) => item.key));
    setError("");
  }

  function handleInspectItem(item: InterruptedWorkItem) {
    if (busyKey) return;
    rememberDismissed([item.key]);
    setError("");
    onInspect(item);
  }

  async function handleResumeSingle(item: InterruptedWorkItem) {
    if (busyKey) return;
    setBusyKey(item.key);
    setError("");
    try {
      await onResume(item);
      rememberDismissed([item.key]);
    } catch (cause) {
      setError(userError(cause, locale, zh ? "继续任务失败，请重试。" : "Failed to resume task."));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleResumeAll() {
    if (busyKey || visibleItems.length === 0) return;
    setBusyKey("all");
    setError("");
    const succeeded: string[] = [];
    let firstError: unknown = null;
    try {
      for (const item of visibleItems) {
        try {
          await onResume(item);
          succeeded.push(item.key);
        } catch (cause) {
          if (!firstError) firstError = cause;
        }
      }
      if (succeeded.length > 0) {
        rememberDismissed(succeeded);
      }
      if (firstError) {
        setError(
          userError(
            firstError,
            locale,
            zh ? "部分任务继续失败，请稍后重试。" : "Some tasks failed to resume."
          )
        );
      }
    } finally {
      setBusyKey(null);
    }
  }

  if (visibleItems.length === 0) return null;

  const singleItem = visibleItems.length === 1 ? visibleItems[0]! : null;
  const title = singleItem
    ? zh
      ? "服务重启中断了 1 个任务，是否继续？"
      : "1 task was interrupted by a restart. Resume?"
    : zh
      ? `服务重启中断了 ${visibleItems.length} 个任务，是否继续？`
      : `${visibleItems.length} tasks were interrupted by a restart. Resume?`;

  const description = zh
    ? "Forge 服务重启前以下任务仍在执行，重启前的会话与进度已保留。你可以立即继续未完成的工作，或暂不处理。"
    : "These tasks were running when Forge restarted. Their prior sessions and progress were preserved. Choose whether to resume them now or dismiss.";

  return (
    <ForgeDialog
      closeLabel={zh ? "暂不继续" : "Not now"}
      data-testid="restart-recovery-dialog"
      description={description}
      eyebrow={zh ? "Forge 服务已重启" : "Forge restarted"}
      footer={
        singleItem ? (
          <div className="forge-dialog__footer-split">
            <ForgeButton
              disabled={Boolean(busyKey)}
              onClick={() => handleInspectItem(singleItem)}
              size="md"
              variant="ghost"
            >
              {zh ? "查看详情" : "View details"}
            </ForgeButton>
            <div className="restart-recovery-footer-actions">
              <ForgeButton
                disabled={Boolean(busyKey)}
                onClick={handleDismissAll}
                size="md"
                variant="secondary"
              >
                {zh ? "暂不继续" : "Not now"}
              </ForgeButton>
              <ForgeButton
                disabled={Boolean(busyKey)}
                onClick={() => void handleResumeSingle(singleItem)}
                size="md"
                trailingIcon={<WorkspaceIcon name="arrow" />}
                variant="ember"
              >
                {busyKey === singleItem.key
                  ? zh
                    ? "正在继续…"
                    : "Resuming…"
                  : itemActionLabel(singleItem, zh)}
              </ForgeButton>
            </div>
          </div>
        ) : (
          <>
            <ForgeButton
              disabled={Boolean(busyKey)}
              onClick={handleDismissAll}
              size="md"
              variant="secondary"
            >
              {zh ? "暂不继续" : "Not now"}
            </ForgeButton>
            <ForgeButton
              disabled={Boolean(busyKey)}
              onClick={() => void handleResumeAll()}
              size="md"
              trailingIcon={<WorkspaceIcon name="arrow" />}
              variant="ember"
            >
              {busyKey === "all"
                ? zh
                  ? "正在继续…"
                  : "Resuming…"
                : zh
                  ? `全部继续 (${visibleItems.length})`
                  : `Resume all (${visibleItems.length})`}
            </ForgeButton>
          </>
        )
      }
      onClose={handleDismissAll}
      open
      size="md"
      title={title}
    >
      <div className="restart-recovery-body">
        {error ? <ForgeAlert tone="danger">{error}</ForgeAlert> : null}
        <ul className="restart-recovery-list">
          {visibleItems.map((item) => {
            const timeText = formatInterruptedTime(item.finishedAt, locale);
            const isItemBusy = busyKey === item.key || busyKey === "all";
            return (
              <li className="restart-recovery-item" key={item.key}>
                <div className="restart-recovery-item-main">
                  <div className="restart-recovery-item-head">
                    <StatusBadge showBeacon={false} tone="warning">
                      {item.kind === "automation"
                        ? zh
                          ? "定时巡检"
                          : "Automation"
                        : zh
                          ? "直接任务"
                          : "Direct task"}
                    </StatusBadge>
                    <strong className="restart-recovery-item-title">{item.title}</strong>
                    {timeText ? (
                      <time className="restart-recovery-item-time" dateTime={item.finishedAt ?? undefined}>
                        {timeText}
                      </time>
                    ) : null}
                  </div>
                  <p className="restart-recovery-item-note">
                    {item.hasSession
                      ? zh
                        ? "已保留重启前的 CLI 会话与步骤记录，继续后会接着当前进度执行。"
                        : "Prior CLI session and steps were saved; resuming continues from where it stopped."
                      : zh
                        ? "未保留可续接的会话，可重新启动新一轮执行。"
                        : "No resumable CLI session was captured; you can start a fresh run."}
                  </p>
                </div>
                {!singleItem ? (
                  <div className="restart-recovery-item-actions">
                    <ForgeButton
                      disabled={Boolean(busyKey)}
                      onClick={() => handleInspectItem(item)}
                      size="xs"
                      variant="ghost"
                    >
                      {zh ? "查看" : "View"}
                    </ForgeButton>
                    <ForgeButton
                      disabled={Boolean(busyKey)}
                      onClick={() => void handleResumeSingle(item)}
                      size="xs"
                      variant="secondary"
                    >
                      {isItemBusy
                        ? zh
                          ? "处理中…"
                          : "Working…"
                        : itemActionLabel(item, zh)}
                    </ForgeButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </ForgeDialog>
  );
}
