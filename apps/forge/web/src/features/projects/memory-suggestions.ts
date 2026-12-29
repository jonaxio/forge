import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { nodeEvidence } from "../../shared/delivery";
import { getOrderedWorkflowRuns } from "../workflows";

export function suggestNotes(projectId: string, tasks: Task[], runs: Record<string, WorkflowRunWithNodes[]>,
  existing: string[], check: string) {
  const seen = new Set(existing);
  const result: { taskId: string; text: string; title: string }[] = [];
  for (const task of [...tasks].reverse()) {
    if (task.projectId !== projectId || task.status !== "completed" || task.deletedAt) continue;
    const latest = getOrderedWorkflowRuns(runs[task.id] ?? [])[0];
    if (latest && latest.workflowRun.status !== "succeeded") continue;
    const drafts = [...(task.execution?.decisions ?? [])];
    for (const node of latest?.nodeRuns ?? []) {
      if (node.status !== "succeeded") continue;
      for (const line of node.output?.split("\n") ?? []) {
        const lesson = /^(?:Lesson learned|Project convention|项目约定|经验教训)[：:]\s*(.+)$/i.exec(line.trim());
        if (lesson) drafts.push(lesson[1]);
      }
      if ((node.attemptCount ?? 0) < 2) continue;
      for (const item of nodeEvidence(node)?.verifyCommands ?? []) {
        if (item.passed && item.exitCode === 0 &&
            /^(pnpm|npm|yarn|bun|cargo|go) (run )?(test|lint|build|typecheck)(:[\w-]+)?$/.test(item.command)) {
          drafts.push(check + " · " + item.command);
        }
      }
    }
    for (const text of drafts.map(value => value.trim())) {
      if (!text || text.length > 1000 || seen.has(text) ||
          /secret|token|password|passwd|credential|bearer|api.?key|private.key|密钥|口令|密码|[\w+/=-]{28,}|https?:\/\//i.test(text)) continue;
      result.push({ taskId: task.id, text, title: task.title });
      seen.add(text);
      if (result.length === 5) return result;
    }
  }
  return result;
}
