import type Database from "better-sqlite3";
import type { ModelConfig } from "../contracts.js";
import {
  normalizeModelConfigs,
  type MergedModelConfigRef
} from "../local-cli-normalization.js";
import { nextProjectShortId, taskNumberAllocator } from "../short-ids.js";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

export function initializeSqliteSchema(db: BetterSQLite3Database, sqlite: Database.Database) {
  db.run(`CREATE TABLE IF NOT EXISTS delivery_decisions (
    id TEXT PRIMARY KEY NOT NULL, requirement_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
    accepted_at TEXT NOT NULL, automatic INTEGER NOT NULL, versions TEXT NOT NULL
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS automation_sequences (
    kind TEXT PRIMARY KEY NOT NULL, last_id INTEGER NOT NULL
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS automations (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, config TEXT NOT NULL,
    enabled INTEGER NOT NULL, next_at TEXT NOT NULL
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS automation_runs (
    id TEXT PRIMARY KEY NOT NULL, automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
    unread INTEGER NOT NULL, result TEXT NOT NULL
  )`);
  db.run("CREATE UNIQUE INDEX IF NOT EXISTS automation_running ON automation_runs(automation_id) WHERE status = 'running'");
  db.run("CREATE INDEX IF NOT EXISTS automation_history ON automation_runs(automation_id, started_at)");
  db.run(`CREATE TABLE IF NOT EXISTS automation_findings (
    automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    finding_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    title TEXT NOT NULL,
    action TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    seen_count INTEGER NOT NULL DEFAULT 1,
    snoozed_until TEXT,
    linked_task_id TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (automation_id, finding_key)
  )`);
  db.run(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      artifact_storage_mode TEXT NOT NULL,
      db_strategy TEXT NOT NULL,
      default_executor_type TEXT NOT NULL DEFAULT 'model-api',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  ensureSqliteColumn(
    db,
    "projects",
    "default_executor_type",
    "TEXT NOT NULL DEFAULT 'model-api'"
  );
  db.run(`CREATE TRIGGER IF NOT EXISTS delete_project_automations AFTER DELETE ON projects
    BEGIN DELETE FROM automations WHERE project_id = OLD.id; END`);
  ensureSqliteColumn(db, "projects", "default_local_cli_preset", "TEXT");
  ensureSqliteColumn(db, "projects", "workspace_path", "TEXT");
  ensureSqliteColumn(db, "projects", "memories", "TEXT");
  ensureSqliteColumn(db, "projects", "task_defaults", "TEXT");
  ensureSqliteColumn(db, "projects", "autonomy_mode", "TEXT NOT NULL DEFAULT 'manual'");
  db.run(`
    CREATE TABLE IF NOT EXISTS workflow_files (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      node_count INTEGER NOT NULL,
      definition TEXT NOT NULL DEFAULT '{}',
      template_type TEXT NOT NULL DEFAULT 'custom',
      created_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      name TEXT NOT NULL,
      ref TEXT NOT NULL,
      description TEXT NOT NULL,
      body TEXT NOT NULL,
      files TEXT NOT NULL DEFAULT '[]',
      source_url TEXT,
      storage_path TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  ensureSqliteColumn(db, "skills", "files", "TEXT NOT NULL DEFAULT '[]'");
  ensureSqliteColumn(db, "skills", "source_url", "TEXT");
  ensureSqliteColumn(db, "skills", "storage_path", "TEXT NOT NULL DEFAULT ''");
  db.run(`
    CREATE TABLE IF NOT EXISTS extension_registrations (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(
    "CREATE INDEX IF NOT EXISTS extension_registrations_by_project ON extension_registrations(project_id, kind, created_at)"
  );
  db.run(`
    CREATE TABLE IF NOT EXISTS execution_settings (
      id TEXT PRIMARY KEY NOT NULL,
      default_executor_type TEXT NOT NULL DEFAULT 'model-api',
      model_provider TEXT NOT NULL,
      model_base_url TEXT NOT NULL,
      model_name TEXT NOT NULL,
      model_api_key TEXT NOT NULL,
      agent_proxy_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS requirements (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      workflow_file_id TEXT NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS decomposition_results (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      requirement_id TEXT NOT NULL UNIQUE,
      summary TEXT NOT NULL,
      items TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS task_images (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      media_type TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      requirement_id TEXT NOT NULL,
      source_item_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      depends_on TEXT NOT NULL DEFAULT '[]',
      order_only TEXT NOT NULL DEFAULT '[]',
      executor_type TEXT NOT NULL DEFAULT 'model-api',
      executor_label TEXT NOT NULL DEFAULT 'Model API',
      status TEXT NOT NULL,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY NOT NULL,
      task_id TEXT NOT NULL,
      workflow_file_id TEXT NOT NULL,
      executor_assignments TEXT NOT NULL DEFAULT '{}',
      direct_plan TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  ensureSqliteColumn(db, "workflow_runs", "direct_plan", "TEXT");
  ensureSqliteColumn(
    db,
    "workflow_runs",
    "executor_assignments",
    "TEXT NOT NULL DEFAULT '{}'"
  );
  db.run(`
    CREATE TABLE IF NOT EXISTS node_runs (
      id TEXT PRIMARY KEY NOT NULL,
      workflow_run_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      depends_on TEXT NOT NULL,
      status TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      output TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  ensureSqliteColumn(db, "node_runs", "output", "TEXT");
  ensureSqliteColumn(db, "node_runs", "error_message", "TEXT");
  ensureSqliteColumn(db, "node_runs", "attempt_count", "INTEGER NOT NULL DEFAULT 0");
  ensureSqliteColumn(db, "node_runs", "verification_output", "TEXT");
  ensureSqliteColumn(db, "node_runs", "review_feedback", "TEXT");
  ensureSqliteColumn(db, "node_runs", "started_at", "TEXT");
  ensureSqliteColumn(db, "node_runs", "finished_at", "TEXT");
  ensureSqliteColumn(db, "node_runs", "trace_json", "TEXT");
  ensureSqliteColumn(db, "node_runs", "session_id", "TEXT");
  ensureSqliteColumn(
    db,
    "execution_settings",
    "default_executor_type",
    "TEXT NOT NULL DEFAULT 'model-api'"
  );
  ensureSqliteColumn(
    db,
    "tasks",
    "executor_type",
    "TEXT NOT NULL DEFAULT 'model-api'"
  );
  ensureSqliteColumn(
    db,
    "tasks",
    "executor_label",
    "TEXT NOT NULL DEFAULT 'Model API'"
  );
  ensureSqliteColumn(db, "tasks", "collaboration_mode", "TEXT NOT NULL DEFAULT 'single'");
  ensureSqliteColumn(db, "tasks", "collaborators_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureSqliteColumn(db, "workflow_files", "template_type", "TEXT NOT NULL DEFAULT 'custom'");
  dropLegacyWorkflowFileScopeColumn(sqlite);
  ensureSqliteColumn(db, "workflow_files", "project_id", "TEXT");
  ensureSqliteColumn(db, "requirements", "workflow_mode", "TEXT");
  ensureSqliteColumn(db, "requirements", "model_config_id", "TEXT");
  ensureSqliteColumn(db, "requirements", "workspace_json", "TEXT");
  ensureSqliteColumn(db, "requirements", "project_id", "TEXT");
  ensureSqliteColumn(db, "tasks", "project_id", "TEXT");
  ensureSqliteColumn(db, "tasks", "source_item_id", "TEXT NOT NULL DEFAULT ''");
  ensureSqliteColumn(db, "tasks", "depends_on", "TEXT NOT NULL DEFAULT '[]'");
  ensureSqliteColumn(db, "tasks", "order_only", "TEXT NOT NULL DEFAULT '[]'");
  ensureSqliteColumn(db, "requirements", "deleted_at", "TEXT");
  ensureSqliteColumn(db, "requirements", "auto_loop", "INTEGER NOT NULL DEFAULT 0");
  ensureSqliteColumn(db, "requirements", "loop_status", "TEXT NOT NULL DEFAULT 'idle'");
  ensureSqliteColumn(db, "requirements", "trigger_source", "TEXT");
  ensureSqliteColumn(db, "requirements", "external_ref", "TEXT");
  ensureSqliteColumn(db, "tasks", "deleted_at", "TEXT");
  ensureSqliteColumn(db, "tasks", "local_cli_preset", "TEXT");
  ensureSqliteColumn(db, "tasks", "execution_json", "TEXT");
  ensureSqliteColumn(db, "tasks", "verify_commands", "TEXT NOT NULL DEFAULT '[]'");
  ensureSqliteColumn(db, "tasks", "mode", "TEXT NOT NULL DEFAULT 'workflow'");
  migrateShortIds(db, sqlite);
  ensureSqliteColumn(
    db,
    "execution_settings",
    "default_local_cli_preset",
    "TEXT NOT NULL DEFAULT ''"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "local_cli_command_override",
    "TEXT NOT NULL DEFAULT ''"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "local_cli_extra_args",
    "TEXT NOT NULL DEFAULT ''"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "local_cli_model",
    "TEXT NOT NULL DEFAULT ''"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "local_cli_permission_mode",
    "TEXT NOT NULL DEFAULT 'auto-approve'"
  );
  ensureSqliteColumn(db, "execution_settings", "dynamic_strategy", "INTEGER NOT NULL DEFAULT 0");
  ensureSqliteColumn(
    db,
    "execution_settings",
    "node_timeout_seconds",
    "INTEGER NOT NULL DEFAULT 1800"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "max_workflow_duration_seconds",
    "INTEGER NOT NULL DEFAULT 14400"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "model_configs_json",
    "TEXT NOT NULL DEFAULT ''"
  );
  ensureSqliteColumn(
    db,
    "execution_settings",
    "default_model_config_id",
    "TEXT NOT NULL DEFAULT ''"
  );
  migrateNormalizedLocalCliConfigs(sqlite);
  migrateLegacyTimeoutDefaults(sqlite);
  db.run(`
    CREATE TABLE IF NOT EXISTS project_triggers (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      secret TEXT NOT NULL,
      cron_expression TEXT,
      workflow_file_id TEXT NOT NULL,
      requirement_title_template TEXT NOT NULL,
      requirement_body_template TEXT NOT NULL,
      auto_loop INTEGER NOT NULL DEFAULT 1,
      last_triggered_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS project_publishers (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      events TEXT NOT NULL DEFAULT '[]',
      config TEXT NOT NULL DEFAULT '{}',
      last_published_at TEXT,
      last_result TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.run("CREATE INDEX IF NOT EXISTS requirements_by_project ON requirements(project_id, created_at) WHERE deleted_at IS NULL");
  db.run("CREATE INDEX IF NOT EXISTS tasks_by_project ON tasks(project_id, created_at) WHERE deleted_at IS NULL");
  db.run("CREATE INDEX IF NOT EXISTS tasks_by_requirement ON tasks(requirement_id) WHERE deleted_at IS NULL");
  // Older databases may contain duplicates. Preserve them but reject new ones.
  db.run(`
    CREATE TRIGGER IF NOT EXISTS prevent_duplicate_generated_task
    BEFORE INSERT ON tasks
    WHEN NEW.deleted_at IS NULL AND NEW.source_item_id != '' AND EXISTS (
      SELECT 1 FROM tasks WHERE requirement_id = NEW.requirement_id
        AND source_item_id = NEW.source_item_id AND deleted_at IS NULL
    )
    BEGIN
      SELECT RAISE(ABORT, 'Duplicate active task for decomposition item');
    END
  `);
  db.run("CREATE INDEX IF NOT EXISTS runs_by_task ON workflow_runs(task_id, created_at)");
  db.run("CREATE INDEX IF NOT EXISTS runs_by_status ON workflow_runs(task_id, status, created_at)");
  db.run("CREATE INDEX IF NOT EXISTS nodes_by_run ON node_runs(workflow_run_id, sort_order)");
  migratePartialAutomationTasks(sqlite);
}

export function migratePartialAutomationTasks(sqlite: Database.Database) {
  sqlite.transaction(() => {
    const candidates = sqlite.prepare(`
      SELECT
        t.id AS task_id,
        w.id AS workflow_run_id,
        n.id AS node_run_id
      FROM tasks t
      JOIN workflow_runs w ON w.id = (
        SELECT w2.id
        FROM workflow_runs w2
        WHERE w2.task_id = t.id
        ORDER BY w2.created_at DESC, w2.rowid DESC
        LIMIT 1
      )
      JOIN node_runs n ON n.workflow_run_id = w.id
      WHERE t.mode = 'direct'
        AND t.status = 'failed'
        AND w.workflow_file_id = 'direct-task'
        AND w.status = 'failed'
        AND n.node_id = 'execute'
        AND n.status = 'failed'
        AND n.output LIKE ?
        AND (SELECT COUNT(*) FROM node_runs n2 WHERE n2.workflow_run_id = w.id) = 1
    `).all("## %\n\nAutomation status: partial\n\n%") as Array<{
      task_id: string;
      workflow_run_id: string;
      node_run_id: string;
    }>;

    if (candidates.length === 0) return;

    const updateNode = sqlite.prepare(
      "UPDATE node_runs SET status = 'succeeded', error_message = NULL WHERE id = ?"
    );
    const updateRun = sqlite.prepare(
      "UPDATE workflow_runs SET status = 'succeeded' WHERE id = ?"
    );
    const updateTask = sqlite.prepare(
      "UPDATE tasks SET status = 'pending_acceptance' WHERE id = ?"
    );
    for (const row of candidates) {
      updateNode.run(row.node_run_id);
      updateRun.run(row.workflow_run_id);
      updateTask.run(row.task_id);
    }
  }).immediate();
}

export function migrateAutomationPermissions(db: BetterSQLite3Database) {
  db.run(`UPDATE automations SET config = json_remove(config, '$.requiredCapabilities')
    WHERE json_valid(config) AND json_type(config, '$.requiredCapabilities') IS NOT NULL`);
}

export function migrateShortIds(db: BetterSQLite3Database, sqlite: Database.Database) {
  sqlite.transaction(() => {
    ensureSqliteColumn(db, "projects", "short_id", "TEXT");
    ensureSqliteColumn(db, "tasks", "task_number", "INTEGER");
    db.run("CREATE UNIQUE INDEX IF NOT EXISTS projects_short_id ON projects(short_id)");
    db.run("CREATE UNIQUE INDEX IF NOT EXISTS tasks_number ON tasks(task_number)");
    const projects = sqlite.prepare("SELECT id FROM projects WHERE short_id IS NULL").pluck().all();
    const setProject = sqlite.prepare("UPDATE projects SET short_id = ? WHERE id = ?");
    for (const id of projects) setProject.run(nextProjectShortId(sqlite), id);

    const tasks = sqlite.prepare(
      "SELECT id, created_at FROM tasks WHERE task_number IS NULL ORDER BY created_at, rowid"
    ).all() as { id: string; created_at: string }[];
    const allocate = taskNumberAllocator(sqlite);
    const setTask = sqlite.prepare("UPDATE tasks SET task_number = ? WHERE id = ?");
    for (const task of tasks) setTask.run(allocate(task.created_at), task.id);
  }).immediate();
}

function remapCollaboratorsList(
  rawList: unknown,
  mergedByOldId: Map<string, MergedModelConfigRef>
): { list: Record<string, unknown>[]; changed: boolean } {
  if (!Array.isArray(rawList)) {
    return { list: [], changed: false };
  }
  let changed = false;
  const usedIds = new Set<string>();
  const nextList = rawList.map((entry) => {
    if (!entry || typeof entry !== "object") return entry as Record<string, unknown>;
    const item = { ...(entry as Record<string, unknown>) };
    const rawConfigId =
      typeof item.modelConfigId === "string"
        ? item.modelConfigId
        : typeof item.id === "string" && item.id.startsWith("model-config:")
          ? item.id.slice("model-config:".length).split(":")[0] ?? ""
          : "";
    const merged = rawConfigId ? mergedByOldId.get(rawConfigId) : undefined;
    if (merged) {
      changed = true;
      item.modelConfigId = merged.targetId;
      item.label = merged.label;
      if (!item.effort && merged.effort) {
        item.effort = merged.effort;
      }
      if ((!item.model || (typeof item.model === "string" && !item.model.trim())) && merged.model) {
        item.model = merged.model;
      }
      const baseId = `model-config:${merged.targetId}`;
      let nextId = baseId;
      for (let suffix = 2; usedIds.has(nextId); suffix += 1) {
        nextId = `${baseId}:${suffix}`;
      }
      item.id = nextId;
      usedIds.add(nextId);
      return item;
    }
    if (typeof item.id === "string") {
      let nextId = item.id;
      if (usedIds.has(nextId)) {
        const base = nextId.replace(/:\d+$/, "");
        for (let suffix = 2; usedIds.has(nextId); suffix += 1) {
          nextId = `${base}:${suffix}`;
        }
        item.id = nextId;
        changed = true;
      }
      usedIds.add(nextId);
    }
    return item;
  });
  return { list: nextList, changed };
}

export function migrateNormalizedLocalCliConfigs(sqlite: Database.Database) {
  sqlite.transaction(() => {
    const row = sqlite
      .prepare(
        "SELECT id, default_model_config_id, model_configs_json, created_at, updated_at FROM execution_settings WHERE id = 'default'"
      )
      .get() as
      | {
          id: string;
          default_model_config_id: string;
          model_configs_json: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    const rawJson = row?.model_configs_json?.trim() ?? "";
    if (!row || !rawJson) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }
    if (!Array.isArray(parsed)) {
      return;
    }

    const validConfigs = parsed.filter(
      (item): item is ModelConfig =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        (item.kind === "local-cli" || item.kind === "model-api")
    );
    const normalized = normalizeModelConfigs(
      validConfigs,
      row.default_model_config_id?.trim() ?? ""
    );

    if (!normalized.changed && normalized.mergedByOldId.size === 0) {
      return;
    }

    const activeDefault = normalized.modelConfigs.find(
      (item) => item.id === normalized.defaultModelConfigId
    );
    if (activeDefault?.kind === "local-cli") {
      sqlite
        .prepare(
          `UPDATE execution_settings
             SET model_configs_json = ?,
                 default_model_config_id = ?,
                 default_local_cli_preset = ?,
                 local_cli_command_override = ?,
                 local_cli_extra_args = ?,
                 local_cli_model = ?
           WHERE id = 'default'`
        )
        .run(
          JSON.stringify(normalized.modelConfigs),
          normalized.defaultModelConfigId,
          activeDefault.localCliPreset ?? "",
          activeDefault.localCliCommandOverride ?? "",
          activeDefault.localCliExtraArgs ?? "",
          activeDefault.localCliModel ?? ""
        );
    } else {
      sqlite
        .prepare(
          "UPDATE execution_settings SET model_configs_json = ?, default_model_config_id = ? WHERE id = 'default'"
        )
        .run(JSON.stringify(normalized.modelConfigs), normalized.defaultModelConfigId);
    }

    if (normalized.mergedByOldId.size === 0) {
      return;
    }

    const oldNameToCanonical = new Map<string, string>();
    for (const oldItem of validConfigs) {
      const merged = normalized.mergedByOldId.get(oldItem.id);
      if (merged && oldItem.name !== merged.label) {
        oldNameToCanonical.set(oldItem.name, merged.label);
      }
    }

    // 1. Remap tasks.collaborators_json & executor_label
    const taskRows = sqlite
      .prepare("SELECT id, executor_label, collaborators_json FROM tasks")
      .all() as Array<{ id: string; executor_label: string; collaborators_json: string }>;
    const updateTaskStmt = sqlite.prepare(
      "UPDATE tasks SET executor_label = ?, collaborators_json = ? WHERE id = ?"
    );
    for (const taskRow of taskRows) {
      let nextExecutorLabel = taskRow.executor_label;
      for (const [oldName, newName] of oldNameToCanonical.entries()) {
        if (nextExecutorLabel === `Local CLI · ${oldName}`) {
          nextExecutorLabel = `Local CLI · ${newName}`;
        } else if (nextExecutorLabel === oldName) {
          nextExecutorLabel = newName;
        }
      }
      let nextCollaboratorsJson = taskRow.collaborators_json;
      let collabChanged = false;
      if (taskRow.collaborators_json?.trim()) {
        try {
          const remapped = remapCollaboratorsList(
            JSON.parse(taskRow.collaborators_json),
            normalized.mergedByOldId
          );
          if (remapped.changed) {
            collabChanged = true;
            nextCollaboratorsJson = JSON.stringify(remapped.list);
          }
        } catch {
          // Ignore malformed collaborators_json.
        }
      }
      if (collabChanged || nextExecutorLabel !== taskRow.executor_label) {
        updateTaskStmt.run(nextExecutorLabel, nextCollaboratorsJson, taskRow.id);
      }
    }

    // 2. Remap projects.task_defaults
    const projectRows = sqlite
      .prepare("SELECT id, task_defaults FROM projects WHERE task_defaults IS NOT NULL")
      .all() as Array<{ id: string; task_defaults: string }>;
    const updateProjectStmt = sqlite.prepare(
      "UPDATE projects SET task_defaults = ? WHERE id = ?"
    );
    for (const projRow of projectRows) {
      if (!projRow.task_defaults?.trim()) continue;
      try {
        const defaults = JSON.parse(projRow.task_defaults) as Record<string, unknown>;
        if (!defaults || typeof defaults !== "object") continue;
        let projChanged = false;
        if (Array.isArray(defaults.models)) {
          const remappedModels: string[] = [];
          for (const rawModelId of defaults.models) {
            if (typeof rawModelId !== "string") continue;
            if (rawModelId.startsWith("model-config:")) {
              const oldId = rawModelId.slice("model-config:".length);
              const merged = normalized.mergedByOldId.get(oldId);
              if (merged) {
                projChanged = true;
                const targetModelId = `model-config:${merged.targetId}`;
                if (!remappedModels.includes(targetModelId)) {
                  remappedModels.push(targetModelId);
                }
                continue;
              }
            }
            remappedModels.push(rawModelId);
          }
          if (projChanged) {
            defaults.models = remappedModels;
          }
        }
        if (Array.isArray(defaults.collaborators)) {
          const remapped = remapCollaboratorsList(
            defaults.collaborators,
            normalized.mergedByOldId
          );
          if (remapped.changed) {
            projChanged = true;
            defaults.collaborators = remapped.list;
          }
        }
        if (projChanged) {
          updateProjectStmt.run(JSON.stringify(defaults), projRow.id);
        }
      } catch {
        // Ignore malformed project task_defaults.
      }
    }

    // 3. Remap automations.config
    const automationRows = sqlite
      .prepare("SELECT id, config FROM automations")
      .all() as Array<{ id: string; config: string }>;
    const updateAutomationStmt = sqlite.prepare(
      "UPDATE automations SET config = ? WHERE id = ?"
    );
    for (const autoRow of automationRows) {
      if (!autoRow.config?.trim()) continue;
      try {
        const cfg = JSON.parse(autoRow.config) as Record<string, unknown>;
        if (!cfg || typeof cfg !== "object") continue;
        const oldId = typeof cfg.modelConfigId === "string" ? cfg.modelConfigId : "";
        const merged = oldId ? normalized.mergedByOldId.get(oldId) : undefined;
        if (merged) {
          cfg.modelConfigId = merged.targetId;
          if (!cfg.effort && merged.effort) cfg.effort = merged.effort;
          if (!cfg.model && merged.model) cfg.model = merged.model;
          updateAutomationStmt.run(JSON.stringify(cfg), autoRow.id);
        }
      } catch {
        // Ignore malformed automation config.
      }
    }

    // 4. Remap workflow_runs.executor_assignments
    const runRows = sqlite
      .prepare("SELECT id, executor_assignments FROM workflow_runs WHERE executor_assignments != '{}'")
      .all() as Array<{ id: string; executor_assignments: string }>;
    const updateRunStmt = sqlite.prepare(
      "UPDATE workflow_runs SET executor_assignments = ? WHERE id = ?"
    );
    for (const runRow of runRows) {
      if (!runRow.executor_assignments?.trim()) continue;
      try {
        const assignments = JSON.parse(runRow.executor_assignments) as Record<string, unknown>;
        if (!assignments || typeof assignments !== "object") continue;
        let runChanged = false;
        for (const [key, rawVal] of Object.entries(assignments)) {
          if (!rawVal || typeof rawVal !== "object") continue;
          const val = { ...(rawVal as Record<string, unknown>) };
          const oldId = typeof val.modelConfigId === "string" ? val.modelConfigId : "";
          const merged = oldId ? normalized.mergedByOldId.get(oldId) : undefined;
          if (merged) {
            runChanged = true;
            val.modelConfigId = merged.targetId;
            val.executorLabel = `Local CLI · ${merged.label}`;
            if (!val.effort && merged.effort) val.effort = merged.effort;
            if ((!val.model || (typeof val.model === "string" && !val.model.trim())) && merged.model) {
              val.model = merged.model;
            }
            assignments[key] = val;
          }
        }
        if (runChanged) {
          updateRunStmt.run(JSON.stringify(assignments), runRow.id);
        }
      } catch {
        // Ignore malformed executor_assignments.
      }
    }
  }).immediate();
}

function migrateLegacyTimeoutDefaults(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
  const migrationId = "long_running_timeout_defaults_v1";
  const applied = sqlite
    .prepare("SELECT id FROM schema_migrations WHERE id = ?")
    .get(migrationId);
  if (applied) {
    return;
  }
  sqlite.transaction(() => {
    sqlite
      .prepare("UPDATE execution_settings SET node_timeout_seconds = 1800 WHERE node_timeout_seconds = 600")
      .run();
    sqlite
      .prepare("UPDATE execution_settings SET max_workflow_duration_seconds = 14400 WHERE max_workflow_duration_seconds = 3600")
      .run();
    sqlite
      .prepare("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)")
      .run(migrationId, new Date().toISOString());
  }).immediate();
}

function dropLegacyWorkflowFileScopeColumn(sqlite: Database.Database) {
  const columns = sqlite
    .prepare("PRAGMA table_info(workflow_files)")
    .all() as Array<{ name: string }>;

  if (!columns.some((column) => column.name === "scope")) {
    return;
  }

  sqlite.exec(`
    CREATE TABLE workflow_files_next (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      node_count INTEGER NOT NULL,
      definition TEXT NOT NULL DEFAULT '{}',
      template_type TEXT NOT NULL DEFAULT 'custom',
      created_at TEXT NOT NULL
    );
    INSERT INTO workflow_files_next (
      id,
      name,
      node_count,
      definition,
      template_type,
      created_at
    )
    SELECT
      id,
      name,
      node_count,
      definition,
      template_type,
      created_at
    FROM workflow_files;
    DROP TABLE workflow_files;
    ALTER TABLE workflow_files_next RENAME TO workflow_files;
  `);
}

function ensureSqliteColumn(
  db: BetterSQLite3Database,
  tableName: string,
  columnName: string,
  definition: string
) {
  try {
    db.run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  } catch (error) {
    if (!getSqliteErrorMessage(error).includes("duplicate column name")) {
      throw error;
    }
  }
}

function getSqliteErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const causeMessage: string =
      "cause" in error && error.cause
        ? ` ${getSqliteErrorMessage(error.cause)}`
        : "";

    return `${error.message}${causeMessage}`;
  }

  return String(error);
}
