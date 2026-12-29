import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Task, WorkflowRunWithNodes } from "@forge/sdk";
import { getMessages } from "../../i18n";
import { DeliveryReview } from "./DeliveryReview";

it("ties verification to the current attempt and keeps stale or missing evidence open", () => {
  const task = { id: "task", status: "completed", title: "Build", dependsOn: [] } as unknown as Task;
  function render(attempt: number, dependsOn: string[] = []) {
    const run = { workflowRun: { id: "run", status: "succeeded" }, nodeRuns: [{
      id: "node", status: "succeeded", attemptCount: 2, verificationOutput: JSON.stringify({
        attempt, checkedAt: "today", criteria: ["Accessible"], evaluation: { passed: true, summary: "ok" }, verifyCommands: []
      })
    }] } as unknown as WorkflowRunWithNodes;
    return renderToStaticMarkup(<DeliveryReview tasks={[{ ...task, dependsOn }]} runs={{ task: [run] }}
      t={getMessages("en")} open={() => {}} />);
  }
  expect(render(2)).toContain("Verified 1/1");
  expect(render(1)).toContain("Verified 0/1");
  expect(render(2, ["missing"])).toContain("Verified 0/1");
});
