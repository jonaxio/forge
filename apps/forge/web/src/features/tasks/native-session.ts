import type { NodeRun, Task, WorkflowRun } from "@forge/sdk";

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function nativeResumeCommand(task: Task, run: WorkflowRun, node: NodeRun): string | null {
  const execution = task.execution;
  const workspace = execution?.workspace;
  const directory = workspace?.path ?? execution?.directory;
  const session = node.sessionId;
  const executor = run.executorAssignments[node.nodeId] as {
    executorType?: unknown; localCliPreset?: unknown; access?: unknown;
  } | undefined;
  // Imported automation executions predate the task's Workflow Run.
  if (task.mode !== "direct" || task.status === "init" || task.status === "running" ||
      run.status === "running" || run.workflowFileId !== "direct-task" || run.taskId !== task.id ||
      node.nodeId !== "execute" || node.workflowRunId !== run.id ||
      !node.startedAt || node.startedAt < run.createdAt || !["succeeded", "failed"].includes(node.status) ||
      !directory?.startsWith("/") || [...directory].some(char => char < " " || char === "\x7f") || workspace?.applied ||
      (execution?.isolated && !workspace) || executor?.executorType !== "local-cli" ||
      !session || !/^[a-z\d][a-z\d._:-]*$/i.test(session)) return null;

  const readOnly = executor.access === "read" || execution?.strategy === "analysis" || execution?.strategy === "plan";
  const enter = `cd ${quote(directory)} && `;
  switch (executor.localCliPreset) {
    case "codex":
      return `${enter}codex resume --sandbox ${readOnly ? "read-only" : "workspace-write"} --ask-for-approval on-request -- ${quote(session)}`;
    case "claude":
      return `${enter}claude --permission-mode default${readOnly ? " --tools 'Read,Grep,Glob'" : ""} --resume ${quote(session)}`;
    case "agy":
      return readOnly ? null : `${enter}agy --conversation ${quote(session)}`;
    default:
      return null;
  }
}
