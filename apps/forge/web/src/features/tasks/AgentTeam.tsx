import { useId } from "react";
import { ModelLogo } from "../../shared/components/ModelLogo";
import { ModelTierField } from "../../shared/components/ModelTierField";
import { WorkspaceIcon } from "../../shared/components/WorkspaceIcon";
import { getMessages } from "../../i18n";
import { getLocalCliPreset } from "@forge/core";
import { ForgeButton, ForgeDetails, ForgeInput, ForgeSelect, ForgeSummary } from "@forge/ui";
import type { TaskCollaborationMode, TaskCollaborator, TaskStrategy } from "@forge/sdk";
import { getProviderLabel } from "../settings";
import { choiceId, memberRecommendation, previewAnalysis, type ModelChoice } from "./task-models";

type TeamProps = {
  members: TaskCollaborator[];
  choices: ModelChoice[];
  mode: TaskCollaborationMode;
  pair: boolean;
  readOnly?: boolean;
  isZh: boolean;
};

function memberDuty(mode: TaskCollaborationMode, pair: boolean, member: TaskCollaborator, index: number, count: number, zh: boolean) {
  if (pair) return index ? (zh ? "评审" : "Review") : (zh ? "执行" : "Execute");
  if (mode === "parallel") return index ? (zh ? "提案" : "Propose") : (zh ? "提案并汇总" : "Propose & synthesize");
  if (mode === "development") return zh ? "并行开发" : "Develop";
  if (member.duty === "plan") return zh ? "规划" : "Plan";
  if (member.duty === "review") return zh ? "评审" : "Review";
  if (member.duty === "execute") return zh ? "执行" : "Execute";
  if (mode !== "sequential") return "";
  if (index === 0) return zh ? "执行" : "Execute";
  return index === count - 1 ? (zh ? "交付" : "Deliver") : (zh ? "完善" : "Refine");
}

export function TeamPlan({ members, choices, mode, pair, readOnly, isZh, goal, strategy }: TeamProps & {
  goal: string; strategy: TaskStrategy;
}) {
  const smart = mode === "smart" && !pair;
  const handoff = mode === "sequential" || pair;
  const lead = members[0]!;
  const views = getMessages(isZh ? "zh" : "en").taskViews;
  const analysis = smart && previewAnalysis(goal, strategy, members, choices);
  const owner = analysis && members[analysis.synthesis];
  const title = owner ? `${views.parallelAnalysis} → ${owner.model || owner.label} · ${views.evidenceSynthesis}`
    : smart ? (isZh ? "候选成员 · 按任务选用" : "Candidates · routed per task")
    : mode === "parallel" ? (isZh ? `并行提案 → ${lead.model || lead.label} 汇总` : `Parallel proposals → ${lead.model || lead.label} synthesizes`)
    : mode === "development" ? (isZh ? "并行开发 → 合并与验证" : "Parallel work → merge & verify")
    : pair ? (isZh ? "执行 → 只读评审" : "Execute → read-only review")
    : (isZh ? "依次交接" : "Sequential handoff");
  return (
    <section className="team-plan" aria-label={views.assignments}>
      <strong>{title}</strong>
      <ol>
        {members.map((member, index) => {
          const choice = choices.find(item => item.id === choiceId(member));
          const duty = analysis ? index === analysis.evidence ? views.sampleAnalysis
            : index === analysis.diagnosis ? views.causeAnalysis : (isZh ? "本轮未分配" : "Unassigned this turn")
            : memberDuty(mode, pair, member, index, members.length, isZh);
          const focus = !pair && member.role?.trim();
          const scope = mode === "development" && (member.scope?.join(", ") || (isZh ? "自动分配文件范围" : "Auto-assign paths"));
          const read = readOnly || (analysis && index === analysis.diagnosis) || member.access === "read" || (pair && index === 1) ||
            member.duty === "review" || member.duty === "plan" || (mode === "parallel" && index > 0);
          const condition = smart && (member.condition === "failure" ? (isZh ? "失败时" : "On failure")
            : member.condition === "risk" ? (isZh ? "有风险时" : "On risk") : null);
          const detail = [focus && duty, scope, condition, read && (isZh ? "只读" : "Read only")].filter(Boolean).join(" · ");
          return (
            <li key={member.id}>
              <span>
                {handoff && <b>{String(index + 1).padStart(2, "0")}</b>}
                <ModelLogo brand={member.localCliPreset ?? choice?.modelProvider} fallback={<WorkspaceIcon name="tasks" />} />
                {member.model || member.label}
              </span>
              <strong>{focus || duty || (isZh ? "自动分工" : "Auto-assign")}</strong>
              {detail && <small>{detail}</small>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function AgentTeam({ members, choices, mode, pair, readOnly, isZh, onChange }: TeamProps & {
  onChange: (members: TaskCollaborator[]) => void;
}) {
  const t = (cn: string, en: string) => isZh ? cn : en;
  const smart = mode === "smart";
  const teamId = useId();
  const hints = getMessages(isZh ? "zh" : "en").taskHints;
  const dev = mode === "development";
  const parallel = mode === "parallel";
  const solo = mode === "single";
  return (
    <div className="agent-team">
      {members.map((member, index) => {
        const choice = choices.find(item => item.id === choiceId(member));
        const cli = choice?.localCliPreset ?? member.localCliPreset;
        const preset = getLocalCliPreset(cli);
        const supportsRead = !cli || Boolean(preset?.readOnlyArgs);
        const cliName = preset?.name ?? cli;
        const executor = member.executorType === "local-cli" ? cliName || "CLI"
          : choice?.modelProvider ? `${getProviderLabel(choice.modelProvider)} API` : "Model API";
        const modelHintId = `${teamId}-model-${index}`;
        const modelHint = !choice ? t("该配置不可用", "Configuration unavailable")
          : cliName && !choice.supportsModel ? t(`模型由 ${cliName} 决定`, `Model controlled by ${cliName}`)
          : choice.defaultModel ? hints.modelDefault(choice.defaultModel)
          : cliName ? hints.cliModel(cliName) : t("未配置默认模型", "No default model configured");
        const duty = smart || mode === "sequential" && !pair ? member.duty : undefined;
        const read = pair && index === 1 || duty === "plan" || duty === "review";
        const patch = (update: Partial<TaskCollaborator>) =>
          onChange(members.map(item => item === member ? { ...item, ...update } : item));
        const move = (direction: number) => {
          const next = [...members];
          next.splice(index, 1);
          next.splice(index + direction, 0, member);
          onChange(next);
        };
        function select<K extends "effort" | "access" | "condition" | "duty">(
          key: K, label: string, options: (readonly [NonNullable<TaskCollaborator[K]> | "", string])[]
        ) {
          return <label data-forge-hint={hints[key]}>{label}
            <ForgeSelect value={member[key] ?? options[0]![0]} onChange={event => {
              const value = event.target.value;
              patch({ [key]: value || undefined,
                ...(key === "duty" ? { access: undefined, condition: undefined } : {}) });
            }}>
              {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </ForgeSelect>
          </label>;
        }
        const focus = !pair && !solo && <label className="agent-focus">{t("分工（可选）", "Focus (optional)")}
          <ForgeInput
          aria-label={t(`${member.label} 的分工`, `Focus for ${member.label}`)}
          placeholder={t("例如，检查边界条件", "e.g. check edge cases")}
          value={member.role ?? ""}
          onChange={event => patch({ role: event.target.value })} />
        </label>;
        const access = cli && supportsRead && !dev && !parallel && !read && !readOnly;
        const role = memberDuty(mode, pair, member, index, members.length, isZh);
        return (
          <section className="agent-member" key={member.id}>
            <strong>{members.length > 1 && `${index + 1}. `}{member.label}
              {member.label !== executor && <small> · {executor}</small>}
              {role && <small> · {role}</small>}
              {(readOnly || read) && cli && <small> · {t("只读", "Read only")}</small>}
            </strong>
            {!solo && members.length > 1 && <div className="agent-actions">
              {([-1, 1] as const).map(direction => (
                <ForgeButton key={direction} size="xs" variant="ghost"
                  aria-label={`${direction === -1 ? t("上移", "Move up") : t("下移", "Move down")} ${member.label}`}
                  disabled={!members[index + direction]}
                  onClick={() => move(direction)} type="button">
                  {direction === -1 ? "↑" : "↓"}
                </ForgeButton>
              ))}
              <ForgeButton size="xs" variant="ghost" disabled={members.length === 1}
                aria-label={t("移除", "Remove") + " " + member.label}
                onClick={() => onChange(members.filter(item => member !== item))}>×</ForgeButton>
            </div>}
            {!smart && focus}
            <div className="agent-fields agent-primary">
              <div className="agent-model">
                <label>{t("模型", "Model")}
                  <ForgeInput disabled={!!cli && !choice?.supportsModel} aria-describedby={modelHintId}
                    placeholder={cli && !choice?.supportsModel ? t("不支持指定模型", "Model selection unavailable") : hints.modelOverride}
                    value={member.model ?? ""} onChange={event => patch({ model: event.target.value })} />
                </label>
                <span id={modelHintId} className="agent-summary">{modelHint}</span>
              </div>
              {(preset?.effortArgPrefix || choice?.modelProvider === "openai") &&
                select(
                  "effort",
                  t("推理强度", "Effort"),
                  [
                    [
                      "",
                      choice?.defaultEffort
                        ? t(
                            `默认（${{ low: "低", medium: "中", high: "高" }[choice.defaultEffort]}）`,
                            `Default (${choice.defaultEffort})`
                          )
                        : cli
                          ? t("CLI 默认", "CLI default")
                          : t("API 默认", "API default")
                    ],
                    ["low", t("低", "Low")],
                    ["medium", t("中", "Medium")],
                    ["high", t("高", "High")]
                  ]
                )}
            </div>
            {(smart || access) && <ForgeDetails className="agent-options">
              <ForgeSummary>{smart ? t("分工与权限", "Role and access") : t("执行权限", "Access")}
                {!readOnly && read || access && member.access === "read" ? t(" · 只读", " · Read only")
                  : access && member.access === "write" ? t(" · 可写", " · Write") : ""}
                {smart && member.condition === "failure" && t(" · 失败时", " · On failure")}
              </ForgeSummary>
              <div className="agent-fields">
                {smart && focus}
                {smart && members.length > 1 && <ModelTierField isZh={isZh} value={member.tier}
                  recommendation={memberRecommendation(member, choice)} onChange={tier => patch({ tier })} />}
                {access &&
                  select("access", t("权限", "Access"), [["", t("按任务要求", "Task rules")],
                    ["read", t("只读", "Read only")], ["write", t("可写", "Write")]])}
                {smart && <>
                  {supportsRead && select("duty", t("职责", "Duty"), [["", t("自动", "Auto")],
                    ["execute", t("执行", "Execute")], ["plan", t("规划", "Plan")], ["review", t("评审", "Review")]])}
                  {select("condition", t("执行条件", "Condition"), [
                    ["", t("自动", "Auto")],
                    ...(read ? [["always", t("始终", "Always")], ["risk", t("高风险", "High risk")]] as const : []),
                    ...(member.duty !== "plan" ? [["failure", t("失败时", "On failure")]] as const : [])
                  ])}
                </>}
              </div>
            </ForgeDetails>}
            {dev && <label className="agent-focus">{t("文件或目录（可选，留空自动划分）", "Files or directories (optional, auto-split if blank)")}
              <ForgeInput value={member.scope?.join(",") ?? ""} placeholder="src/web,tests/web"
                onChange={event => patch({ scope: event.target.value.split(/[,，]/) })} />
            </label>}
          </section>
        );
      })}
    </div>
  );
}
