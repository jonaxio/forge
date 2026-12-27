import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installScript = join(repositoryRoot, "install.sh");

async function createFakeToolchain({
  nodeVersion = "24.10.0",
  npmViewOk = false,
  releaseUrlOk = false,
  strictAllowScripts = "false"
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), "forge-install-sh-test-"));
  const binDir = join(dir, "bin");
  const logFile = join(dir, "calls.log");
  await mkdir(binDir, { recursive: true });

  await writeFile(
    join(binDir, "node"),
    `#!/bin/sh
if [ "$1" = "-p" ]; then
  printf "%s\\n" "${nodeVersion.split(".")[0]}"
  exit 0
fi
if [ "$1" = "-v" ]; then
  printf "v%s\\n" "${nodeVersion}"
  exit 0
fi
printf "node %s\\n" "$*" >> "${logFile}"
`,
    { mode: 0o755 }
  );

  await writeFile(
    join(binDir, "npm"),
    `#!/bin/sh
printf "npm %s\\n" "$*" >> "${logFile}"
if [ "$1" = "config" ] && [ "$2" = "get" ] && [ "$3" = "strict-allow-scripts" ]; then
  printf "%s\\n" "${strictAllowScripts}"
  exit 0
fi
if [ "$1" = "view" ]; then
  if [ "${npmViewOk ? "1" : "0"}" = "1" ]; then
    printf "0.1.0\\n"
    exit 0
  fi
  exit 1
fi
exit 0
`,
    { mode: 0o755 }
  );

  await writeFile(
    join(binDir, "curl"),
    `#!/bin/sh
printf "curl %s\\n" "$*" >> "${logFile}"
IS_HEAD=0
OUT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -fsSLI|-I) IS_HEAD=1 ;;
    -o) shift; OUT="$1" ;;
  esac
  shift
done
if [ "$IS_HEAD" = "1" ]; then
  if [ "${releaseUrlOk ? "1" : "0"}" = "1" ]; then
    exit 0
  fi
  exit 22
fi
if [ -n "$OUT" ]; then
  printf "fake-tarball" > "$OUT"
fi
exit 0
`,
    { mode: 0o755 }
  );

  await writeFile(
    join(binDir, "pnpm"),
    `#!/bin/sh
printf "pnpm %s\\n" "$*" >> "${logFile}"
exit 0
`,
    { mode: 0o755 }
  );

  await writeFile(
    join(binDir, "tar"),
    `#!/bin/sh
printf "tar %s\\n" "$*" >> "${logFile}"
DEST=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-C" ]; then
    shift
    DEST="$1"
  fi
  shift
done
if [ -n "$DEST" ]; then
  mkdir -p "$DEST/release" "$DEST/scripts"
  printf "" > "$DEST/scripts/pack-npm.mjs"
  printf "fake" > "$DEST/release/forge-npm.tgz"
fi
exit 0
`,
    { mode: 0o755 }
  );

  return { binDir, dir, logFile };
}

test("install.sh rejects Node.js older than 22", async () => {
  const { binDir, dir } = await createFakeToolchain({ nodeVersion: "20.11.0" });
  try {
    await assert.rejects(
      execFileAsync("/bin/sh", [installScript], {
        env: { PATH: `${binDir}:/usr/bin:/bin` }
      }),
      /requires Node\.js 22/
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("install.sh installs directly from npm when published and honors strict-allow-scripts", async () => {
  const { binDir, dir, logFile } = await createFakeToolchain({
    npmViewOk: true,
    strictAllowScripts: "true"
  });
  try {
    await execFileAsync("/bin/sh", [installScript], {
      env: {
        FORGE_NPM_PREFIX: "/tmp/fake-prefix",
        PATH: `${binDir}:/usr/bin:/bin`
      }
    });
    const log = await readFile(logFile, "utf8");
    assert.match(
      log,
      /npm install -g @jonaxliang\/forge@latest --prefix \/tmp\/fake-prefix --allow-scripts=better-sqlite3/
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("install.sh falls back to GitHub Release forge-npm.tgz when npm registry has no package yet", async () => {
  const { binDir, dir, logFile } = await createFakeToolchain({
    npmViewOk: false,
    releaseUrlOk: true
  });
  try {
    await execFileAsync("/bin/sh", [installScript], {
      env: { PATH: `${binDir}:/usr/bin:/bin` }
    });
    const log = await readFile(logFile, "utf8");
    assert.match(
      log,
      /curl -fsSLI https:\/\/github\.com\/jonaxliang\/forge\/releases\/latest\/download\/forge-npm\.tgz/
    );
    assert.match(log, /npm install -g .*forge-npm\.tgz/);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("install.sh falls back to building from GitHub source archive before the first release tag", async () => {
  const { binDir, dir, logFile } = await createFakeToolchain({
    npmViewOk: false,
    releaseUrlOk: false
  });
  try {
    await chmod(installScript, 0o755);
    await execFileAsync("/bin/sh", [installScript], {
      env: { PATH: `${binDir}:/usr/bin:/bin` }
    });
    const log = await readFile(logFile, "utf8");
    assert.match(
      log,
      /curl -fsSL https:\/\/github\.com\/jonaxliang\/forge\/archive\/refs\/heads\/master\.tar\.gz/
    );
    assert.match(log, /pnpm install --frozen-lockfile/);
    assert.match(log, /npm install -g .*\/release\/forge-npm\.tgz/);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
