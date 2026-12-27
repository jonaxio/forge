import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function normalizePackageVersion(rawVersion, fallback = "0.1.0") {
  const trimmed = typeof rawVersion === "string" ? rawVersion.trim() : "";
  if (!trimmed) {
    return fallback;
  }
  const stripped = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(stripped)
    ? stripped
    : fallback;
}

export async function stageNpmPackage({
  packageName = process.env.FORGE_NPM_PACKAGE_NAME?.trim() || "@jonaxliang/forge",
  repoRoot = repositoryRoot,
  stageDirectory = join(repoRoot, "release", "npm-package"),
  versionOverride
} = {}) {
  const [rootPkg, forgePkg, corePkg, dbPkg] = await Promise.all([
    readJson(join(repoRoot, "package.json")),
    readJson(join(repoRoot, "apps/forge/package.json")),
    readJson(join(repoRoot, "packages/core/package.json")),
    readJson(join(repoRoot, "packages/db/package.json"))
  ]);

  const fallbackVersion = rootPkg.version ?? forgePkg.version ?? "0.1.0";
  const version = normalizePackageVersion(versionOverride, fallbackVersion);
  const requiredArtifacts = [
    "apps/forge/dist/cli.js",
    "apps/forge/dist/index.js",
    "apps/forge/dist/web/index.html",
    "apps/forgecli/dist/index.js",
    "packages/core/dist/index.js",
    "packages/db/dist/index.js"
  ];
  for (const relativePath of requiredArtifacts) {
    if (!existsSync(join(repoRoot, relativePath))) {
      throw new Error(
        `Missing build artifact "${relativePath}". Run "pnpm --filter @forge/forge... build && pnpm build:forgecli" first.`
      );
    }
  }

  await rm(stageDirectory, { force: true, recursive: true });
  await mkdir(stageDirectory, { recursive: true });

  await Promise.all([
    cp(join(repoRoot, "apps/forge/dist"), join(stageDirectory, "dist"), {
      recursive: true
    }),
    cp(join(repoRoot, "apps/forgecli/dist"), join(stageDirectory, "forgecli"), {
      recursive: true
    }),
    cp(join(repoRoot, "packages/core/dist"), join(stageDirectory, "vendor/core"), {
      recursive: true
    }),
    cp(join(repoRoot, "packages/db/dist"), join(stageDirectory, "vendor/db"), {
      recursive: true
    }),
    cp(
      join(repoRoot, "apps/forge/scripts/dsh"),
      join(stageDirectory, "scripts/dsh"),
      { recursive: true }
    ),
    cp(join(repoRoot, "README.md"), join(stageDirectory, "README.md")),
    cp(join(repoRoot, "LICENSE"), join(stageDirectory, "LICENSE"))
  ]);

  await Promise.all([
    rewriteWorkspaceImportsInTree(join(stageDirectory, "dist"), stageDirectory),
    rewriteWorkspaceImportsInTree(join(stageDirectory, "forgecli"), stageDirectory),
    rewriteWorkspaceImportsInTree(join(stageDirectory, "vendor"), stageDirectory)
  ]);

  await Promise.all([
    chmod(join(stageDirectory, "dist/cli.js"), 0o755),
    chmod(join(stageDirectory, "forgecli/index.js"), 0o755)
  ]);

  const mergedDependencies = sortObjectKeys({
    ...filterExternalDependencies(corePkg.dependencies),
    ...filterExternalDependencies(dbPkg.dependencies),
    ...filterExternalDependencies(forgePkg.dependencies)
  });

  const manifest = {
    name: packageName,
    version,
    description: rootPkg.description,
    license: rootPkg.license ?? "Apache-2.0",
    repository: rootPkg.repository,
    homepage: rootPkg.homepage,
    bugs: rootPkg.bugs,
    keywords: rootPkg.keywords,
    type: "module",
    engines: {
      node: rootPkg.engines?.node ?? ">=22.0.0"
    },
    publishConfig: {
      access: "public"
    },
    bin: {
      forge: "./dist/cli.js",
      forgecli: "./forgecli/index.js"
    },
    files: ["dist", "forgecli", "vendor", "scripts/dsh", "README.md", "LICENSE"],
    dependencies: mergedDependencies
  };

  await writeFile(
    join(stageDirectory, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );

  return { manifest, stageDirectory, version };
}

async function rewriteWorkspaceImportsInTree(directory, stageDirectory) {
  const entries = await readdir(directory, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await rewriteWorkspaceImportsInTree(fullPath, stageDirectory);
        return;
      }
      if (!entry.isFile() || !entry.name.endsWith(".js")) {
        return;
      }
      const source = await readFile(fullPath, "utf8");
      if (!source.includes("@forge/")) {
        return;
      }
      const fileDir = dirname(fullPath);
      const rewritten = source.replace(
        /\b(from\s+|import\s*\(\s*)(["'])@forge\/(core|db)\2/g,
        (_match, prefix, quote, pkgName) => {
          const target = join(stageDirectory, "vendor", pkgName, "index.js");
          const rawRelative = relative(fileDir, target).split(sep).join(posix.sep);
          const specifier = rawRelative.startsWith(".")
            ? rawRelative
            : `./${rawRelative}`;
          return `${prefix}${quote}${specifier}${quote}`;
        }
      );
      if (rewritten !== source) {
        await writeFile(fullPath, rewritten, "utf8");
      }
    })
  );
}

function filterExternalDependencies(dependencies = {}) {
  return Object.fromEntries(
    Object.entries(dependencies).filter(
      ([name, range]) =>
        !name.startsWith("@forge/") && !String(range).startsWith("workspace:")
    )
  );
}

function sortObjectKeys(record) {
  return Object.fromEntries(
    Object.entries(record).sort(([left], [right]) => left.localeCompare(right))
  );
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

export function cleanNpmEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !key.startsWith("PNPM_") &&
        key !== "npm_command" &&
        key !== "npm_config_manage_package_manager_versions" &&
        key !== "npm_config_user_agent"
    )
  );
}

export function buildNpmInstallArgs({
  allowScripts,
  prefix,
  strictAllowScripts = false,
  tarballPath
}) {
  const args = ["install", "-g", tarballPath];
  if (prefix?.trim()) {
    args.push("--prefix", prefix.trim());
  }
  const scriptsList =
    allowScripts?.trim() || (strictAllowScripts ? "better-sqlite3" : "");
  if (scriptsList) {
    args.push(`--allow-scripts=${scriptsList}`);
  }
  return args;
}

async function isNpmStrictAllowScripts() {
  try {
    const { stdout } = await runCommand(
      "npm",
      ["config", "get", "strict-allow-scripts"],
      { capture: true, env: cleanNpmEnv() }
    );
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function runCommand(
  command,
  args,
  { cwd = repositoryRoot, capture = false, env = process.env } = {}
) {
  const { stderr, stdout } = await execFileAsync(command, args, {
    cwd,
    env,
    maxBuffer: 1024 * 1024 * 32
  });
  if (!capture) {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
  }
  return { stderr, stdout };
}

export async function packAndOptionallyInstall(argv = process.argv.slice(2)) {
  const parsed = parseArgs({
    allowPositionals: false,
    args: argv,
    options: {
      "allow-scripts": { type: "string" },
      install: { type: "boolean" },
      name: { type: "string" },
      prefix: { type: "string" },
      publish: { type: "boolean" },
      "skip-build": { type: "boolean" },
      "stable-copy": { type: "boolean" },
      version: { type: "string" }
    },
    strict: true
  });

  if (!parsed.values["skip-build"]) {
    await runCommand("pnpm", ["--filter", "@forge/forge...", "build"]);
    await runCommand("pnpm", ["build:forgecli"]);
  }

  const releaseRoot = join(repositoryRoot, "release");
  const stageDirectory = join(releaseRoot, "npm-package");
  const { manifest } = await stageNpmPackage({
    ...(parsed.values.name?.trim() ? { packageName: parsed.values.name.trim() } : {}),
    ...(parsed.values.version?.trim()
      ? { versionOverride: parsed.values.version.trim() }
      : {}),
    repoRoot: repositoryRoot,
    stageDirectory
  });

  const npmEnv = cleanNpmEnv();
  const { stdout } = await runCommand(
    "npm",
    ["pack", "--json", "--pack-destination", releaseRoot],
    { capture: true, cwd: stageDirectory, env: npmEnv }
  );
  const packResult = JSON.parse(stdout);
  const filename = packResult[0]?.filename;
  if (!filename) {
    throw new Error(`Unexpected npm pack output: ${stdout}`);
  }
  const tarballPath = join(releaseRoot, filename);

  console.log(`Packed npm global bundle: ${tarballPath}`);

  let stableTarballPath;
  if (parsed.values["stable-copy"]) {
    stableTarballPath = join(releaseRoot, "forge-npm.tgz");
    if (stableTarballPath !== tarballPath) {
      await cp(tarballPath, stableTarballPath);
    }
    console.log(`Copied stable release tarball: ${stableTarballPath}`);
  }

  if (parsed.values.publish) {
    await runCommand("npm", ["publish", tarballPath, "--access", "public"], {
      env: npmEnv
    });
    console.log(`Published ${manifest.name}@${manifest.version} to npm.`);
  }

  if (parsed.values.install) {
    const strictAllowScripts = await isNpmStrictAllowScripts();
    const installArgs = buildNpmInstallArgs({
      allowScripts: parsed.values["allow-scripts"],
      prefix: parsed.values.prefix,
      strictAllowScripts,
      tarballPath
    });
    await runCommand("npm", installArgs, { env: npmEnv });
    console.log(
      `Installed ${manifest.name}@${manifest.version} globally (commands: forge, forgecli).`
    );
  }

  return { manifest, stableTarballPath, stageDirectory, tarballPath };
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(modulePath);
  } catch {
    return process.argv[1] === modulePath;
  }
}

if (isDirectRun()) {
  await packAndOptionallyInstall();
}
