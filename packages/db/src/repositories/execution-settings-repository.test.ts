import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createInMemoryExecutionSettingsRepository } from "../index.js";
import { createExecutionSettingsRepository } from "./execution-settings-repository.js";
import { createTaskRepository } from "./task-repository.js";
import { createProjectRepository } from "./project-repository.js";
import { createWorkflowRunRepository } from "./workflow-run-repository.js";
import { createAutomationRepository } from "./automation-repository.js";
import { migrateNormalizedLocalCliConfigs } from "../migrations/sqlite.js";

describe("ExecutionSettingsRepository", () => {
  it("persists model and local execution settings", async () => {
    const repository = createInMemoryExecutionSettingsRepository();

    const defaults = await repository.getExecutionSettings();

    expect(defaults).toMatchObject({
      defaultExecutorType: "model-api",
      id: "default",
      modelApiKey: "",
      modelBaseUrl: "https://api.openai.com/v1",
      modelName: "gpt-4.1-mini",
      modelProvider: "openai-compatible"
    });

    const updated = await repository.updateExecutionSettings({
      defaultExecutorType: "local-cli",
      defaultLocalCliPreset: "codex",
      modelApiKey: "secret-key",
      modelBaseUrl: "https://models.example/v1",
      modelName: "planner-model"
    });

    expect(updated).toMatchObject({
      defaultExecutorType: "local-cli",
      defaultLocalCliPreset: "codex",
      modelApiKey: "secret-key",
      modelBaseUrl: "https://models.example/v1",
      modelName: "planner-model"
    });
    await expect(repository.getExecutionSettings()).resolves.toEqual(updated);
  });

  it("clears a stored model API key when the provider endpoint changes", async () => {
    const repository = createInMemoryExecutionSettingsRepository();

    await repository.updateExecutionSettings({
      modelApiKey: "secret-key",
      modelBaseUrl: "https://models.example/v1"
    });
    const updated = await repository.updateExecutionSettings({
      modelApiKey: "",
      modelBaseUrl: "https://attacker.example/v1"
    });

    expect(updated).toMatchObject({
      modelApiKey: "",
      modelBaseUrl: "https://attacker.example/v1"
    });
  });

  it("enforces one config per built-in local CLI preset while storing structured effort", async () => {
    const repository = createInMemoryExecutionSettingsRepository();

    const first = await repository.createModelConfig({
      kind: "local-cli",
      tier: "fast",
      localCliPreset: "trae",
      name: "TRAE CLI"
    });
    expect(first.modelConfig).toMatchObject({
      kind: "local-cli",
      localCliPreset: "trae",
      name: "TRAE CLI"
    });

    const upserted = await repository.createModelConfig({
      kind: "local-cli",
      localCliExtraArgs: "-c model_reasoning_effort=high --verbose",
      localCliModel: "gpt-6.2-sol",
      localCliPreset: "trae",
      name: "TRAE CLI · high"
    });

    expect(upserted.executionSettings.modelConfigs).toHaveLength(1);
    expect(upserted.modelConfig).toMatchObject({
      id: first.modelConfig.id,
      tier: "fast",
      effort: "high",
      localCliExtraArgs: "--verbose",
      localCliModel: "gpt-6.2-sol",
      localCliPreset: "trae",
      name: "TRAE CLI"
    });

    const cleared = await repository.updateModelConfig({
      id: first.modelConfig.id,
      effort: null
    });
    expect(cleared.modelConfig.effort).toBeUndefined();
    expect(cleared.modelConfig.tier).toBe("fast");
    await repository.updateModelConfig({ id: first.modelConfig.id, tier: null });
    expect((await repository.getExecutionSettings()).modelConfigs[0]?.tier).toBeUndefined();

    const codex = await repository.createModelConfig({
      kind: "local-cli",
      localCliPreset: "codex",
      name: "Codex CLI"
    });
    await expect(
      repository.updateModelConfig({
        id: codex.modelConfig.id,
        localCliPreset: "trae"
      })
    ).rejects.toThrow(/already configured/);
  });

  it("migrates legacy duplicate effort CLI configs across tasks, projects, automations, and runs idempotently", async () => {
    const sqlite = new Database(":memory:");
    try {
      const settingsRepo = createExecutionSettingsRepository(sqlite);
      const taskRepo = createTaskRepository(sqlite);
      const projectRepo = createProjectRepository(sqlite);
      const runRepo = createWorkflowRunRepository(sqlite);
      const autoRepo = createAutomationRepository(sqlite);

      await settingsRepo.getExecutionSettings();
      const project = await projectRepo.createProject({ name: "TEST-Migration" });

      // Simulate legacy duplicate TRAE CLI configs stored before normalization
      const legacyConfigs = [
        {
          id: "mc_codex",
          kind: "local-cli",
          name: "Codex CLI",
          localCliPreset: "codex",
          localCliExtraArgs: "",
          localCliModel: "",
          localCliPermissionMode: "auto-approve",
          createdAt: "2026-12-20T00:00:00.000Z",
          updatedAt: "2026-12-20T00:00:00.000Z"
        },
        {
          id: "mc_trae_base",
          kind: "local-cli",
          name: "TRAE CLI",
          localCliPreset: "trae",
          localCliExtraArgs: "",
          localCliModel: "",
          localCliPermissionMode: "auto-approve",
          createdAt: "2026-12-21T00:00:00.000Z",
          updatedAt: "2026-12-21T00:00:00.000Z"
        },
        {
          id: "mc_trae_high",
          kind: "local-cli",
          name: "TRAE CLI · high",
          localCliPreset: "trae",
          localCliExtraArgs: "-c model_reasoning_effort=high",
          localCliModel: "gpt-6.2-sol",
          localCliPermissionMode: "auto-approve",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z"
        },
        {
          id: "mc_trae_med",
          kind: "local-cli",
          name: "TRAE CLI · medium",
          localCliPreset: "trae",
          localCliExtraArgs: "-c model_reasoning_effort=medium",
          localCliModel: "gpt-6.2-sol",
          localCliPermissionMode: "auto-approve",
          createdAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:00.000Z"
        }
      ];
      sqlite
        .prepare("UPDATE execution_settings SET model_configs_json = ?, default_model_config_id = ? WHERE id = 'default'")
        .run(JSON.stringify(legacyConfigs), "mc_codex");

      await projectRepo.updateProject({
        id: project.id,
        taskDefaults: {
          strategy: "quick",
          isolated: true,
          commands: "",
          mode: "sequential",
          models: ["model-config:mc_trae_high", "model-config:mc_trae_med"],
          collaborators: [
            {
              id: "model-config:mc_trae_high",
              modelConfigId: "mc_trae_high",
              executorType: "local-cli",
              localCliPreset: "trae",
              label: "TRAE CLI · high"
            },
            {
              id: "model-config:mc_trae_med",
              modelConfigId: "mc_trae_med",
              executorType: "local-cli",
              localCliPreset: "trae",
              label: "TRAE CLI · medium"
            }
          ]
        }
      });

      const task = await taskRepo.createDirectTask({
        projectId: project.id,
        title: "Test task",
        body: "Body",
        executorType: "local-cli",
        localCliPreset: "trae",
        executorLabel: "Local CLI · TRAE CLI · high",
        collaborationMode: "single",
        collaborators: [
          {
            id: "model-config:mc_trae_high",
            modelConfigId: "mc_trae_high",
            executorType: "local-cli",
            localCliPreset: "trae",
            label: "TRAE CLI · high"
          }
        ]
      });

      autoRepo.save({
        id: "auto_1",
        projectId: project.id,
        enabled: true,
        nextAt: "2026-12-29T00:00:00.000Z",
        config: {
          name: "Nightly",
          goal: "Check repo",
          intervalMinutes: 60,
          modelConfigId: "mc_trae_med",
          executorType: "local-cli",
          localCliPreset: "trae",
          mode: "report",
          notify: "always"
        }
      });

      const { workflowRun } = await runRepo.createWorkflowRunWithNodes({
        taskId: task.id,
        workflowFileId: "direct-task",
        executorAssignments: {
          execute: {
            executorType: "local-cli",
            localCliPreset: "trae",
            modelConfigId: "mc_trae_high",
            executorLabel: "Local CLI · TRAE CLI · high"
          }
        },
        nodes: [{ nodeId: "execute", dependsOn: [], sortOrder: 0, status: "queued" }]
      });

      // Run migration twice to verify both upgrade and idempotency
      migrateNormalizedLocalCliConfigs(sqlite);
      const snapshotAfterFirst = sqlite
        .prepare("SELECT model_configs_json FROM execution_settings WHERE id = 'default'")
        .pluck()
        .get();
      migrateNormalizedLocalCliConfigs(sqlite);
      const snapshotAfterSecond = sqlite
        .prepare("SELECT model_configs_json FROM execution_settings WHERE id = 'default'")
        .pluck()
        .get();
      expect(snapshotAfterSecond).toBe(snapshotAfterFirst);

      const migratedSettings = await settingsRepo.getExecutionSettings();
      expect(migratedSettings.modelConfigs).toHaveLength(2);
      expect(migratedSettings.modelConfigs.map((c) => [c.id, c.name, c.localCliModel, c.localCliExtraArgs])).toEqual([
        ["mc_codex", "Codex CLI", "", ""],
        ["mc_trae_base", "TRAE CLI", "gpt-6.2-sol", ""]
      ]);

      const migratedTask = await taskRepo.getTask(task.id);
      expect(migratedTask?.executorLabel).toBe("Local CLI · TRAE CLI");
      expect(migratedTask?.collaborators).toEqual([
        expect.objectContaining({
          id: "model-config:mc_trae_base",
          modelConfigId: "mc_trae_base",
          label: "TRAE CLI",
          effort: "high",
          model: "gpt-6.2-sol"
        })
      ]);

      const [migratedProject] = await projectRepo.listProjects();
      expect(migratedProject?.taskDefaults?.models).toEqual(["model-config:mc_trae_base"]);
      expect(migratedProject?.taskDefaults?.collaborators).toEqual([
        expect.objectContaining({
          id: "model-config:mc_trae_base",
          modelConfigId: "mc_trae_base",
          effort: "high",
          model: "gpt-6.2-sol"
        }),
        expect.objectContaining({
          id: "model-config:mc_trae_base:2",
          modelConfigId: "mc_trae_base",
          effort: "medium",
          model: "gpt-6.2-sol"
        })
      ]);

      const [migratedAuto] = autoRepo.list(project.id);
      expect(migratedAuto?.config).toMatchObject({
        modelConfigId: "mc_trae_base",
        effort: "medium",
        model: "gpt-6.2-sol"
      });

      const migratedRun = await runRepo.getWorkflowRun(workflowRun.id);
      expect(migratedRun!.executorAssignments).toEqual({
        execute: expect.objectContaining({
          modelConfigId: "mc_trae_base",
          executorLabel: "Local CLI · TRAE CLI",
          effort: "high",
          model: "gpt-6.2-sol"
        })
      });
    } finally {
      sqlite.close();
    }
  });

  it("defaults long-running CLI timeouts to 1800s/14400s and migrates legacy defaults once without overriding custom choices", async () => {
    const freshSqlite = new Database(":memory:");
    try {
      const freshRepo = createExecutionSettingsRepository(freshSqlite);
      const fresh = await freshRepo.getExecutionSettings();
      expect(fresh.nodeTimeoutSeconds).toBe(1800);
      expect(fresh.maxWorkflowDurationSeconds).toBe(14400);
    } finally {
      freshSqlite.close();
    }

    const legacySqlite = new Database(":memory:");
    try {
      // Simulate an older DB before long_running_timeout_defaults_v1 existed
      const initialRepo = createExecutionSettingsRepository(legacySqlite);
      await initialRepo.getExecutionSettings();
      legacySqlite
        .prepare("UPDATE execution_settings SET node_timeout_seconds = 600, max_workflow_duration_seconds = 3600 WHERE id = 'default'")
        .run();
      legacySqlite
        .prepare("DELETE FROM schema_migrations WHERE id = 'long_running_timeout_defaults_v1'")
        .run();

      // Re-opening applies the one-time upgrade from legacy defaults
      const upgradedRepo = createExecutionSettingsRepository(legacySqlite);
      const upgraded = await upgradedRepo.getExecutionSettings();
      expect(upgraded.nodeTimeoutSeconds).toBe(1800);
      expect(upgraded.maxWorkflowDurationSeconds).toBe(14400);

      // If the user explicitly sets 600/3600 afterwards, a second re-open must NOT overwrite it
      await upgradedRepo.updateExecutionSettings({
        nodeTimeoutSeconds: 600,
        maxWorkflowDurationSeconds: 3600
      });
      const reopenedRepo = createExecutionSettingsRepository(legacySqlite);
      const reopened = await reopenedRepo.getExecutionSettings();
      expect(reopened.nodeTimeoutSeconds).toBe(600);
      expect(reopened.maxWorkflowDurationSeconds).toBe(3600);
    } finally {
      legacySqlite.close();
    }
  });
});
