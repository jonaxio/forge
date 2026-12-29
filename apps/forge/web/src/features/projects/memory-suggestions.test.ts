import { expect, it } from "vitest";
import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { suggestNotes } from "./memory-suggestions";

it("only suggests distinct decisions from accepted tasks in this project", () => {
  const task = { id: "task", status: "completed", projectId: "a", title: "UI",
    execution: { decisions: ["Use dark mode", "Use dark mode", "token=example", "Saved"] } } as unknown as Task;
  const notes = suggestNotes("a", [task, { ...task, projectId: "b" }, { ...task, status: "failed" }],
    {}, ["Saved"], "Check");
  expect(notes).toEqual([{ taskId: "task", title: "UI", text: "Use dark mode" }]);
  const run = { workflowRun: { status: "succeeded" }, nodeRuns: [{
    status: "succeeded", attemptCount: 2, output: "Lesson learned: Use a separate port\n项目约定：密码 abc",
    verificationOutput: JSON.stringify({ attempt: 2, checkedAt: "today", evaluation: null, verifyCommands: [
      { command: "pnpm test", passed: true, durationMs: 1, exitCode: 0, stdout: "", stderr: "" }
    ] })
  }] } as unknown as WorkflowRunWithNodes;
  expect(suggestNotes("a", [task], { task: [run] }, ["Saved"], "Check").map(item => item.text))
    .toEqual(["Use dark mode", "Use a separate port", "Check · pnpm test"]);
});
