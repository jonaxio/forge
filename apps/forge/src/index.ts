import {
  createInstanceCoordinator,
  createSqliteAutomationRepository,
  createSqliteDecompositionResultRepository,
  createSqliteExtensionRegistrationRepository,
  createSqliteExecutionSettingsRepository,
  createSqliteProjectRepository,
  createSqlitePublisherRepository,
  createSqliteRequirementRepository,
  createSqliteSkillRepository,
  createSqliteTaskRepository,
  createSqliteTriggerRepository,
  createSqliteWorkflowRunRepository,
  createSqliteWorkflowFileRepository
} from "@forge/db";
import { serve } from "@hono/node-server";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { diagnostic, openDiagnostics, recordFailure } from "./shared/diagnostics.js";
import { fileURLToPath } from "node:url";
import { migrateWorkflowTemplates } from "./workspace/workflow-library.js";
import { createApp } from "./app.js";
import { loadForgeConfig } from "./config/forge-config.js";
import { checkForgeInstanceBusy, ensurePortAvailable } from "./server/port-guard.js";
import { resolveReleaseAssetsRoot } from "./server/release-assets.js";
import { resolveForgeServerSecurity } from "./server/server-security.js";
import { resolveForgeSqlitePath } from "./config/sqlite-path.js";
import { resolveWebAssetsRoot } from "./server/web-assets.js";

const port = Number(process.env.PORT ?? 8666);
const revision = process.argv.find(arg => arg.startsWith("--forge-revision="))?.split("=")[1] ??
  (process.argv.includes("--forge-daemon") ? basename(process.cwd()).split("-")[0] : undefined);
const logs = openDiagnostics(resolve(homedir(), ".forge/logs", String(port)), port, revision);
diagnostic("server.starting", { node: process.version, platform: process.platform });
process.on("uncaughtExceptionMonitor", error => {
  recordFailure("server.crash", error);
  logs.flush();
});
process.once("exit", code => {
  diagnostic("server.exit", { code });
  logs.close();
});
const serverSecurity = resolveForgeServerSecurity({
  configuredHost: process.env.FORGE_HOST,
  configuredToken: process.env.FORGE_AUTH_TOKEN
});
const entryFilePath = fileURLToPath(import.meta.url);
const currentDirectory = dirname(entryFilePath);
const entryBuildTime = (() => {
  try {
    return Math.trunc(statSync(entryFilePath).mtimeMs);
  } catch {
    return 0;
  }
})();
const sqlitePath = resolveForgeSqlitePath({
  configuredPath: process.env.FORGE_SQLITE_PATH,
  currentDirectory
});
const forgeConfig = loadForgeConfig({
  configuredPath: process.env.FORGE_CONFIG_PATH
});
const releaseAssetsRoot = getReleaseAssetsRoot();
const webAssetsRoot = getWebAssetsRoot();
const portResult = await ensurePortAvailable({
  host: serverSecurity.host,
  port,
  checkBusyInstance: checkForgeInstanceBusy
});
if (!portResult.ready) process.exit(1);

// A nested CLI must not inherit the server's listener or database overrides.
for (const key of ["FORGE_SQLITE_PATH", "FORGE_WEB_ASSETS_ROOT", "PORT"]) delete process.env[key];

const taskRepository = createSqliteTaskRepository(sqlitePath);
const workflowRunRepository = createSqliteWorkflowRunRepository(sqlitePath);
const workflowFileRepository = createSqliteWorkflowFileRepository(sqlitePath);
const projectRepository = createSqliteProjectRepository(sqlitePath);
const workflowStorageRoot = process.env.FORGE_WORKFLOWS_ROOT
  ? resolve(process.env.FORGE_WORKFLOWS_ROOT)
  : resolve(homedir(), ".forge", "workflows");
await migrateWorkflowTemplates(sqlitePath, workflowFileRepository, projectRepository, workflowStorageRoot);
const app = createApp({
  modelCatalogPath: process.env.FORGE_MODEL_CATALOG_UPDATES === "0" ? undefined : sqlitePath + "-model-catalog.json",
  coordinator: createInstanceCoordinator(sqlitePath, port, {
    buildTime: entryBuildTime,
    codeRevision: revision
  }),
  apiToken: serverSecurity.authToken,
  decompositionResultRepository:
    createSqliteDecompositionResultRepository(sqlitePath),
  automationRepository: createSqliteAutomationRepository(sqlitePath),
  enableCronScheduler: true,
  executionSettingsRepository: createSqliteExecutionSettingsRepository(sqlitePath),
  extensionRegistrationRepository: createSqliteExtensionRegistrationRepository(sqlitePath),
  projectRepository,
  publisherRepository: createSqlitePublisherRepository(sqlitePath),
  requirementRepository: createSqliteRequirementRepository(sqlitePath),
  skillRepository: createSqliteSkillRepository(sqlitePath),
  skillStorageRoot: forgeConfig.skillsRoot,
  taskRepository,
  triggerRepository: createSqliteTriggerRepository(sqlitePath),
  releaseAssetsRoot,
  requireApiToken: serverSecurity.requireApiToken,
  workflowRunRepository,
  workflowFileRepository,
  workflowStorageRoot,
  webAssetsRoot
});

await app.recoverWorkflows();
const server = serve({ fetch: app.fetch, hostname: serverSecurity.host, port }, () => {
  diagnostic("server.ready", { authentication: serverSecurity.requireApiToken, web: !!webAssetsRoot });
});

let shuttingDown = false;
const shutdown = (signal: NodeJS.Signals) => {
  if (shuttingDown) return;
  shuttingDown = true;
  diagnostic("server.shutdown", { signal });
  app.closeInstances();
  server.close(() => {
    logs.close();
    process.exit(0);
  });
  const forceExit = setTimeout(() => {
    logs.close();
    process.exit(0);
  }, 4000);
  forceExit.unref();
};
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

const browserHost =
  serverSecurity.host.includes(":")
    ? `[${serverSecurity.host}]`
    : serverSecurity.host;
const browserUrl = `http://${browserHost}:${port}`;

console.log(`Forge server listening on ${browserUrl}`);

if (webAssetsRoot) {
  console.log(`Forge Web console available at ${browserUrl}`);
} else {
  console.log(
    "Forge Web console assets not found. Run `pnpm --filter @forge/forge build` to bundle the Web console into Forge."
  );
}

if (serverSecurity.requireApiToken) {
  console.log(
    serverSecurity.authTokenPath
      ? `Remote API authentication is enabled. The token is stored at ${serverSecurity.authTokenPath}.`
      : "Remote API authentication is enabled with FORGE_AUTH_TOKEN."
  );
}

function getWebAssetsRoot() {
  return resolveWebAssetsRoot({
    configuredRoot: process.env.FORGE_WEB_ASSETS_ROOT,
    currentDirectory
  });
}

function getReleaseAssetsRoot() {
  return resolveReleaseAssetsRoot({
    configuredRoot: process.env.FORGE_RELEASE_ASSETS_ROOT,
    currentDirectory
  });
}
