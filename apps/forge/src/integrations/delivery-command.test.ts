import { describe, expect, it } from "vitest";
import { classifyPR, followPullRequest } from "./delivery-command.js";

describe("PR triage", () => {
  const pr = { headRefOid: "a".repeat(40), headRefName: "forge/task", state: "OPEN",
    isCrossRepository: false, mergeable: "MERGEABLE", reviewDecision: null,
    statusCheckRollup: [{ conclusion: "SUCCESS" }] };
  it("deduplicates failed checks and publishes only the reviewed commit against the same head", async () => {
    const agent = { preset: "codex" as const, model: "test" };
    const config = { pr: 12, port: 8666, task: "tsk_test", verify: ["test"], retries: 0,
      timeoutSeconds: 10, agent, polls: 1, rounds: 1 };
    const base = "b".repeat(40);
    const tree = "c".repeat(40);
    const commit = "d".repeat(40);
    const branch = "forge/tsk_test-" + tree.slice(0, 12);
    const task = { status: "completed" as const, body: "Fix", execution: { workspace: { base, root: "/" }, verifiedTree: tree } };
    let refs = "";
    let remote = pr.headRefOid;
    let attempts = 0;
    let pushes = 0;
    const command = async (tool: string, ...args: string[]) => {
      if (tool === "gh") return JSON.stringify({ ...pr, headRefName: branch, statusCheckRollup: [{ state: "FAILURE" }] });
      switch (args[0]) {
        case "remote": return "git@github.com:owner/repo.git";
        case "show": return tree + " " + base;
        case "for-each-ref": return refs;
        case "update-ref": refs = args[1] + " " + args[2]; return "";
        case "commit-tree": return commit;
        case "rev-parse": return pr.headRefOid;
        case "ls-remote": return remote + "\trefs/heads/" + branch;
        case "push": pushes++; return "";
        default: throw new Error("Unexpected " + args[0]);
      }
    };
    const follow = (publish?: string) => followPullRequest(config, task, publish, () => {}, command, async () => ({
      task: config.task, agent, base: pr.headRefOid, tree: "e".repeat(40), verified: true, reason: "verified",
      checks: [true], attempts: ++attempts, tokens: null, costUsd: null, elapsedMs: 1
    }));
    await follow();
    await follow();
    expect(attempts).toBe(1);
    await expect(follow(base)).rejects.toThrow("No matching");
    remote = base;
    await expect(follow(commit)).rejects.toThrow("moved");
    expect(pushes).toBe(0);
    remote = pr.headRefOid;
    await follow(commit);
    expect(pushes).toBe(1);
  });

  it("requires checks before requesting human review", () => {
    expect(classifyPR(pr).status).toBe("review");
    for (const statusCheckRollup of [[], null, [{ conclusion: "" }], [{ state: "PENDING" }]]) {
      expect(classifyPR({ ...pr, statusCheckRollup }).status).toBe("waiting");
    }
  });
  it("handles failures, reviews, conflicts and forks separately", () => {
    expect(classifyPR({ ...pr, reviewDecision: "CHANGES_REQUESTED" }).status).toBe("repair");
    const failed = { ...pr, statusCheckRollup: [{ state: "FAILURE" }] };
    expect(classifyPR(failed).status).toBe("repair");
    expect(classifyPR({ ...failed, isCrossRepository: true }).status).toBe("blocked");
    expect(classifyPR({ ...failed, mergeable: "CONFLICTING" }).status).toBe("conflict");
  });
});
