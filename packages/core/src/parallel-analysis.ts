import { getLocalCliPreset } from "./agent/local-cli-presets.js";
import { classifyRequest, goalStrategy } from "./task-intent.js";

type Candidate = {
  executorType: "local-cli" | "model-api";
  localCliPreset?: string | null;
  model?: string;
  tier?: "fast" | "standard" | "powerful";
  access?: "read" | "write";
  objective?: "speed" | "balanced" | "cost" | "quality";
  duty?: string;
  condition?: string;
  role?: string | null;
};

// A count alone (e.g. an error code) is not evidence of two independent work streams.
function batchInvestigation(text: string, readOnly: boolean) {
  if (!readOnly && (goalStrategy(text, "") !== "analysis" ||
    /修复|改动|修改|提交|部署|上线|删除|更新|(?:并|然后|直接)(?:优化|实现)|\b(?:fix|implement|commit|deploy|delete|update)\b/i.test(text))) return false;
  const diagnosis = /bug|异常|问题|优化|排查|根因|故障|报错|失败|瓶颈|崩溃|errors?|anomal|failures?|issues?|root cause|optimi[sz]|bottleneck/i;
  const batch = /(?:\d{2,9}|[十百千万])\s*(?:个|条|次|场|局|份|组|笔|行|天|rooms?|sessions?|records?|requests?|events?|orders?|logs?|runs?|days?)|批量|全量|批次|\bbatch\b/i;
  const data = /日志|数据|监控|指标|链路|logs?|metrics?|traces?|data\b/i;
  const code = /源码|代码|实现路径|code\b|source files?/i;
  return diagnosis.test(text) && (batch.test(text) || data.test(text) && code.test(text));
}

export function planParallelAnalysis(goal: string, strategy: string, members: readonly Candidate[]) {
  const objective = members[0]?.objective;
  if (members.length < 2 || (strategy !== "analysis" && strategy !== "quick") ||
    objective === "cost" || objective === "quality" || members.some(m => m.duty || m.condition || m.role?.trim()) ||
    (strategy === "quick" && classifyRequest(goal).needsPlan) || !batchInvestigation(goal, strategy === "analysis")) return;

  const candidates = members.map((member, index) => ({ ...member, index })).filter(m =>
    m.executorType === "model-api" || getLocalCliPreset(m.localCliPreset)?.readOnlyArgs);
  // Give data collection to a local agent. In analysis mode prefer a read-only shell over file-only tools.
  const local = candidates.filter(m => m.executorType === "local-cli" && (strategy === "analysis" || m.access !== "read"));
  const evidence = (strategy === "analysis" && local.find(m => ["codex", "trae", "dsh"].includes(m.localCliPreset ?? ""))) ||
    local[0] || candidates.find(m => strategy === "analysis" || m.access !== "read");
  if (!evidence) return;
  const rank = (m: Candidate) => m.tier === "powerful" ? 2 : m.tier === "fast" ? 0 : 1;
  const diagnosis = candidates.filter(m => {
    if (m.model && evidence.model) return m.model.trim() !== evidence.model.trim();
    return m.executorType !== evidence.executorType || m.localCliPreset !== evidence.localCliPreset;
  }).sort((a, b) => rank(b) - rank(a))[0];
  if (!diagnosis) return;
  return {
    evidence: evidence.index, diagnosis: diagnosis.index,
    synthesis: rank(evidence) > rank(diagnosis) ? evidence.index : diagnosis.index
  };
}
