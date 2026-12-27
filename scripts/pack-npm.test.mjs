import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildNpmInstallArgs,
  cleanNpmEnv,
  normalizePackageVersion,
  stageNpmPackage
} from "./pack-npm.mjs";

test("normalizePackageVersion strips v-prefix for release tags and falls back for non-semver", () => {
  assert.equal(normalizePackageVersion("v0.3.1", "0.1.0"), "0.3.1");
  assert.equal(normalizePackageVersion("0.4.0-rc.1", "0.1.0"), "0.4.0-rc.1");
  assert.equal(normalizePackageVersion("72f2542347f8", "0.1.0"), "0.1.0");
  assert.equal(normalizePackageVersion("", "0.1.0"), "0.1.0");
});

test("buildNpmInstallArgs passes --allow-scripts=better-sqlite3 when strict-allow-scripts is enabled", () => {
  assert.deepEqual(
    buildNpmInstallArgs({
      strictAllowScripts: false,
      tarballPath: "/tmp/forge.tgz"
    }),
    ["install", "-g", "/tmp/forge.tgz"]
  );
  assert.deepEqual(
    buildNpmInstallArgs({
      prefix: "/tmp/global",
      strictAllowScripts: true,
      tarballPath: "/tmp/forge.tgz"
    }),
    [
      "install",
      "-g",
      "/tmp/forge.tgz",
      "--prefix",
      "/tmp/global",
      "--allow-scripts=better-sqlite3"
    ]
  );
  assert.deepEqual(
    cleanNpmEnv({
      PATH: "/usr/bin",
      PNPM_PACKAGE_NAME: "forge",
      npm_command: "run-script",
      npm_config_user_agent: "pnpm/9"
    }),
    { PATH: "/usr/bin" }
  );
});

test("stageNpmPackage bundles internal workspace packages and exposes forge & forgecli bins", async () => {
  const root = await mkdtemp(join(tmpdir(), "forge-pack-npm-test-"));
  try {
    await Promise.all([
      mkdir(join(root, "apps/forge/dist/web"), { recursive: true }),
      mkdir(join(root, "apps/forge/scripts/dsh"), { recursive: true }),
      mkdir(join(root, "apps/forgecli/dist"), { recursive: true }),
      mkdir(join(root, "packages/core/dist"), { recursive: true }),
      mkdir(join(root, "packages/db/dist"), { recursive: true })
    ]);

    await Promise.all([
      writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "forge",
          version: "0.2.0",
          description: "Forge test",
          license: "Apache-2.0",
          engines: { node: ">=22.0.0" }
        })
      ),
      writeFile(
        join(root, "apps/forge/package.json"),
        JSON.stringify({
          name: "@forge/forge",
          dependencies: {
            "@forge/core": "workspace:*",
            "@forge/db": "workspace:*",
            hono: "4.13.27"
          }
        })
      ),
      writeFile(
        join(root, "packages/core/package.json"),
        JSON.stringify({
          name: "@forge/core",
          dependencies: { yaml: "^2.9.0" }
        })
      ),
      writeFile(
        join(root, "packages/db/package.json"),
        JSON.stringify({
          name: "@forge/db",
          dependencies: { "better-sqlite3": "^12.10.0" }
        })
      ),
      writeFile(join(root, "README.md"), "# Forge\n"),
      writeFile(join(root, "LICENSE"), "Apache-2.0\n"),
      writeFile(join(root, "apps/forge/dist/cli.js"), "#!/usr/bin/env node\n"),
      writeFile(
        join(root, "apps/forge/dist/index.js"),
        'import { createHealthPayload } from "@forge/core";\nimport { createSqliteTaskRepository } from "@forge/db";\nexport { createHealthPayload, createSqliteTaskRepository };\n'
      ),
      writeFile(join(root, "apps/forge/dist/web/index.html"), "<!doctype html>\n"),
      writeFile(join(root, "apps/forge/scripts/dsh/forge.yml"), "- id: test\n"),
      writeFile(
        join(root, "apps/forgecli/dist/index.js"),
        '#!/usr/bin/env node\nimport { localCliPresets } from "@forge/core";\nexport { localCliPresets };\n'
      ),
      writeFile(join(root, "packages/core/dist/index.js"), "export const localCliPresets = [];\n"),
      writeFile(join(root, "packages/db/dist/index.js"), "export {};\n")
    ]);

    const stageDirectory = join(root, "release/npm-package");
    const { manifest } = await stageNpmPackage({
      packageName: "@jonaxliang/forge",
      repoRoot: root,
      stageDirectory
    });

    assert.equal(manifest.name, "@jonaxliang/forge");
    assert.equal(manifest.version, "0.2.0");
    assert.deepEqual(manifest.bin, {
      forge: "./dist/cli.js",
      forgecli: "./forgecli/index.js"
    });
    assert.equal("bundleDependencies" in manifest, false);
    assert.deepEqual(manifest.dependencies, {
      "better-sqlite3": "^12.10.0",
      hono: "4.13.27",
      yaml: "^2.9.0"
    });

    const rewrittenServer = await readFile(
      join(stageDirectory, "dist/index.js"),
      "utf8"
    );
    assert.match(rewrittenServer, /from "\.\.\/vendor\/core\/index\.js"/);
    assert.match(rewrittenServer, /from "\.\.\/vendor\/db\/index\.js"/);

    const rewrittenCli = await readFile(
      join(stageDirectory, "forgecli/index.js"),
      "utf8"
    );
    assert.match(rewrittenCli, /from "\.\.\/vendor\/core\/index\.js"/);
    assert.equal((await stat(join(stageDirectory, "dist/cli.js"))).mode & 0o111, 0o111);
    assert.equal((await stat(join(stageDirectory, "forgecli/index.js"))).mode & 0o111, 0o111);
    assert.equal((await stat(join(stageDirectory, "scripts/dsh/forge.yml"))).isFile(), true);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
