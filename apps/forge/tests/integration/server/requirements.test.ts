import { describe, expect, it } from "vitest";
import {
  buildRequirementPlanningRequest,
  buildTaskWorkflowNodeExecutionRequest,
  createApp
} from "../../../src/app.js";
import {
  configureModel,
  createPlanningApp,
  createDecompositionResultForRequirement,
  waitForDecompositionResult,
  waitForRequirementStatus,
  generateTasksFromDecompositionResult
} from "./planning-fixtures.js";

describe("Requirement API", () => {
  it("builds decomposition instructions that preserve named targets", () => {
    const request = buildRequirementPlanningRequest({
      requirement: {
        body: "写一份 LLM Wiki 的材料",
        title: "LLM Wiki 材料"
      },
      workflowFile: {
        name: "调研写作模板"
      }
    });

    expect(request.prompt).toContain('"title":"LLM Wiki 材料"');
    expect(request.prompt).toContain('"body":"写一份 LLM Wiki 的材料"');
    expect(request.system).toContain("Treat capitalized or quoted names as proper nouns");
    expect(request.system).toContain("Do not reinterpret a named target");
    expect(request.system).toContain("Ask clarification questions");
    expect(request.system).toContain("observable acceptance criteria and verification evidence");
    expect(request.system).toContain("Never assume authorization");
    expect(request.system).not.toContain("LLM Wiki");
    expect(request.system).not.toContain("LLM history");
  });

  it("includes availableSkills in dynamic planning prompts and omits them for fixed snapshots", () => {
    const skills = [
      {
        description: "Reviews code diffs for regressions.",
        name: "code-review",
        ref: "skill:code-review"
      }
    ];
    const dynamicRequest = buildRequirementPlanningRequest({
      requirement: {
        body: "Implement feature and review changes.",
        title: "Feature delivery"
      },
      skills,
      workflowFile: {
        id: "",
        name: "Dynamic workflow",
        templateType: "snapshot"
      }
    });
    expect(JSON.parse(dynamicRequest.prompt).availableSkills).toEqual(skills);
    expect(dynamicRequest.system).toContain("stepSkills");

    const fixedRequest = buildRequirementPlanningRequest({
      requirement: {
        body: "Implement feature.",
        title: "Fixed template"
      },
      skills,
      workflowFile: {
        definition: JSON.stringify({ name: "Fixed", nodes: [] }),
        id: "wf_snap_1",
        name: "Fixed",
        templateType: "snapshot"
      }
    });
    expect(JSON.parse(fixedRequest.prompt).availableSkills).toBeUndefined();
  });

  it("injects resolved Skill instructions with Workspace > Project > Global precedence and CLI on-demand paths", () => {
    const node = {
      dependsOn: [],
      exit: { criteria: [], maxRetries: 0, retryInstruction: "", review: "none" as const },
      id: "review",
      inputs: ["task"],
      outputs: [{ artifact: "report" }],
      type: "review",
      uses: ["skill:review-alias"]
    };
    const workflow = {
      artifacts: [{ id: "report", path: "report.md", type: "markdown" as const }],
      name: "Review workflow",
      nodes: [node],
      skills: [{ id: "review-alias", ref: "skill:code-review" }]
    };
    const skills = [
      {
        body: "Global body",
        description: "Global review",
        files: [{ content: "Global body", path: "SKILL.md" }],
        name: "code-review",
        origin: "uploaded" as const,
        projectId: null,
        ref: "skill:code-review",
        storagePath: "/host/secret/global/code-review"
      },
      {
        body: "Project body",
        description: "Project review",
        files: [{ content: "Project body", path: "SKILL.md" }],
        name: "code-review",
        origin: "uploaded" as const,
        projectId: "proj_1",
        ref: "skill:code-review",
        storagePath: "/host/secret/proj_1/code-review"
      },
      {
        body: "Workspace review procedure",
        description: "Workspace review",
        files: [
          { content: "Workspace review procedure", path: "SKILL.md" },
          { content: "Checklist item 1", path: "references/checklist.md" }
        ],
        name: "code-review",
        origin: "workspace" as const,
        projectId: "proj_1",
        ref: "skill:code-review",
        storagePath: "/repo/.agents/skills/code-review"
      }
    ];

    const modelApiRequest = buildTaskWorkflowNodeExecutionRequest({
      executorType: "model-api",
      node,
      nodeRuns: [],
      projectId: "proj_1",
      skills,
      task: { body: "Review PR", title: "Review" },
      workflow,
      workflowFile: { name: "Review workflow" }
    });
    expect(modelApiRequest.system).toContain("Workspace review procedure");
    expect(modelApiRequest.system).toContain("Checklist item 1");
    expect(modelApiRequest.system).not.toContain("/repo/.agents/skills/code-review");
    expect(modelApiRequest.system).not.toContain("Project body");

    const cliRequest = buildTaskWorkflowNodeExecutionRequest({
      executorType: "local-cli",
      node,
      nodeRuns: [],
      projectId: "proj_1",
      skills,
      task: { body: "Review PR", title: "Review" },
      workflow,
      workflowFile: { name: "Review workflow" }
    });
    expect(cliRequest.system).toContain("Workspace review procedure");
    expect(cliRequest.system).toContain("Skill directory: /repo/.agents/skills/code-review");
    expect(cliRequest.system).toContain("references/checklist.md");
    expect(cliRequest.system).not.toContain("Checklist item 1");
  });

  it("shares parallel proposals and dependencies without losing their sources", () => {
    const output = "shared proposal ".repeat(200);
    const ids = ["a", "b", "c"];
    const common = {
      exit: { criteria: [], maxRetries: 0, retryInstruction: "", review: "none" as const },
      uses: [], dependsOn: [], inputs: [], type: "parallel-agent"
    };
    const node = { ...common, id: "merge", type: "synthesize-agent", inputs: ids, dependsOn: ids,
      outputs: [{ artifact: "result" }] };
    const { prompt } = buildTaskWorkflowNodeExecutionRequest({
      task: { title: "compare", body: "compare all proposals" },
      workflowFile: { id: "direct-task", name: "parallel" },
      workflow: { name: "parallel", artifacts: [], nodes: [
        ...ids.map(id => ({ ...common, id, outputs: [{ artifact: id }] })), node
      ] },
      node, nodeRuns: ids.map(nodeId => ({ nodeId, status: "succeeded", output })),
      taskDependencyOutputs: [{ taskId: "t", taskTitle: "draft",
        outputs: [{ nodeId: "draft", workflowRunId: "run", output }] }]
    });
    const ref = "workflowNode.inputArtifacts[0].content";
    expect(prompt.split(output)).toHaveLength(2);
    expect(JSON.parse(prompt).workflowNode.inputArtifacts).toEqual([
      { input: "a", sourceNodeId: "a", content: output },
      { input: "b", sourceNodeId: "b", contentRef: ref },
      { input: "c", sourceNodeId: "c", contentRef: ref }
    ]);
    expect(JSON.parse(prompt).taskDependencyOutputs[0].outputs[0].outputRef).toBe(ref);
  });

  it("builds task node execution prompts with upstream artifact outputs", () => {
    const output = "shared evidence ".repeat(200);
    const request = buildTaskWorkflowNodeExecutionRequest({
      taskDependencyOutputs: ["a", "b"].map(taskId => ({
        taskId, taskTitle: taskId, outputs: [{ nodeId: "draft", workflowRunId: taskId, output }]
      })),
      node: {
        dependsOn: ["draft"],
        exit: {
          criteria: [],
          maxRetries: 1,
          retryInstruction: "",
          review: "model"
        },
        id: "review",
        inputs: ["artifact:draft"],
        outputs: [{ artifact: "final" }],
        type: "writing-review",
        uses: []
      },
      nodeRuns: [
        {
          createdAt: "2026-06-24T00:00:00.000Z",
          dependsOn: [],
          errorMessage: null,
          id: "nr_draft",
          nodeId: "draft",
          output: "# LLM Wiki draft\n\nUse LLMs to maintain a personal wiki.",
          sortOrder: 0,
          status: "succeeded",
          updatedAt: "2026-06-24T00:00:00.000Z",
          workflowRunId: "wfr_test"
        },
        {
          createdAt: "2026-06-24T00:00:00.000Z",
          dependsOn: ["draft"],
          errorMessage: null,
          id: "nr_review",
          nodeId: "review",
          output: null,
          sortOrder: 1,
          status: "running",
          updatedAt: "2026-06-24T00:00:00.000Z",
          workflowRunId: "wfr_test"
        }
      ],
      task: {
        body: "Review the draft.",
        title: "审核与修订"
      },
      workflow: {
        agents: [],
        artifacts: [
          { id: "draft", path: "draft.md", type: "markdown" },
          { id: "final", path: "final.md", type: "markdown" }
        ],
        inputs: [],
        name: "调研写作模板",
        nodes: [
          {
            dependsOn: [],
            exit: {
              criteria: [],
              maxRetries: 1,
              retryInstruction: "",
              review: "model"
            },
            id: "draft",
            inputs: ["task"],
            outputs: [{ artifact: "draft" }],
            type: "draft",
            uses: []
          },
          {
            dependsOn: ["draft"],
            exit: {
              criteria: [],
              maxRetries: 1,
              retryInstruction: "",
              review: "model"
            },
            id: "review",
            inputs: ["artifact:draft"],
            outputs: [{ artifact: "final" }],
            type: "writing-review",
            uses: []
          }
        ],
        skills: [],
        version: "1.1"
      },
      workflowFile: {
        name: "调研写作模板"
      }
    });
    const prompt = JSON.parse(request.prompt) as {
      workflowNode: {
        inputArtifacts: Array<{
          content: string;
          input: string;
          sourceNodeId: string;
        }>;
      };
    };

    expect(request.prompt.split(output)).toHaveLength(2);
    expect(prompt).toMatchObject({ taskDependencyOutputs: [
      { outputs: [{ output }] },
      { outputs: [{ workflowRunId: "b", outputRef: "taskDependencyOutputs[0].outputs[0].output" }] }
    ] });
    expect(prompt.workflowNode.inputArtifacts).toEqual([
      {
        content: "# LLM Wiki draft\n\nUse LLMs to maintain a personal wiki.",
        input: "artifact:draft",
        sourceNodeId: "draft"
      }
    ]);
  });

  it.each(["decomposition-result", "auto-loop/start"])("records clarification questions without generating tasks via %s", async route => {
    const app = createPlanningApp({
      requirementPlanner: async () => ({
        kind: "clarification",
        questions: [
          "What specific target should the material cover?",
          "Who is the intended audience?"
        ]
      })
    });
    const workflowFile = await importRequirementWorkflow(app);
    const requirementResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "写一份内部代号材料",
        title: "内部材料",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const requirementBody = (await requirementResponse.json()) as {
      requirement: { id: string };
    };

    await configureModel(app);

    const planResponse = await app.request(
      `/api/requirements/${requirementBody.requirement.id}/${route}`,
      {
        method: "POST"
      }
    );
    const clarificationRequirement = await waitForRequirementStatus(
      app,
      requirementBody.requirement.id,
      "decomposition_failed"
    );
    const decompositionResultsBody = (await (
      await app.request("/api/decomposition-results")
    ).json()) as {
      decompositionResults: Array<{ requirementId: string }>;
    };

    expect(planResponse.status).toBe(route === "auto-loop/start" ? 200 : 202);
    expect(clarificationRequirement).toMatchObject({
      loopStatus: route === "auto-loop/start" ? "waiting_human" : "idle"
    });
    expect(clarificationRequirement.errorMessage).toContain(
      "Requirement needs clarification"
    );
    expect(clarificationRequirement.errorMessage).toContain(
      "What specific target should the material cover?"
    );
    expect(clarificationRequirement.errorMessage).toContain(
      "Who is the intended audience?"
    );
    expect(decompositionResultsBody.decompositionResults).not.toContainEqual(
      expect.objectContaining({
        requirementId: requirementBody.requirement.id
      })
    );
  });

  async function importRequirementWorkflow(app: ReturnType<typeof createApp>) {
    const workflowResponse = await app.request("/api/workflow-files/import", {
      body: JSON.stringify({
        source: `
name: Requirement split
scope: task
version: "1.1"
nodes:
  - id: split
    type: task-drafting
    exit:
      maxRetries: 1
`
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const workflowBody = (await workflowResponse.json()) as {
      workflowFile: { id: string };
    };

    return workflowBody.workflowFile;
  }

  it("keeps generated work associated with the selected Project", async () => {
    const app = createPlanningApp();
    await configureModel(app);

    const projectResponse = await app.request("/api/projects", {
      body: JSON.stringify({
        artifactStorageMode: "local-only",
        dbStrategy: "sqlite",
        name: "Autonomous Test"
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const project = (await projectResponse.json()) as { id: string };
    const workflowFile = await importRequirementWorkflow(app);

    const response = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Write a Ningbo travel guide.",
        projectId: project.id,
        title: "Ningbo guide",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const body = (await response.json()) as {
      requirement: { id: string; projectId: string; status: string };
    };
    const decompositionBody = await createDecompositionResultForRequirement(
      app,
      body.requirement.id
    );
    const generatedBody = await generateTasksFromDecompositionResult(
      app,
      decompositionBody.decompositionResult.id
    );

    expect(response.status).toBe(201);
    expect(body.requirement).toMatchObject({
      projectId: project.id,
      status: "init"
    });
    expect(decompositionBody.decompositionResult.requirementId).toBe(
      body.requirement.id
    );
    expect(decompositionBody.requirement.status).toBe("ready_to_generate_tasks");
    expect(generatedBody).toMatchObject({
      tasks: [
        {
          projectId: project.id,
          requirementId: body.requirement.id,
          status: "init"
        }
      ]
    });
  });

  it("saves a requirement and fails decomposition when the model is not configured", async () => {
    const app = createApp();
    const workflowFile = await importRequirementWorkflow(app);

    const response = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Build the minimum Requirement to decomposition result flow.",
        title: "Generate decomposition result",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const body = (await response.json()) as {
      decompositionResult: null;
      requirement: { id: string };
    };

    expect(response.status).toBe(201);
    expect(body).toMatchObject({
      decompositionResult: null,
      requirement: {
        body: "Build the minimum Requirement to decomposition result flow.",
        status: "init",
        title: "Generate decomposition result",
        workflowFileId: workflowFile.id
      }
    });

    const decompositionResponse = await app.request(
      `/api/requirements/${body.requirement.id}/decomposition-result`,
      {
        method: "POST"
      }
    );

    expect(decompositionResponse.status).toBe(400);
    await expect(decompositionResponse.json()).resolves.toMatchObject({
      decompositionResult: null,
      requirement: {
        status: "decomposition_failed"
      }
    });
  });

  it("creates an editable decomposition result for a saved requirement", async () => {
    const app = createPlanningApp();
    const workflowFile = await importRequirementWorkflow(app);
    const requirementResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Write a research report about LLM Wiki.",
        title: "LLM Wiki research report",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const requirementBody = (await requirementResponse.json()) as {
      decompositionResult: null;
      requirement: { id: string };
    };

    await configureModel(app);

    const planResponse = await app.request(
      `/api/requirements/${requirementBody.requirement.id}/decomposition-result`,
      {
        method: "POST"
      }
    );

    expect(requirementResponse.status).toBe(201);
    expect(requirementBody.decompositionResult).toBeNull();
    expect(planResponse.status).toBe(202);
    await expect(planResponse.json()).resolves.toMatchObject({
      decompositionResult: null,
      estimatedSeconds: expect.any(Number),
      requirement: {
        id: requirementBody.requirement.id,
        status: "decomposing"
      }
    });

    const planned = await waitForDecompositionResult(
      app,
      requirementBody.requirement.id
    );

    expect(planned).toMatchObject({
      decompositionResult: {
        items: [
          {
            body: "Planned from requirement: Write a research report about LLM Wiki.",
            sortOrder: 0,
            title: "Task: LLM Wiki research report"
          }
        ],
        requirementId: requirementBody.requirement.id,
        summary: "Split LLM Wiki research report into executable tasks."
      },
      requirement: {
        id: requirementBody.requirement.id,
        status: "ready_to_generate_tasks"
      }
    });
    await expect(
      (await app.request("/api/decomposition-results")).json()
    ).resolves.toMatchObject({
      decompositionResults: [
        {
          requirementId: requirementBody.requirement.id,
          summary: "Split LLM Wiki research report into executable tasks."
        }
      ]
    });
  });

  it("assigns the default executor to decomposition items and preserves user edits on generated Tasks", async () => {
    const app = createPlanningApp();
    await configureModel(app);
    const workflowFile = await importRequirementWorkflow(app);

    const projectResponse = await app.request("/api/projects", {
      body: JSON.stringify({
        defaultExecutorType: "local-cli",
        defaultLocalCliPreset: "codex",
        name: "Forge Ops"
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const projectBody = (await projectResponse.json()) as {
      id: string;
    };

    const requirementResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Ship default executor assignment.",
        projectId: projectBody.id,
        title: "Executor assignment",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const requirementBody = (await requirementResponse.json()) as {
      requirement: { id: string };
    };
    const planResponse = await app.request(
      `/api/requirements/${requirementBody.requirement.id}/decomposition-result`,
      {
        method: "POST"
      }
    );

    expect(planResponse.status).toBe(202);
    const planned = await waitForDecompositionResult(
      app,
      requirementBody.requirement.id
    );

    const updateResponse = await app.request(
      `/api/decomposition-results/${planned.decompositionResult.id}`,
      {
        body: JSON.stringify({
          summary: "Edited executor assignment",
          tasks: [
            {
              body: "Use the model API for this task.",
              executorLabel: "Model API",
              executorType: "model-api",
              title: "Model-backed task"
            }
          ]
        }),
        headers: {
          "content-type": "application/json"
        },
        method: "PATCH"
      }
    );

    expect(updateResponse.status).toBe(200);
    await expect(updateResponse.json()).resolves.toMatchObject({
      decompositionResult: {
        items: [
          {
            executorLabel: "Model API",
            executorType: "model-api",
            title: "Model-backed task"
          }
        ]
      }
    });

    const generateResponse = await app.request(
      `/api/decomposition-results/${planned.decompositionResult.id}/generate-tasks`,
      {
        method: "POST"
      }
    );

    expect(generateResponse.status).toBe(201);
    await expect(generateResponse.json()).resolves.toMatchObject({
      tasks: [
        {
          executorLabel: "Model API",
          executorType: "model-api",
          title: "Model-backed task"
        }
      ]
    });
  });

  it("soft deletes a requirement and its generated tasks", async () => {
    const app = createPlanningApp();
    await configureModel(app);
    const project = await (await app.request("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "TEST-测试项目" })
    })).json() as { id: string };
    const workflowFile = await importRequirementWorkflow(app);
    const requirementResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Create work then remove it.",
        title: "Disposable requirement",
        projectId: project.id,
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const requirementBody = (await requirementResponse.json()) as {
      requirement: { id: string };
    };
    const decompositionBody = await createDecompositionResultForRequirement(
      app,
      requirementBody.requirement.id
    );

    await generateTasksFromDecompositionResult(
      app,
      decompositionBody.decompositionResult.id
    );

    const deleteResponse = await app.request(
      `/api/requirements/${requirementBody.requirement.id}`,
      {
        method: "DELETE"
      }
    );

    expect(deleteResponse.status).toBe(204);
    await expect((await app.request("/api/requirements")).json()).resolves.toEqual({
      requirements: []
    });
    await expect((await app.request("/api/tasks")).json()).resolves.toEqual({
      tasks: []
    });

    const id = requirementBody.requirement.id;
    const trash = `/api/projects/${project.id}/requirements/trash`;
    const restore = (scope = project.id) => app.request(`/api/projects/${scope}/requirements/${id}/restore`, { method: "POST" });
    expect(await (await app.request(trash)).json()).toMatchObject({ requirements: [{ id }] });
    expect((await restore("other")).status).toBe(404);
    expect((await restore()).status).toBe(200);
    expect((await restore()).status).toBe(404);
    expect(await (await app.request(trash)).json()).toEqual({ requirements: [] });
    expect(await (await app.request("/api/tasks")).json()).toMatchObject({
      tasks: expect.arrayContaining([expect.objectContaining({ requirementId: id })])
    });
  });

  it("resets a requirement to decomposition-ready state and hides generated work", async () => {
    const app = createPlanningApp();
    await configureModel(app);
    const workflowFile = await importRequirementWorkflow(app);
    const requirementResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Create work then reset it.",
        title: "Resettable requirement",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const requirementBody = (await requirementResponse.json()) as {
      requirement: { id: string };
    };
    const decompositionBody = await createDecompositionResultForRequirement(
      app,
      requirementBody.requirement.id
    );

    await generateTasksFromDecompositionResult(
      app,
      decompositionBody.decompositionResult.id
    );

    const resetResponse = await app.request(
      `/api/requirements/${requirementBody.requirement.id}/reset`,
      {
        method: "POST"
      }
    );

    expect(resetResponse.status).toBe(200);
    await expect(resetResponse.json()).resolves.toMatchObject({
      requirement: {
        errorMessage: null,
        id: requirementBody.requirement.id,
        status: "init"
      }
    });
    await expect((await app.request("/api/tasks")).json()).resolves.toEqual({
      tasks: []
    });
    await expect(
      (await app.request("/api/decomposition-results")).json()
    ).resolves.toEqual({
      decompositionResults: []
    });

    const retriedDecompositionBody = await createDecompositionResultForRequirement(
      app,
      requirementBody.requirement.id
    );

    expect(retriedDecompositionBody.decompositionResult.id).not.toBe(
      decompositionBody.decompositionResult.id
    );
  });

  it("updates a requirement and rejects duplicate names in the same Project", async () => {
    const app = createApp();

    const projectResponse = await app.request("/api/projects", {
      body: JSON.stringify({
        artifactStorageMode: "local-only",
        dbStrategy: "sqlite",
        name: "Requirement Project"
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const project = (await projectResponse.json()) as { id: string };
    const workflowFile = await importRequirementWorkflow(app);
    const firstResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "First requirement.",
        projectId: project.id,
        title: "Original requirement",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const secondResponse = await app.request("/api/requirements", {
      body: JSON.stringify({
        body: "Second requirement.",
        projectId: project.id,
        title: "Existing requirement",
        workflowFileId: workflowFile.id
      }),
      headers: {
        "content-type": "application/json"
      },
      method: "POST"
    });
    const firstBody = (await firstResponse.json()) as {
      requirement: { id: string };
    };

    const renameResponse = await app.request(
      `/api/requirements/${firstBody.requirement.id}`,
      {
        body: JSON.stringify({
          body: "Updated requirement details.",
          title: "Renamed requirement"
        }),
        headers: {
          "content-type": "application/json"
        },
        method: "PATCH"
      }
    );
    const duplicateResponse = await app.request(
      `/api/requirements/${firstBody.requirement.id}`,
      {
        body: JSON.stringify({
          body: "Duplicate requirement details.",
          title: "Existing requirement"
        }),
        headers: {
          "content-type": "application/json"
        },
        method: "PATCH"
      }
    );

    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(201);
    expect(renameResponse.status).toBe(200);
    await expect(renameResponse.json()).resolves.toMatchObject({
      body: "Updated requirement details.",
      title: "Renamed requirement"
    });
    expect(duplicateResponse.status).toBe(409);
    await expect(duplicateResponse.json()).resolves.toMatchObject({
      error: expect.stringMatching(/already exists/i)
    });
  });

  it("executes an isolated requirement inside a dedicated integration worktree without polluting the main repo, then rebases and applies cleanly", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtemp, readFile, realpath, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const root = await realpath(await mkdtemp(join(tmpdir(), "forge-req-worktree-")));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    await writeFile(join(root, "app.ts"), "export const base = 1;\n");
    git("add", "app.ts");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "init");

    const seenWorkspaces: string[] = [];
    const app = createPlanningApp({
      requirementPlanner: async ({ workspacePath }) => {
        if (workspacePath) seenWorkspaces.push(workspacePath);
        return {
          kind: "tasks",
          summary: "Two sequential tasks sharing the requirement worktree",
          steps: ["implement"],
          items: [
            { id: "step1", title: "Create module", body: "Write feature.ts", sortOrder: 0 },
            { id: "step2", title: "Extend module", body: "Append to feature.ts", dependsOn: ["step1"], sortOrder: 1 }
          ]
        };
      },
      taskWorkflowNodeExecutor: async ({ task, workspacePath }) => {
        seenWorkspaces.push(workspacePath!);
        if (task.title === "Create module") {
          await writeFile(join(workspacePath!, "feature.ts"), "export const step1 = true;\n");
        } else {
          const prev = await readFile(join(workspacePath!, "feature.ts"), "utf8");
          expect(prev).toContain("step1 = true");
          await writeFile(join(workspacePath!, "feature.ts"), prev + "export const step2 = true;\n");
        }
        return `Finished ${task.title}`;
      },
      exitEvaluator: async () => ({ passed: true, summary: "ok", failedCriteria: [], feedback: "" }),
      verifyCommandRunner: async ({ cwd, commands }) => commands.map(command => ({
        command, durationMs: 2, exitCode: 0, passed: Boolean(cwd), stdout: "ok", stderr: ""
      }))
    });

    try {
      await configureModel(app);
      const project = await (await app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "TEST-测试项目",
          workspacePath: root,
          defaultExecutorType: "local-cli",
          defaultLocalCliPreset: "codex"
        })
      })).json();
      await app.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          taskDefaults: {
            strategy: "quick",
            isolated: true,
            commands: "pnpm test",
            models: [],
            mode: "single"
          }
        })
      });

      const createdRes = await app.request("/api/requirements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          title: "Isolated feature delivery",
          body: "Deliver feature.ts across two tasks",
          workflowMode: "dynamic",
          isolated: true
        })
      });
      expect(createdRes.status).toBe(201);
      const { requirement } = await createdRes.json();
      expect(requirement.isolated).toBe(true);

      expect((await app.request(`/api/requirements/${requirement.id}/auto-loop/start`, { method: "POST" })).status).toBe(200);

      // Wait until both tasks reach pending_acceptance
      const { vi } = await import("vitest");
      await vi.waitFor(async () => {
        const allTasks = (await (await app.request("/api/tasks")).json()).tasks as Array<{ requirementId: string; status: string }>;
        const reqTasks = allTasks.filter(t => t.requirementId === requirement.id);
        expect(reqTasks).toHaveLength(2);
        expect(reqTasks.every(t => t.status === "pending_acceptance")).toBe(true);
      }, { timeout: 15000 });

      // Main project directory was NEVER touched or polluted!
      await expect(readFile(join(root, "feature.ts"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(seenWorkspaces.length).toBeGreaterThanOrEqual(3);
      expect(seenWorkspaces.every(p => p !== root && p.includes("req-"))).toBe(true);

      // Main project directory advances independently while requirement ran
      await writeFile(join(root, "main-only.ts"), "export const mainEdit = 1;\n");

      // Rebase requirement worktree onto updated project directory and run project verifyCommands
      const rebasedRes = await app.request(`/api/requirements/${requirement.id}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "rebase" })
      });
      expect(rebasedRes.status).toBe(200);
      const rebasedBody = await rebasedRes.json();
      expect(rebasedBody.conflicts).toEqual([]);
      expect(rebasedBody.diff).toContain("+export const step1 = true;");
      expect(rebasedBody.diff).toContain("+export const step2 = true;");

      // Apply requirement worktree changes back to main project directory cleanly
      const appliedRes = await app.request(`/api/requirements/${requirement.id}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "apply", revision: rebasedBody.revision })
      });
      expect(appliedRes.status).toBe(200);
      const appliedBody = await appliedRes.json();
      expect(appliedBody.requirement.workspace.applied).toBe(true);
      expect(await readFile(join(root, "feature.ts"), "utf8")).toBe("export const step1 = true;\nexport const step2 = true;\n");
      expect(await readFile(join(root, "main-only.ts"), "utf8")).toBe("export const mainEdit = 1;\n");

      // Discard worktree
      const diffAfter = await (await app.request(`/api/requirements/${requirement.id}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "diff" })
      })).json();
      const discardRes = await app.request(`/api/requirements/${requirement.id}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "discard", revision: diffAfter.revision })
      });
      expect(discardRes.status).toBe(200);
      expect((await discardRes.json()).requirement.workspace).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);

  it("runs independent Local CLI tasks in parallel child worktrees for isolated requirements, shares .forge/collab, and merges before downstream tasks", async () => {
    const { execFileSync } = await import("node:child_process");
    const { existsSync } = await import("node:fs");
    const { mkdtemp, readFile, realpath, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const root = await realpath(await mkdtemp(join(tmpdir(), "forge-req-parallel-")));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    await writeFile(join(root, "base.ts"), "export const base = 1;\n");
    git("add", "base.ts");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "init");

    let activeParallel = 0;
    let peakParallel = 0;
    let releaseBarrier!: () => void;
    const bothStarted = new Promise<void>(resolve => { releaseBarrier = resolve; });
    const childWorktrees = new Set<string>();

    const app = createPlanningApp({
      requirementPlanner: async () => ({
        kind: "tasks",
        summary: "Parallel API and Web tasks followed by downstream integration",
        steps: ["implement"],
        items: [
          { id: "api", title: "Build API", body: "Write api.ts", writes: ["api.ts"], sortOrder: 0 },
          { id: "web", title: "Build Web", body: "Write web.ts", writes: ["web.ts"], sortOrder: 1 },
          { id: "integrate", title: "Integrate", body: "Combine api.ts and web.ts into index.ts", dependsOn: ["api", "web"], sortOrder: 2 }
        ]
      }),
      taskWorkflowNodeExecutor: async ({ task, workspacePath }) => {
        if (task.title === "Build API" || task.title === "Build Web") {
          childWorktrees.add(workspacePath!);
          activeParallel += 1;
          peakParallel = Math.max(peakParallel, activeParallel);
          if (task.title === "Build API") {
            await writeFile(join(workspacePath!, ".forge/collab/contracts.md"), "export const API_V = 2;\n");
          }
          if (peakParallel >= 2) releaseBarrier();
          await bothStarted;
          if (task.title === "Build API") {
            await writeFile(join(workspacePath!, "api.ts"), "export const api = 2;\n");
          } else {
            const contract = await readFile(join(workspacePath!, ".forge/collab/contracts.md"), "utf8");
            expect(contract).toContain("API_V");
            await writeFile(join(workspacePath!, "web.ts"), "export const web = 2;\n");
          }
          activeParallel -= 1;
          return `Finished ${task.title}`;
        }
        // Downstream task sees both merged outputs in the requirement integration worktree.
        const apiContent = await readFile(join(workspacePath!, "api.ts"), "utf8");
        const webContent = await readFile(join(workspacePath!, "web.ts"), "utf8");
        expect(apiContent).toContain("api = 2");
        expect(webContent).toContain("web = 2");
        await writeFile(join(workspacePath!, "index.ts"), apiContent + webContent);
        return "Integrated";
      },
      exitEvaluator: async () => ({ passed: true, summary: "ok", failedCriteria: [], feedback: "" }),
      verifyCommandRunner: async ({ commands }) => commands.map(command => ({
        command, durationMs: 1, exitCode: 0, passed: true, stdout: "ok", stderr: ""
      }))
    });

    try {
      await configureModel(app);
      const project = await (await app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "TEST-parallel-req",
          workspacePath: root,
          defaultExecutorType: "local-cli",
          defaultLocalCliPreset: "codex"
        })
      })).json();

      const createdRes = await app.request("/api/requirements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          title: "Parallel requirement",
          body: "Build api and web in parallel then integrate",
          workflowMode: "dynamic",
          isolated: true
        })
      });
      expect(createdRes.status).toBe(201);
      const { requirement } = await createdRes.json();

      expect((await app.request(`/api/requirements/${requirement.id}/auto-loop/start`, { method: "POST" })).status).toBe(200);

      const { vi } = await import("vitest");
      await vi.waitFor(async () => {
        const allTasks = (await (await app.request("/api/tasks")).json()).tasks as Array<{ requirementId: string; status: string }>;
        const reqTasks = allTasks.filter(t => t.requirementId === requirement.id);
        expect(reqTasks).toHaveLength(3);
        expect(reqTasks.every(t => t.status === "pending_acceptance")).toBe(true);
      }, { timeout: 15000 });

      expect(peakParallel).toBe(2);
      expect(childWorktrees.size).toBe(2);
      expect([...childWorktrees].some(path => existsSync(path))).toBe(false);

      const diffRes = await app.request(`/api/requirements/${requirement.id}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "diff" })
      });
      const diffBody = await diffRes.json();
      expect(diffBody.diff).not.toContain(".forge/collab");

      const applyRes = await app.request(`/api/requirements/${requirement.id}/workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "apply", revision: diffBody.revision })
      });
      expect(applyRes.status).toBe(200);
      expect(await readFile(join(root, "index.ts"), "utf8")).toBe("export const api = 2;\nexport const web = 2;\n");
      expect(existsSync(join(root, ".forge", "collab"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);

  it("halts with waiting_human without corrupting requirement worktree when parallel tasks conflict on the same file", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtemp, readFile, realpath, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const root = await realpath(await mkdtemp(join(tmpdir(), "forge-req-conflict-")));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    await writeFile(join(root, "shared.ts"), "export const mode = 'base';\n");
    git("add", "shared.ts");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "init");

    let arrived = 0;
    let releaseBoth!: () => void;
    const barrier = new Promise<void>(resolve => { releaseBoth = resolve; });

    const app = createPlanningApp({
      requirementPlanner: async () => ({
        kind: "tasks",
        summary: "Two parallel tasks unexpectedly editing the same file",
        steps: ["implement"],
        items: [
          { id: "t1", title: "Task One", body: "Do first change", sortOrder: 0 },
          { id: "t2", title: "Task Two", body: "Do second change", sortOrder: 1 }
        ]
      }),
      taskWorkflowNodeExecutor: async ({ task, workspacePath }) => {
        arrived += 1;
        if (arrived >= 2) releaseBoth();
        await barrier;
        const val = task.title === "Task One" ? "one" : "two";
        await writeFile(join(workspacePath!, "shared.ts"), `export const mode = '${val}';\n`);
        return `Done ${val}`;
      },
      exitEvaluator: async () => ({ passed: true, summary: "ok", failedCriteria: [], feedback: "" })
    });

    try {
      await configureModel(app);
      const project = await (await app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "TEST-conflict-req",
          workspacePath: root,
          defaultExecutorType: "local-cli",
          defaultLocalCliPreset: "codex"
        })
      })).json();

      const createdRes = await app.request("/api/requirements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          title: "Conflict requirement",
          body: "Parallel edits causing conflict",
          workflowMode: "dynamic",
          isolated: true
        })
      });
      const { requirement } = await createdRes.json();
      expect((await app.request(`/api/requirements/${requirement.id}/auto-loop/start`, { method: "POST" })).status).toBe(200);

      const { vi } = await import("vitest");
      await vi.waitFor(async () => {
        const allReqs = (await (await app.request("/api/requirements")).json()).requirements as Array<{ id: string; loopStatus: string }>;
        const currentReq = allReqs.find(r => r.id === requirement.id);
        const allTasks = (await (await app.request("/api/tasks")).json()).tasks as Array<{ id: string; requirementId: string; status: string }>;
        const reqTasks = allTasks.filter(t => t.requirementId === requirement.id);
        const failedTask = reqTasks.find(t => t.status === "failed");
        const failedRuns = failedTask ? (await (await app.request(`/api/tasks/${failedTask.id}/workflow-runs`)).json()).workflowRuns : [];
        expect(currentReq?.loopStatus).toBe("waiting_human");
        expect(reqTasks.map(t => t.status).sort()).toEqual(["failed", "pending_acceptance"]);
        expect(failedRuns[0]?.nodeRuns?.[0]?.errorMessage).toContain("shared.ts");
      }, { timeout: 15000 });

      // Main repo remains completely untouched.
      expect(await readFile(join(root, "shared.ts"), "utf8")).toBe("export const mode = 'base';\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
});
