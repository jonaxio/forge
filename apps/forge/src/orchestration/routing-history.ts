import { exitEvaluationResultSchema, verifyCommandResultSchema } from "@forge/core";
import type { NodeRun, Task, TaskRepository, WorkflowRunRepository } from "@forge/db";
import { z } from "zod";
import type { ExecutorAssignment } from "./workflow-runner-types.js";

const identity = z.object({
  executorType: z.enum(["local-cli", "model-api"]),
  localCliPreset: z.string().nullish(),
  modelConfigId: z.string().nullish(),
  model: z.string().optional(),
  effort: z.string().optional(),
  role: z.string().nullish()
});
const verification = z.object({
  verifyCommands: z.array(verifyCommandResultSchema),
  evaluation: exitEvaluationResultSchema.nullable()
});

export function modelKey(value: unknown) {
  const result = identity.safeParse(value);
  if (!result.success) return;
  const { executorType, localCliPreset, modelConfigId, model, effort, role } = result.data;
  if (!model && !modelConfigId) return;
  return JSON.stringify([executorType, localCliPreset, modelConfigId, model, effort, role?.trim() || null]);
}

type RecordSummary = { samples: number; firstPass: number; passed: number; accepted?: number;
  tokens: number | null; elapsedMs?: number | null; costUsd?: number | null };
export type RoutingHistory = Map<string, RecordSummary>;

export function reportedRunTokens(nodes: Pick<NodeRun, "attemptCount" | "trace">[]) {
  let total = 0;
  for (const node of nodes) {
    const attempts = new Set<number>();
    for (const item of node.trace ?? []) {
      const count = item.usage?.total;
      if (item.id.startsWith("review:") && !count) return null;
      if (count === undefined) continue;
      if (!Number.isSafeInteger(count) || count <= 0) return null;
      const attempt = /^attempt:(\d+):/.exec(item.id);
      if (attempt) {
        const index = Number(attempt[1]);
        if (index < 1 || index > node.attemptCount) return null;
        attempts.add(index);
      }
      total += count;
    }
    if (attempts.size !== node.attemptCount) return null;
  }
  return total > 0 && Number.isSafeInteger(total) ? total : null;
}

export async function loadRoutingHistory(
  tasks: TaskRepository, runs: WorkflowRunRepository, task: Task,
  commands: string[], similar: (body: string) => boolean
): Promise<RoutingHistory> {
  const history: RoutingHistory = new Map();
  if (!task.projectId || !commands.length) return history;
  const recent = (await tasks.listTasks(task.projectId))
    .filter(other => other.mode === "direct" && other.id !== task.id &&
      other.execution?.strategy === task.execution?.strategy && similar(other.body))
    .slice(-60);
  const ids = recent.map(other => other.id);
  const deliveries = await runs.listDeliveryMetrics(ids);
  const accepted = new Set(recent.filter(other => other.status === "completed").map(other => other.id));
  // The repository may also return an earlier successful run for a failed rerun.
  const latest = new Map((await runs.listLatestWorkflowRuns(ids)).map(run => [run.workflowRun.taskId, run]));
  for (const { workflowRun, nodeRuns } of latest.values()) {
    if (workflowRun.workflowFileId !== "direct-task" ||
        !["succeeded", "failed"].includes(workflowRun.status)) continue;
    const key = modelKey(workflowRun.executorAssignments.execute);
    const node = nodeRuns.find(n => n.nodeId === "execute");
    if (!key || !node?.verificationOutput || !["succeeded", "blocked"].includes(node.status)) continue;
    let raw: unknown;
    try { raw = JSON.parse(node.verificationOutput); } catch { continue; }
    const parsed = verification.safeParse(raw);
    if (!parsed.success) continue;
    const { verifyCommands, evaluation } = parsed.data;
    if (commands.length !== verifyCommands.length ||
        commands.some((command, i) => command !== verifyCommands[i]?.command)) continue;
    const stats: RecordSummary = history.get(key) ?? {
      samples: 0, firstPass: 0, passed: 0, tokens: 0, elapsedMs: 0, costUsd: 0
    };
    const delivery = deliveries.get(workflowRun.taskId);
    stats.costUsd = stats.costUsd != null && delivery?.costUsd != null && delivery.attempts > 0
      ? stats.costUsd + delivery.costUsd : null;
    const elapsed = Date.parse(workflowRun.updatedAt) - Date.parse(workflowRun.createdAt);
    stats.elapsedMs = stats.elapsedMs != null && elapsed > 0 && delivery?.runs === 1 ? stats.elapsedMs + elapsed : null;
    stats.samples++;
    if (node.status === "succeeded" && workflowRun.status === "succeeded" &&
        verifyCommands.every(check => check.passed) && evaluation?.passed !== false) {
      stats.passed++;
      if (accepted.has(workflowRun.taskId)) stats.accepted = (stats.accepted ?? 0) + 1;
      if (node.attemptCount === 1 && delivery?.runs === 1 && !delivery.retries) stats.firstPass++;
    }
    // Include earlier failed runs in the delivery cost.
    const tokens = evaluation && !node.trace?.some(item => item.id === "review:" + node.attemptCount)
      ? null : delivery && delivery.runs > 1 ? delivery.tokens : reportedRunTokens(nodeRuns);
    stats.tokens = stats.tokens === null || tokens === null ? null : stats.tokens + tokens;
    history.set(key, stats);
  }
  return history;
}

export function chooseFromHistory<T extends { executor: ExecutorAssignment }>(
  history: RoutingHistory, objective: "balanced" | "quality" | "cost" | "speed", baseline: T, candidates: T[]
) {
  const baseStats = history.get(modelKey(baseline.executor) ?? "");
  const byAcceptance = (baseStats?.accepted ?? 0) >= 3;
  const dollars = objective === "cost" && baseStats?.costUsd != null;
  function score(member: T) {
    const key = modelKey(member.executor);
    const stats = key && history.get(key);
    if (!stats || stats.samples < 3) return;
    const { samples, firstPass, passed, tokens } = stats;
    const speed = objective === "speed";
    const accepted = stats.accepted ?? 0;
    const denominator = byAcceptance ? accepted : passed;
    const total = speed ? stats.elapsedMs : dollars ? stats.costUsd : tokens;
    if ((speed || dollars) && (total == null || !denominator)) return;
    const cost = total != null && denominator ? total / denominator : undefined;
    const unit = speed ? "ms" : dollars ? "USD" : "tokens";
    const reason = `first pass ${firstPass}/${samples}` +
      (cost === undefined ? "" : `, ${Number(cost.toPrecision(4))} ${unit}/${byAcceptance ? "accepted" : "verified"} run`) +
      `, accepted ${accepted}/${samples}`;
    return { member, rate: firstPass / samples, success: passed / samples, cost, accepted,
      acceptance: byAcceptance ? accepted / samples : 0, reason };
  }
  const original = score(baseline);
  if (!original) return;
  const alternatives = candidates.filter(member => member !== baseline).map(score)
    .filter(next => next !== undefined)
    .filter(next => next.rate >= 0.8 && next.rate >= original.rate && next.success >= original.success)
    .filter(next => !byAcceptance || (next.accepted >= 3 && next.acceptance >= original.acceptance))
    .filter(next => next.acceptance > original.acceptance || next.rate > original.rate || next.success > original.success ||
      (next.cost !== undefined && original.cost !== undefined && next.cost <= original.cost * 0.9));
  const prioritizeCost = objective === "speed" || (objective === "cost" && original.rate >= 0.8);
  const best = alternatives.reduce((current, next) => {
    const qualityGain = next.acceptance - current.acceptance || next.rate - current.rate || next.success - current.success;
    const savings = current.cost !== undefined && next.cost !== undefined ? current.cost - next.cost : 0;
    const gain = prioritizeCost ? savings || qualityGain : qualityGain || savings;
    return gain > 0 ? next : current;
  }, original);
  return best === original ? best : {
    ...best, reason: `${best.reason} (baseline: ${original.reason})`
  };
}
