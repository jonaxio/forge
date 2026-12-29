import { parseWorkflowFile } from "@forge/core";
import type { WorkflowFile, Skill } from "@forge/sdk";

export type TemplateBuilderNode = {
  parents?: number[];
  original?: WorkflowFile["nodes"][number];
  review?: WorkflowFile["nodes"][number]["exit"]["review"];
  instruction?: string;
  criteria?: string;
  commands?: string;
  id: string;
  maxRetries: number;
  output: string;
  skillRef: string;
  type: string;
};

export function draftNodes(workflow: WorkflowFile): TemplateBuilderNode[] {
  return workflow.nodes.map(original => ({
    original,
    id: original.id,
    parents: original.dependsOn.map(id => workflow.nodes.findIndex(node => node.id === id)),
    type: original.type,
    review: original.exit.review,
    criteria: original.exit.criteria.join("\n"),
    commands: original.exit.verifyCommands?.join("\n"),
    maxRetries: original.exit.maxRetries,
    instruction: original.instruction?.text,
    output: original.outputs.map(item => "ref" in item ? item.ref : item.artifact).join(", "),
    skillRef: workflow.skills.find(skill => original.uses.includes("skill:" + skill.id))?.ref ?? ""
  }));
}

export function wouldCycle(nodes: TemplateBuilderNode[], from: number, to: number) {
  const pending = [from];
  const seen = new Set<number>();
  while (pending.length) {
    const current = pending.pop()!;
    if (current === to) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    pending.push(...(nodes[current]?.parents ?? []));
  }
  return false;
}

export function withoutNode(nodes: TemplateBuilderNode[], index: number) {
  return nodes.filter((_, i) => i !== index).map(node => ({
    ...node,
    parents: node.parents?.filter(i => i !== index).map(i => i > index ? i - 1 : i)
  }));
}

function lines(value?: string) {
  return value?.split("\n").map(line => line.trim()).filter(Boolean) ?? [];
}

function quoteWorkflowValue(value: string) {
  return JSON.stringify(value.trim());
}

function createWorkflowSkillLocalId(ref: string, fallback: string) {
  const withoutPrefix = ref.startsWith("skill:") ? ref.slice("skill:".length) : ref;
  const normalized = withoutPrefix
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || fallback;
}

export function createWorkflowSourceFromBuilder(
  name: string,
  nodes: TemplateBuilderNode[],
  availableSkills: Skill[] = [],
  base?: WorkflowFile
) {
  const safeName = name.trim() || "Untitled Workflow template";
  const safeNodes =
    nodes.length > 0
      ? nodes
      : [
          {
            id: "work",
            maxRetries: 1,
            output: "work.md",
            skillRef: "",
            type: "task-work"
          }
        ];
  const skillByRef = new Map(availableSkills.map((skill) => [skill.ref, skill]));
  const selectedSkillRefs = [
    ...new Set(safeNodes.map((node) => node.skillRef.trim()).filter(Boolean))
  ];
  const workflowSkillEntries = selectedSkillRefs.map((ref, index) => ({
    id: createWorkflowSkillLocalId(ref, `skill-${index + 1}`),
    ref: skillByRef.get(ref)?.ref ?? ref
  }));
  const workflowSkillLocalIdByRef = new Map(
    workflowSkillEntries.map((skill) => [skill.ref, skill.id])
  );
  const skillsBlock =
    workflowSkillEntries.length > 0
      ? `skills:
${workflowSkillEntries
  .map(
    (skill) => `  - id: ${quoteWorkflowValue(skill.id)}
    ref: ${quoteWorkflowValue(skill.ref)}`
  )
  .join("\n")}
`
      : "";

  const source = `name: ${quoteWorkflowValue(safeName)}
version: "1.1"
inputs:
  - id: task
    type: task
    required: true
${skillsBlock}nodes:
${safeNodes
  .map((node, index) => {
    const safeNodeId = node.id.trim() || `node-${index + 1}`;
    const parents = node.parents ?? (index ? [index - 1] : []);
    const dependsOn = parents.length
      ? "    dependsOn: " + JSON.stringify(parents.map(i => safeNodes[i]!.id.trim())) + "\n" : "";
    const instruction = node.instruction?.trim()
      ? "    instruction:\n      text: " + quoteWorkflowValue(node.instruction) + "\n" : "";
    const skillRef = node.skillRef.trim();
    const skillLocalId = workflowSkillLocalIdByRef.get(skillRef);
    const usesBlock = skillLocalId
      ? `    uses:
      - ${quoteWorkflowValue(`skill:${skillLocalId}`)}
`
      : "";

    return `  - id: ${quoteWorkflowValue(safeNodeId)}
    type: ${quoteWorkflowValue(node.type.trim() || "task-work")}
${dependsOn}${instruction}${usesBlock}    outputs:
      - kind: file
        ref: ${quoteWorkflowValue(node.output.trim() || `${safeNodeId}.md`)}
    exit:
      maxRetries: ${Number.isFinite(node.maxRetries) ? Math.max(0, Math.trunc(node.maxRetries)) : 1}
      review: ${node.review ?? "model"}
${node.commands === undefined ? "" : "      verifyCommands: " + JSON.stringify(lines(node.commands)) + "\n"}      criteria: ${JSON.stringify(node.criteria === undefined ? ["Node output is complete enough for the next Workflow Node."] : lines(node.criteria))}`;
  })
  .join("\n")}
`;
  if (!base) return source;
  const draft = parseWorkflowFile(source);
  const skills = [...base.skills];
  const result = draft.nodes.map((node, i) => {
    const original = nodes[i]!.original;
    const ref = nodes[i]!.skillRef;
    const previous = base.skills.find(skill => original?.uses.includes("skill:" + skill.id));
    const changed = ref !== (previous?.ref ?? "");
    const uses = original?.uses.filter(use => !changed || use !== "skill:" + previous?.id) ?? [];
    if (changed && ref) {
      let skill = skills.find(entry => entry.ref === ref);
      if (!skill) {
        let id = "skill-" + (skills.length + 1);
        while (skills.some(entry => entry.id === id)) id += "-new";
        skill = { id, ref };
        skills.push(skill);
      }
      uses.push("skill:" + skill.id);
    }
    if (!original) return { ...node, uses };
    return {
      ...original, uses, id: node.id, type: node.type, dependsOn: node.dependsOn,
      instruction: original.instruction?.ref ? { ref: original.instruction.ref, ...node.instruction } : node.instruction,
      outputs: editableOutput(original) ? [{ ...original.outputs[0], ref: nodes[i]!.output.trim() }] : original.outputs,
      exit: {
        ...original.exit,
        maxRetries: node.exit.maxRetries,
        review: node.exit.review,
        criteria: nodes[i]!.criteria === original.exit.criteria.join("\n") ? original.exit.criteria : node.exit.criteria,
        verifyCommands: nodes[i]!.commands === original.exit.verifyCommands?.join("\n")
          ? original.exit.verifyCommands : node.exit.verifyCommands
      }
    };
  });
  return JSON.stringify({ ...base, name: draft.name, skills, nodes: result });
}

export function editableOutput(original?: TemplateBuilderNode["original"]) {
  return !original || (original.outputs.length === 1 && "ref" in original.outputs[0]!);
}
