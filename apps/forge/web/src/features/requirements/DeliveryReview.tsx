import { useState } from "react";
import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { ForgeButton, ForgeDetails, ForgeSummary } from "@forge/ui";
import type { Messages } from "../../i18n/messages";
import { nodeEvidence } from "../../shared/delivery";
import { getOrderedWorkflowRuns } from "../workflows";

export function DeliveryReview({ t, tasks, runs, open }: {
  t: Messages;
  tasks: Task[];
  runs: Record<string, WorkflowRunWithNodes[]>;
  open: (selection: { taskId: string; workflowRunId: string }) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!tasks.length) return null;
  const copy = t.delivery;
  const latest = new Map(tasks.map(task => [task.id, getOrderedWorkflowRuns(runs[task.id] ?? [])[0]]));
  const rows = tasks.flatMap(task => {
    const run = latest.get(task.id);
    const stale = task.dependsOn.some(id => {
      const upstream = latest.get(id)?.workflowRun;
      return !upstream || upstream.status !== "succeeded" || upstream.updatedAt > (run?.workflowRun.createdAt ?? "");
    });
    const ready = !stale && run?.workflowRun.status === "succeeded" &&
      (task.status === "completed" || task.status === "pending_acceptance");
    const nodes = run?.nodeRuns.length ? run.nodeRuns : [undefined];
    return nodes.map(node => {
      const proof = node && nodeEvidence(node);
      const checks: { name: string; passed?: boolean }[] = proof?.verifyCommands.map(check => ({
        name: check.command, passed: check.passed && check.exitCode === 0
      })) ?? [];
      if (proof?.browser !== undefined) checks.push({ name: t.locale === "zh" ? "浏览器" : "Browser", passed: proof.browser });
      const reviewed = proof?.requiresHumanReview && node?.status === "succeeded" && !!node.output;
      if (proof?.requiresHumanReview) {
        checks.push({ name: t.locale === "zh" ? "人工审核" : "Human review", passed: reviewed || undefined });
      }
      const evaluation = proof?.evaluation;
      for (const name of proof?.criteria ?? []) {
        const passed = evaluation?.passed || reviewed ? true : evaluation?.failedCriteria.includes(name) ? false : undefined;
        checks.push({ name, passed });
      }
      if (evaluation && (!proof?.criteria.length || !evaluation.passed)) {
        checks.push({ name: evaluation.summary, passed: evaluation.passed });
      }
      const failed = (!node && task.status === "failed") || node?.status === "failed" || node?.status === "blocked" ||
        checks.some(check => check.passed === false);
      const verified = ready && node?.status === "succeeded" && checks.length > 0 &&
        checks.every(check => check.passed) && (!proof?.outputs.length || !!node.output);
      return { task, run, node, stale, proof, checks, verified, failed };
    });
  });
  return <ForgeDetails className="delivery-review" onToggle={event => setExpanded(event.currentTarget.open)}>
    <ForgeSummary>{copy.title} · {copy.verified} {rows.filter(row => row.verified).length}/{rows.length}</ForgeSummary>
    <p className="form-helper">{copy.hint}</p>
    {expanded && rows.map(({ task, run, node, stale, proof, checks, verified, failed }) =>
      <section key={node?.id ?? task.id}>
        <strong>{[task.title, node?.nodeId, verified ? copy.verified : failed ? copy.failed : copy.gap].filter(Boolean).join(" · ")}</strong>
        {stale && <p>{copy.stale}</p>}
        {checks.map((check, index) => <div key={index}>
          {check.passed === undefined ? "?" : check.passed ? "✓" : "✕"} {check.name}
        </div>)}
        {proof?.evaluation?.failedCriteria.map((criterion, i) => <p key={i}>{criterion}</p>)}
        {node?.output && proof?.outputs.map((output, i) => <div key={i}>
          {"artifact" in output ? output.artifact : output.ref} · {proof.outputVersion?.slice(0, 12)} · {node.id.slice(-8)} / {proof.attempt}
        </div>)}
        {run && <ForgeButton type="button" size="xs" onClick={() => open({
          taskId: task.id, workflowRunId: run.workflowRun.id
        })}>{copy.evidence}</ForgeButton>}
      </section>)}
  </ForgeDetails>;
}
