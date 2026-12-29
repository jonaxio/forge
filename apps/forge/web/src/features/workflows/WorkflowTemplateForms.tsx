import {
  ForgeButton,
  ForgeFileInput,
  ForgeForm,
  ForgeInput,
  ForgeNumberInput,
  ForgeSelect,
  ForgeTextarea,
  SegmentedControl
} from "@forge/ui";
import { parseWorkflowFile } from "@forge/core";
import { BuilderGraph } from "./BuilderGraph";
import type { Project, Skill, WorkflowFile } from "@forge/sdk";
import { useState, type ChangeEvent, type FormEvent } from "react";
import type { getMessages } from "../../i18n";
import { draftNodes, editableOutput, withoutNode, createWorkflowSourceFromBuilder, type TemplateBuilderNode } from "./workflow-builder";

type FormProps = {
  t: ReturnType<typeof getMessages>;
  project: Project | null;
  formId?: string;
  onSubmit: (source: string, projectId?: string) => Promise<void>;
};

export function WorkflowScope({ t, project, shared, onChange }: Pick<FormProps, "t" | "project"> & {
  shared: boolean; onChange: (shared: boolean) => void;
}) {
  return <div className="forge-form-secondary workflow-save-scope">
    <div className="forge-form-section-head">
      <span className="forge-form-section-title">{t.workbench.scope}</span>
      <span className="forge-form-section-tag">
        {shared ? t.workbench.globalScope : t.workbench.projectScope}
      </span>
    </div>
    <label>
      <ForgeSelect value={shared ? "global" : "project"} aria-label={t.workbench.scope}
        onChange={event => onChange(event.target.value === "global")}>
        <option disabled={!project?.workspacePath} value="project">{t.workbench.projectScope}</option>
        <option value="global">{t.workbench.globalScope}</option>
      </ForgeSelect>
    </label>
    <span className="form-helper">
      {!project
        ? t.workbench.noProjectScope
        : !project.workspacePath
          ? t.workbench.noDirectory
          : null}{" "}
      {shared ? "~/.forge/workflows/" : project?.workspacePath + "/.forge/workflows/"}
    </span>
  </div>;
}

function useWorkflowScope(t: FormProps["t"], project: FormProps["project"]) {
  const [shared, setShared] = useState(!project?.workspacePath);
  return {
    scope: <WorkflowScope project={project} t={t} shared={shared} onChange={setShared} />,
    projectId: shared ? undefined : project?.id
  };
}

export function useWorkflowBuilder() {
  const [builderWorkflowName, setBuilderWorkflowName] = useState("");
  const [base, setBase] = useState<WorkflowFile>();
  const [active, select] = useState(0);
  const [builderNodes, setBuilderNodes] = useState<TemplateBuilderNode[]>([newNode("work", [])]);

  function newNode(id: string, parents: number[]): TemplateBuilderNode {
    return { id, parents, maxRetries: 1, output: id + ".md", skillRef: "", type: "task-work" };
  }

  function openBuilder(workflow?: WorkflowFile) {
    setBase(workflow);
    select(0);
    setBuilderWorkflowName(workflow ? workflow.name + " (2)" : "");
    setBuilderNodes(workflow ? draftNodes(workflow) : [newNode("work", [])]);
  }

  function updateBuilderNode(
    index: number,
    update: Partial<TemplateBuilderNode>
  ) {
    setBuilderNodes((currentNodes) =>
      currentNodes.map((node, nodeIndex) =>
        nodeIndex === index ? { ...node, ...update } : node
      )
    );
  }

  function addBuilderNode() {
    let n = builderNodes.length + 1;
    while (builderNodes.some(node => node.id === "node-" + n)) n++;
    setBuilderNodes([...builderNodes, newNode("node-" + n, [active])]);
    select(builderNodes.length);
  }

  function removeBuilderNode(index: number) {
    if (builderNodes.length <= 1) return;
    setBuilderNodes(withoutNode(builderNodes, index));
    select(Math.max(0, index - 1));
  }

  return {
    active, select, base, openBuilder,
    builderWorkflowName, setBuilderWorkflowName, builderNodes,
    addBuilderNode, updateBuilderNode, removeBuilderNode
  };
}

function selectDistinctSkills(skills: Skill[], projectId?: string | null): Skill[] {
  const rank = (skill: Skill) =>
    skill.origin === "workspace" ? 3 : projectId && skill.projectId === projectId ? 2 : 1;
  const byRef = new Map<string, Skill>();
  for (const skill of skills) {
    const existing = byRef.get(skill.ref);
    if (!existing || rank(skill) > rank(existing)) {
      byRef.set(skill.ref, skill);
    }
  }
  return [...byRef.values()];
}

export function WorkflowBuilderForm({
  t, onSubmit, builder, skills, project, formId
}: FormProps & {
  builder: ReturnType<typeof useWorkflowBuilder>;
  skills: Skill[];
}) {
  const {
    builderWorkflowName, setBuilderWorkflowName, builderNodes,
    addBuilderNode, updateBuilderNode, removeBuilderNode
  } = builder;

  const { scope, projectId } = useWorkflowScope(t, project);
  const selectableSkills = selectDistinctSkills(skills, project?.id);

  const [error, setError] = useState("");
  const invalid = new Set(builderNodes.map(node => node.id.trim())).size !== builderNodes.length ||
    builderNodes.some(node => !node.id.trim() || !node.type.trim() || (editableOutput(node.original) && !node.output.trim()));

  function handleCreateWorkflowFromBuilder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalid) return;
    try {
      const source = createWorkflowSourceFromBuilder(builderWorkflowName, builderNodes, selectableSkills, builder.base);
      parseWorkflowFile(source);
      setError("");
      void onSubmit(source, projectId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t.graph.invalid);
    }
  }

  return (
    <ForgeForm id={formId} className="forge-dialog-form" onChange={() => setError("")} onSubmit={handleCreateWorkflowFromBuilder}>
      <div className="forge-form-primary">
        <label className="forge-form-primary-field">
          {t.templatePage.builderNameLabel}
          <ForgeInput
            autoFocus
            minLength={1}
            onChange={(event) => setBuilderWorkflowName(event.target.value)}
            required
            value={builderWorkflowName}
          />
          <span className="form-helper template-builder-helper">
            {t.templatePage.builderNameHelp}
          </span>
        </label>
      </div>
      <div className="template-builder-panel">
        <div className="section-heading-with-action">
          <div>
            <p className="template-builder-title">
              {t.templatePage.builderNodesTitle}
            </p>
          </div>
          <ForgeButton
            variant="secondary"
            onClick={addBuilderNode}
            type="button"
          >
            {t.templatePage.addWorkflowNode}
          </ForgeButton>
        </div>
        <BuilderGraph t={t} nodes={builderNodes} active={builder.active} select={builder.select} update={updateBuilderNode} />
        {(invalid || error) && <p role="alert">{invalid ? t.graph.invalid : error}</p>}
        <div className="template-builder-node-list">
          {builderNodes.map((node, index) => index === builder.active && (
            <article className="template-builder-node" key={index}>
              <div className="template-builder-node-heading">
                <strong>{String(index + 1).padStart(2, "0")}</strong>
                <ForgeButton
                  variant="secondary"
                  disabled={builderNodes.length <= 1}
                  onClick={() => removeBuilderNode(index)}
                  type="button"
                >
                  {t.templatePage.removeWorkflowNode}
                </ForgeButton>
              </div>
              <div className="template-builder-grid">
                <label>
                  {t.templatePage.builderNodeIdLabel}
                  <ForgeInput
                    minLength={1}
                    onChange={(event) =>
                      updateBuilderNode(index, { id: event.target.value })
                    }
                    required
                    value={node.id}
                  />
                  <span className="form-helper template-builder-helper">
                    {t.templatePage.builderNodeIdHelp}
                  </span>
                </label>
                <label>
                  {t.templatePage.builderNodeTypeLabel}
                  <ForgeInput
                    minLength={1}
                    onChange={(event) =>
                      updateBuilderNode(index, { type: event.target.value })
                    }
                    required
                    value={node.type}
                  />
                  <span className="form-helper template-builder-helper">
                    {t.templatePage.builderNodeTypeHelp}
                  </span>
                </label>
                <label>
                  {t.templatePage.builderSkillLabel}
                  <ForgeSelect
                    disabled={(node.original?.uses.filter(use => use.startsWith("skill:")).length ?? 0) > 1}
                    onChange={(event) =>
                      updateBuilderNode(index, { skillRef: event.target.value })
                    }
                    value={node.skillRef}
                  >
                    <option value="">{t.templatePage.builderNoSkill}</option>
                    {node.skillRef && !selectableSkills.some(skill => skill.ref === node.skillRef) &&
                      <option value={node.skillRef}>{node.skillRef}</option>}
                    {selectableSkills.map((skill) => (
                      <option key={skill.id} value={skill.ref}>
                        {skill.name}
                      </option>
                    ))}
                  </ForgeSelect>
                  <span className="form-helper template-builder-helper">
                    {t.templatePage.builderSkillHelp}
                  </span>
                </label>
                <label>
                  {t.templatePage.builderOutputLabel}
                  <ForgeInput
                    minLength={1}
                    onChange={(event) =>
                      updateBuilderNode(index, { output: event.target.value })
                    }
                    readOnly={!editableOutput(node.original)}
                    required={editableOutput(node.original)}
                    value={node.output}
                  />
                  <span className="form-helper template-builder-helper">
                    {t.templatePage.builderOutputHelp}
                  </span>
                </label>
                <label>
                  {t.templatePage.builderRetriesLabel}
                  <ForgeNumberInput
                    min={0}
                    onChange={(event) =>
                      updateBuilderNode(index, {
                        maxRetries: Number(event.target.value)
                      })
                    }
                    required
                    value={node.maxRetries}
                  />
                  <span className="form-helper template-builder-helper">
                    {t.templatePage.builderRetriesHelp}
                  </span>
                </label>
                <label>{t.templatePage.reviewLabel}
                  <ForgeSelect value={node.review ?? "model"} disabled={node.original?.humanReview?.required}
                    onChange={event => updateBuilderNode(index, { review: event.target.value as TemplateBuilderNode["review"] })}>
                    {Object.entries(t.templatePage.reviewModes).map(([mode, label]) =>
                      <option key={mode} value={mode}>{label}</option>)}
                  </ForgeSelect>
                </label>
              </div>
              {(["instruction", "criteria", "commands"] as const).map(field =>
                <label key={field}>{t.graph[field]}
                  <ForgeTextarea rows={2} value={node[field] ?? ""}
                    onChange={event => updateBuilderNode(index, { [field]: event.target.value })} />
                </label>)}
            </article>
          ))}
        </div>
      </div>
      {scope}
      {!formId ? (
        <ForgeButton variant="ember" type="submit">{t.templatePage.createWorkflow}</ForgeButton>
      ) : null}
    </ForgeForm>
  );
}

export function WorkflowImportForm({ t, onSubmit, project, initialSource, formId }: FormProps & { initialSource: string }) {
  const { scope, projectId } = useWorkflowScope(t, project);
  const [workflowSource, setWorkflowSource] = useState(initialSource);
  const [workflowImportMode, setWorkflowImportMode] =
    useState<"source" | "file">("source");

  async function handleWorkflowFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    setWorkflowImportMode("file");
    setWorkflowSource(await file.text());
  }

  function handleImportWorkflow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSubmit(workflowSource, projectId);
  }

  return (
    <ForgeForm id={formId} className="forge-dialog-form" onSubmit={handleImportWorkflow}>
      <div className="forge-form-primary">
        <SegmentedControl<"source" | "file">
          aria-label={t.templatePage.importModeLabel}
          value={workflowImportMode}
          onChange={setWorkflowImportMode}
          options={[
            { value: "source", label: t.templatePage.importModeSource },
            { value: "file", label: t.templatePage.importModeFile }
          ]}
        />
        <label className="forge-form-primary-field">
          {workflowImportMode === "file"
            ? t.templatePage.fileSourceLabel
            : t.setup.workflowSourceLabel}
          {workflowImportMode === "file" ? (
            <ForgeFileInput
              accept=".wf,.yaml,.yml,text/yaml,text/plain"
              data-testid="workflow-file-input"
              onChange={handleWorkflowFileUpload}
            />
          ) : null}
          <ForgeTextarea
            className="workflow-source-editor"
            data-testid="workflow-source-textarea"
            onChange={(event) => {
              setWorkflowImportMode("source");
              setWorkflowSource(event.target.value);
            }}
            required={workflowImportMode !== "file"}
            spellCheck={false}
            value={workflowSource}
          />
        </label>
        {workflowImportMode === "file" ? (
          <p className="forge-form-primary-help">{t.templatePage.fileSourceHelp}</p>
        ) : null}
      </div>
      {scope}
      {!formId ? (
        <ForgeButton variant="ember" type="submit">{t.setup.importWorkflowTemplate}</ForgeButton>
      ) : null}
    </ForgeForm>
  );
}
