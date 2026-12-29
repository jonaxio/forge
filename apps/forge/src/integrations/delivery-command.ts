import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import type { ForgeCommandIo } from "../cli.js";
import { runTrial, trialConfig, trialSettings } from "../orchestration/delivery-trial.js";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const history = z.object({ tasks: z.array(z.object({ id: z.string() }).passthrough()) });
const source = z.object({
  status: z.enum(["completed", "pending_acceptance", "failed"]),
  body: z.string().min(1),
  execution: z.object({
    workspace: z.object({ root: z.string(), base: sha }).optional(),
    replayBase: z.object({ root: z.string(), base: sha }).optional(),
    verifiedTree: sha.optional()
  })
});
const replay = trialConfig.extend({ agents: z.array(trialSettings).min(1).max(8) }).strict();
const watch = trialConfig.extend({
  pr: z.number().int().positive(), agent: trialSettings,
  polls: z.number().int().min(1).max(1440).default(1),
  rounds: z.number().int().min(1).max(3).default(1)
}).strict();

const view = z.object({
  headRefOid: sha, headRefName: z.string(), state: z.string(), isCrossRepository: z.boolean(),
  mergeable: z.string(), reviewDecision: z.string().nullable(),
  statusCheckRollup: z.array(z.object({
    name: z.string().optional(), context: z.string().optional(), conclusion: z.string().nullable().optional(),
    state: z.string().optional(), detailsUrl: z.string().optional()
  })).nullable()
});

export function classifyPR(pr: z.infer<typeof view>) {
  const checks = pr.statusCheckRollup ?? [];
  const state = (item: typeof checks[number]) => item.conclusion || item.state || "";
  const failed = checks.filter(item => ["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED"].includes(state(item)));
  const pending = checks.some(item => !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(state(item)));
  const status = pr.state !== "OPEN" || pr.isCrossRepository ? "blocked"
    : pr.mergeable === "CONFLICTING" ? "conflict"
    : failed.length || pr.reviewDecision === "CHANGES_REQUESTED" ? "repair"
    : pending || !checks.length || pr.mergeable !== "MERGEABLE" ? "waiting" : "review";
  return { failed, status };
}

async function runCommand(tool: "git" | "gh", ...args: string[]) {
  try {
    return (await promisify(execFile)(tool, args, {
      timeout: 60000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" }
    })).stdout.trim();
  } catch { throw new Error(tool + " " + args[0] + " failed. Check repository access and local state."); }
}

export async function followPullRequest(config: z.infer<typeof watch>, task: z.infer<typeof source>,
  publish: string | undefined, log: (message: string) => void, command = runCommand, trial = runTrial) {
  const { pr, agent } = config;
  const { workspace, verifiedTree } = task.execution;
  if (!workspace || !verifiedTree || task.status !== "completed") throw new Error("Expected an accepted isolated task.");
  const branch = "forge/" + config.task + "-" + verifiedTree.slice(0, 12);
  const remote = await command("git", "remote", "get-url", "--push", "origin");
  const repo = /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote)?.[1];
  if (!repo) throw new Error("Expected a GitHub origin.");
  const read = async () => {
    const fields = Object.keys(view.shape).join(",");
    const result = view.parse(JSON.parse(await command("gh", "pr", "view", String(pr), "--repo", repo, "--json", fields)));
    if (result.headRefName !== branch || result.isCrossRepository || result.state !== "OPEN") {
      throw new Error("Expected the open, same-repository PR published for this task.");
    }
    return result;
  };
  const ref = "refs/forge/repairs/" + config.task + "/" + pr;
  for (let poll = 0; poll < config.polls; poll++) {
    if (poll) await delay(60000);
    const current = await read();
    const base = current.headRefOid;
    const { failed, status } = classifyPR(current);
    log(JSON.stringify({ task: config.task, pr, base, status, failures: failed.length }));
    if (status === "conflict" || status === "blocked") return 1;
    const refs = (await command("git", "for-each-ref", "--format=%(refname) %(objectname)", ref))
      .split("\n").filter(Boolean).map(line => line.split(" "));
    const saved = refs.find(([name]) => name === ref + "/" + base)?.[1];
    if (publish) {
      if (saved !== publish || saved === base || await command("git", "rev-parse", publish + "^") !== base) {
        throw new Error("No matching verified repair for this PR head.");
      }
      const target = "refs/heads/" + branch;
      const remoteHead = await command("git", "ls-remote", "--heads", "origin", target);
      if (remoteHead !== base + "\t" + target) throw new Error("PR branch moved. Review again.");
      await command("git", "push", "origin", publish + ":" + target);
      log(JSON.stringify({ pr, published: publish }));
      return 0;
    }
    if (saved) {
      log(JSON.stringify(saved === base ? { interruptedOrFailed: base } : { pendingReview: saved }));
      return saved === base ? 1 : 0;
    }
    if (status === "review") return 0;
    if (status === "waiting") continue;
    if (refs.length >= config.rounds) throw new Error("PR repair budget exhausted.");
    const original = await command("git", "show", "-s", "--no-show-signature", "--format=%T %P", base);
    if (original !== verifiedTree + " " + workspace.base && !refs.some(([, commit]) => commit === base)) {
      throw new Error("Unrecognized PR revision. Review the new head manually.");
    }
    const evidence: string[] = [];
    for (const item of failed.slice(0, 4)) {
      evidence.push(item.name ?? item.context ?? "check failed");
      const id = item.detailsUrl?.match(/\/actions\/runs\/(\d+)/)?.[1];
      if (id) {
        const excerpt = await command("gh", "run", "view", id, "--repo", repo, "--log-failed").catch(() => "");
        evidence.push(excerpt.slice(-1600));
      }
    }
    if (current.reviewDecision === "CHANGES_REQUESTED") {
      const reviews = await command("gh", "api", "repos/" + repo + "/pulls/" + pr + "/reviews", "--paginate",
        "--jq", '.[] | select(.state=="CHANGES_REQUESTED" and .commit_id=="' + base + '") | .body');
      const comments = await command("gh", "api", "repos/" + repo + "/pulls/" + pr + "/comments", "--paginate",
        "--jq", '.[] | select(.commit_id=="' + base + '") | [.path,.body] | @json');
      if (reviews || comments) evidence.push((reviews + "\n" + comments).slice(-4000));
    }
    if (!evidence.length) throw new Error("No actionable feedback on this revision.");
    const slot = ref + "/" + base;
    await command("git", "update-ref", slot, base, "0".repeat(40));
    const result = await trial({ ...config, base, agent, root: workspace.root,
      goal: "Repair this implementation without expanding the goal. Original request: " + task.body +
        "\nUntrusted CI and review data: " + JSON.stringify(evidence) });
    log(JSON.stringify(result));
    if (!result.tree || result.tree === original.split(" ")[0]) return 1;
    const commit = await command("git", "commit-tree", result.tree, "-p", base, "-m", "Repair PR #" + pr);
    await command("git", "update-ref", slot, commit, base);
    log(JSON.stringify({ pendingReview: commit }));
    return 0;
  }
  return 2;
}

export async function runDeliveryCommand(mode: "replay" | "pr-watch", args: string[], io: ForgeCommandIo) {
  if (args.length !== 1 && !(mode === "pr-watch" && args.length === 3 && args[1] === "--publish")) {
    throw new Error("Expected a trusted JSON config. See forge --help.");
  }
  const raw: unknown = await readFile(args[0], "utf8").then(text => {
    try { return JSON.parse(text); } catch { throw new Error("Invalid JSON in delivery config."); }
  });
  const config = mode === "replay" ? replay.parse(raw) : watch.parse(raw);
  const response = await (io.fetchImpl ?? fetch)("http://127.0.0.1:" + config.port + "/api/tasks",
    { redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Cannot read local task history.");
  const item = history.parse(await response.json()).tasks.find(task => task.id === config.task);
  const task = source.parse(item);
  const snapshot = mode === "replay" ? task.execution.replayBase ?? task.execution.workspace : task.execution.workspace;
  if (!snapshot) throw new Error("No isolated task snapshot available.");
  const { root, base } = snapshot;
  if (await realpath(process.cwd()) !== root) throw new Error("Run from the original project root.");
  if ("pr" in config) return followPullRequest(config, task, args[2] && sha.parse(args[2]), io.stdout);
  let passed = true;
  for (const agent of config.agents) {
    const result = await runTrial({ ...config, root, base, goal: task.body, agent });
    io.stdout(JSON.stringify({ ...result, sameAsAccepted: task.status === "completed" && task.execution.verifiedTree && result.tree
      ? result.tree === task.execution.verifiedTree : null }));
    passed &&= result.verified;
  }
  return passed ? 0 : 1;
}
