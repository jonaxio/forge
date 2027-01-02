import type { TaskWorkflowRunnerEvent } from "./task-workflow-runner.js";
import type { Services } from "../server/services.js";
import type { RequirementLoop } from "./requirements.js";
import { checkpoint, mergeChildWorkspace, removeWorkspace, workspaceTree } from "../workspace/task-workspace.js";
import { unlinkCollabDir } from "../workspace/collab-dir.js";

export function createWorkflowEvents({
    requirements,
    realtimeEvents,
    tasks,
    workflowRuns,
    dispatchProjectPublishers,
    driveRequirementAutoLoop
  }: Services & RequirementLoop,
  consumePending: (taskId: string) => Promise<Response>,
  autoApplyTask?: (taskId: string, complete: boolean) => Promise<Response>) {
  const requirementMergeLocks = new Map<string, Promise<unknown>>();

  async function withRequirementMergeLock<T>(requirementId: string, fn: () => Promise<T>): Promise<T> {
    const previous = requirementMergeLocks.get(requirementId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.catch(() => undefined).then(() => next);
    requirementMergeLocks.set(requirementId, chained);

    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (requirementMergeLocks.get(requirementId) === chained) {
        requirementMergeLocks.delete(requirementId);
      }
    }
  }

  async function cleanupFailedChildWorktree(taskId: string, requirementWorkspacePath?: string | null) {
    if (!requirementWorkspacePath) return;
    const latest = await tasks.getTask(taskId);
    const childWs = latest?.execution?.workspace;
    if (!latest?.execution || !childWs || childWs.applied || childWs.root !== requirementWorkspacePath) return;
    await unlinkCollabDir(childWs.path).catch(() => undefined);
    await removeWorkspace(childWs).catch(() => undefined);
    await tasks.updateTask({
      id: latest.id,
      execution: { ...latest.execution, workspace: undefined }
    });
  }

  async function hasOtherRunningRequirementTasks(requirementId: string, excludeTaskId: string) {
    const siblings = await tasks.listTasksForRequirement(requirementId);
    return siblings.some(sibling => sibling.id !== excludeTaskId && sibling.status === "running");
  }

  async function handleWorkflowRunnerEvent(event: TaskWorkflowRunnerEvent) {
    const requirement = await requirements.getRequirement(event.task.requirementId);

    if (event.type === "node.reviewing") {
      if ((requirement?.autoLoop || (requirement?.workflowMode && ["running", "waiting_human"].includes(requirement.loopStatus)))) {
        const updated = await requirements.updateRequirementLoop({
          id: requirement.id,
          loopStatus: "waiting_human"
        });
        realtimeEvents.publish({
          requirement: updated,
          type: "requirement.updated"
        });
      }
      await dispatchProjectPublishers({
        details: event.nodeRun.output ?? "",
        event: "node.reviewing",
        projectId: event.task.projectId,
        summary: `Task "${event.task.title}" node "${event.node.id}" is waiting for human review.`,
        title: event.task.title
      });
      return;
    }

    if (event.type === "node.blocked") {
      await cleanupFailedChildWorktree(event.task.id, requirement?.workspace?.path);
      if ((requirement?.autoLoop || (requirement?.workflowMode && ["running", "waiting_human"].includes(requirement.loopStatus)))) {
        const updated = await requirements.updateRequirementLoop({
          id: requirement.id,
          loopStatus: "waiting_human"
        });
        realtimeEvents.publish({
          requirement: updated,
          type: "requirement.updated"
        });
      }
      await dispatchProjectPublishers({
        details: event.reason,
        event: "node.blocked",
        projectId: event.task.projectId,
        summary: `Task "${event.task.title}" node "${event.node.id}" is blocked: ${event.reason}`,
        title: event.task.title
      });
      return;
    }

    if (event.type === "run.failed") {
      if (event.task.mode === "direct" && event.task.execution?.autoApplyAfterRun) {
        const latest = await tasks.getTask(event.task.id);
        if (latest?.execution?.autoApplyAfterRun) {
          await tasks.updateTask({
            id: latest.id,
            execution: { ...latest.execution, autoApplyAfterRun: undefined }
          });
        }
      }
      await cleanupFailedChildWorktree(event.task.id, requirement?.workspace?.path);
      if ((requirement?.autoLoop || (requirement?.workflowMode && ["running", "waiting_human"].includes(requirement.loopStatus)))) {
        const otherRunning = await hasOtherRunningRequirementTasks(requirement.id, event.task.id);
        if (!otherRunning) {
          const updated = await requirements.updateRequirementLoop({
            id: requirement.id,
            loopStatus: "failed"
          });
          realtimeEvents.publish({
            requirement: updated,
            type: "requirement.updated"
          });
        }
      }
      await dispatchProjectPublishers({
        details: event.reason,
        event: "run.failed",
        projectId: event.task.projectId,
        summary: `Task "${event.task.title}" failed: ${event.reason}`,
        title: event.task.title
      });
      return;
    }

    if (event.type === "workflowRun.succeeded") {
      if (event.task.mode === "direct" && event.task.execution?.pending.length) {
        await consumePending(event.task.id);
      } else if (event.task.mode === "direct" && event.task.execution?.autoApplyAfterRun && autoApplyTask) {
        const latest = await tasks.getTask(event.task.id);
        const pendingAutoApply = latest?.execution?.autoApplyAfterRun;
        if (latest?.execution && pendingAutoApply) {
          await tasks.updateTask({
            id: latest.id,
            execution: { ...latest.execution, autoApplyAfterRun: undefined }
          });
          if (latest.execution.workspace && !latest.execution.workspace.applied && latest.execution.verifiedTree) {
            await autoApplyTask(latest.id, pendingAutoApply.complete).catch(() => undefined);
          }
        }
      }
      let mergeConflictReason: string | null = null;
      if (requirement?.workspace?.path) {
        await withRequirementMergeLock(requirement.id, async () => {
          const latestReq = await requirements.getRequirement(requirement.id);
          const reqWorkspace = latestReq?.workspace;
          if (!latestReq || !reqWorkspace?.path) return;
          const latestTask = (await tasks.getTask(event.task.id)) ?? event.task;
          const childWs = latestTask.execution?.workspace;
          const isChildWorktree = Boolean(
            childWs && !childWs.applied && childWs.root === reqWorkspace.path
          );
          if (isChildWorktree && childWs && latestTask.execution) {
            const merged = await mergeChildWorkspace(childWs, reqWorkspace.path);
            if (merged.conflicts.length > 0) {
              const conflictList = merged.conflicts.slice(0, 5).map(name => JSON.stringify(name)).join(", ");
              mergeConflictReason = `Parallel task merge conflict in ${conflictList}${merged.conflicts.length > 5 ? " ..." : ""}`;
              await tasks.updateTaskStatus({ id: latestTask.id, status: "failed" });
              const runNodes = await workflowRuns.listNodeRuns(event.workflowRun.id);
              const lastNode = runNodes.at(-1);
              if (lastNode) {
                await workflowRuns.updateNodeRunStatus({
                  id: lastNode.id,
                  status: "blocked",
                  errorMessage: mergeConflictReason
                });
              }
              await cleanupFailedChildWorktree(latestTask.id, reqWorkspace.path);
              if (latestReq.autoLoop || (latestReq.workflowMode && ["running", "waiting_human"].includes(latestReq.loopStatus))) {
                const waiting = await requirements.updateRequirementLoop({
                  id: latestReq.id,
                  loopStatus: "waiting_human"
                });
                realtimeEvents.publish({ type: "requirement.updated", requirement: waiting });
              }
              return;
            }
            await unlinkCollabDir(childWs.path).catch(() => undefined);
            await removeWorkspace(childWs).catch(() => undefined);
            await tasks.updateTask({
              id: latestTask.id,
              execution: {
                ...latestTask.execution,
                workspace: { ...childWs, applied: true }
              }
            });
          }
          const tree = await workspaceTree(reqWorkspace.path).catch(() => undefined);
          if (tree) {
            const point = await checkpoint(reqWorkspace, event.task.title, tree).catch(() => undefined);
            const updatedRequirement = await requirements.updateRequirementWorkspace({
              id: latestReq.id,
              isolated: true,
              workspace: {
                ...reqWorkspace,
                verifiedTree: tree,
                checkpoints: point ? [...(reqWorkspace.checkpoints ?? []), point] : reqWorkspace.checkpoints
              }
            });
            realtimeEvents.publish({ type: "requirement.updated", requirement: updatedRequirement });
          }
        });
      }
      if (mergeConflictReason) {
        await dispatchProjectPublishers({
          details: mergeConflictReason,
          event: "node.blocked",
          projectId: event.task.projectId,
          summary: `Task "${event.task.title}" could not merge into requirement workspace: ${mergeConflictReason}`,
          title: event.task.title
        });
        return;
      }
      const nodeRuns = await workflowRuns.listNodeRuns(event.workflowRun.id);
      const finalOutput = [...nodeRuns]
        .reverse()
        .find((nodeRun) => nodeRun.output?.trim())?.output ?? "";

      await dispatchProjectPublishers({
        branchSlug: event.task.title,
        details: finalOutput.slice(0, 2000),
        event: "task.completed",
        projectId: event.task.projectId,
        summary: `Task "${event.task.title}" workflow succeeded.`,
        title: event.task.title
      });

      if ((requirement?.autoLoop || (requirement?.workflowMode && ["running", "waiting_human"].includes(requirement.loopStatus))) &&
          (requirement.loopStatus === "running" || requirement.loopStatus === "waiting_human")) {
        await driveRequirementAutoLoop(requirement.id);
      }
    }
  }

  return { handleWorkflowRunnerEvent };
}
