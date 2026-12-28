import type { AutomationRun } from "@forge/sdk";

const reportPattern = /^## ([^\n]+)\n\n([\s\S]+)\n\n---\n_Scheduled run at (\S+) · Goal: ([\s\S]*)_$/;
const statusPattern = /^Automation status: (partial|blocked|failed|cancelled)\n\n/;

export function readAutomationTaskReport(output: string) {
  const match = reportPattern.exec(output.trim());
  if (!match) return null;
  const [, title, body, startedAt, goal] = match;
  if (!title || !body || !startedAt || !Number.isFinite(Date.parse(startedAt))) return null;
  const status = statusPattern.exec(body)?.[1];
  const reportStatus: AutomationRun["status"] =
    status === "partial" || status === "blocked" || status === "failed" || status === "cancelled" ? status : "succeeded";
  return {
    title, body: body.replace(statusPattern, ""), startedAt, goal,
    status: reportStatus
  };
}
