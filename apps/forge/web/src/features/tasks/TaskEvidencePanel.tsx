import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { ForgeButton, ForgeDetails, ForgeSummary } from "@forge/ui";
import { getMessages } from "../../i18n";
import { MarkdownMessage } from "../../shared/components/MarkdownMessage";
import { userError } from "../../shared/user-error";
import { nodeRole, readNodeExecutorLabel, VerificationOutputSection } from "./TaskExecutionTrace";
import { getStatusText } from "./task-presentation";

export function TaskEvidencePanel({ task, run, latest, locale, onClose }: {
  task: Task;
  run: WorkflowRunWithNodes;
  latest: boolean;
  locale: "zh" | "en";
  onClose: () => void;
}) {
  const zh = locale === "zh";
  const views = getMessages(locale).taskViews;
  const nodes = [...run.nodeRuns].sort((a, b) => a.sortOrder - b.sortOrder);
  const findings = latest ? task.execution?.findings?.filter(item => item.status === "open") : undefined;
  const checks = latest ? task.execution?.checks : undefined;
  return (
    <aside className="git-changes-panel" aria-label={views.evidence}
      onKeyDown={event => { if (event.key === "Escape") onClose(); }}>
      <header className="git-changes-header">
        <strong>{views.evidence}</strong>
        <ForgeButton autoFocus variant="secondary" size="xs" onClick={onClose} type="button">
          {zh ? "收起" : "Close"}
        </ForgeButton>
      </header>
      <div className="team-evidence">
        {findings?.length ? (
          <section>
            <strong>{zh ? "待解决" : "Open findings"} · {findings.length}</strong>
            {findings.map(item => <span key={item.id}>{item.priority} · {item.title}</span>)}
          </section>
        ) : null}
        {checks?.length ? (
          <section>
            <strong>{zh ? "工作区验证" : "Workspace checks"}</strong>
            {checks.map((check, index) => (
              <ForgeDetails key={index}>
                <ForgeSummary>{check.passed ? (zh ? "通过" : "Passed") : (zh ? "未通过" : "Failed")} · {check.command}</ForgeSummary>
                <pre>{[check.stdout, check.stderr].filter(Boolean).join("\n")}</pre>
              </ForgeDetails>
            ))}
          </section>
        ) : null}
        {!nodes.some(node => node.verificationOutput?.trim()) && !checks?.length && (
          <span>{zh ? "本轮暂无自动验证记录" : "No automated checks recorded for this run"}</span>
        )}
        {nodes.map((node, index) => (
          <section key={node.id}>
            <strong>{nodeRole(run.workflowRun, node, task, index, nodes.length, zh)}</strong>
            <span>{readNodeExecutorLabel(run.workflowRun, node)} · {
              node.status === "queued" && run.workflowRun.status !== "running" ? views.notRun : getStatusText(node.status, zh)
            }</span>
            {node.errorMessage && <span>{userError(node.errorMessage, locale)}</span>}
            <VerificationOutputSection verificationOutput={node.verificationOutput} isZh={zh} />
            {node.output && (
              <ForgeDetails>
                <ForgeSummary>{zh ? "查看输出" : "View output"}</ForgeSummary>
                <MarkdownMessage content={node.output} locale={locale} />
              </ForgeDetails>
            )}
          </section>
        ))}
      </div>
    </aside>
  );
}
