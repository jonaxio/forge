# Forge Operations & Instance Management

This guide covers multi-instance lifecycle management with `./forge.sh`, shared SQLite workspaces, diagnostic log export, local CLI discovery with `forgecli`, and `.wf` workflow file storage rules.

For installation and an overview of Forge, see the [README](../README.md).

## Global CLI installation (`npm install -g`)

End users can install `forge` and `forgecli` globally without cloning the repository:

```sh
curl -fsSL https://raw.githubusercontent.com/jonaxliang/forge/master/install.sh | sh
# Or directly via npm (from npmjs.com or GitHub Releases):
npm install -g @jonaxliang/forge
npm install -g https://github.com/jonaxliang/forge/releases/latest/download/forge-npm.tgz
```

Maintainers can build or publish the global npm bundle from a checkout (GitHub Actions also attaches `forge-npm.tgz` to `v*.*.*` releases and publishes to npm when `NPM_TOKEN` is configured):

```sh
pnpm pack:npm                  # builds and writes release/jonaxliang-forge-<version>.tgz
pnpm publish:npm               # builds, packs, and runs npm publish --access public
pnpm install:global            # local test install via npm install -g
```

If installing manually on npm 11 with `strict-allow-scripts=true` in `~/.npmrc`, pass `--allow-scripts=better-sqlite3`.

When running from a global `node_modules` installation, Forge automatically uses `~/.forge/workspace.sqlite` (if shared mode is configured) or `~/.forge/forge.sqlite` so global `npm install -g` upgrades never overwrite user data:

```sh
forge                          # run in foreground on http://127.0.0.1:8666
forge start --daemon --port 8666
forge status --port 8666
forge logs --port 8666 --lines 100
forge stop --port 8666         # refuses to interrupt active running Tasks or Workflow Runs
forge doctor
```

## Releasing

Follow these steps when cutting a new Forge release (`vX.Y.Z`) or publishing `@jonaxliang/forge` to npm:

1. **Verify clean `master`**: Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` on a clean working tree.
2. **Bump version & changelog**:
   - Update `"version": "X.Y.Z"` in root [`package.json`](../package.json) and [`apps/forge/package.json`](../apps/forge/package.json).
   - Move `[Unreleased]` entries under `## [X.Y.Z] - YYYY-MM-DD` in [`CHANGELOG.md`](../CHANGELOG.md).
   - Commit (`chore(release): vX.Y.Z`) and push `master`.
3. **Tag and push to trigger GitHub Release**:
   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```
   [`.github/workflows/release.yml`](../.github/workflows/release.yml) automatically:
   - Builds platform bundles (`forge-vX.Y.Z-{linux-x64,macos-arm64}.tar.gz` and `forgecli-vX.Y.Z-{linux-x64,macos-arm64}.tar.gz`).
   - Runs `node scripts/pack-npm.mjs --skip-build --version "$VERSION" --stable-copy` to attach both `jonaxliang-forge-X.Y.Z.tgz` and the stable `forge-npm.tgz` (consumed by [`install.sh`](../install.sh) and `releases/latest/download/forge-npm.tgz`), plus `SHA256SUMS.txt`.
   - Publishes `forge-npm.tgz` to npm (`@jonaxliang/forge`) when the `NPM_TOKEN` repository secret is configured.
4. **Manual npm publish (when `NPM_TOKEN` is not configured in CI)**:
   Verify npm login (`npm whoami`) and run:
   ```sh
   pnpm publish:npm
   ```
5. **Isolated verification**:
   When testing [`scripts/pack-npm.mjs`](../scripts/pack-npm.mjs) or [`install.sh`](../install.sh) on a developer machine, install into a disposable directory (`node scripts/pack-npm.mjs --install --prefix "$(mktemp -d)"` or `FORGE_NPM_PREFIX="$(mktemp -d)" ./install.sh`) rather than mutating the host's global npm prefix.

## Managing Forge instances

Run `./forge.sh` with no arguments for the interactive menu. Enter an instance number to manage it, or type `r1` to restart the first instance directly. If a restart, upgrade, or rollback fails, the menu prints the cause and refreshed service status above the prompt.

The repository ships [`forge.instances.json`](../forge.instances.json) with two default instances:

- `main` (`8666`) — builds the local checkout and runs in the background.
- `dev` (`18666`) — runs a managed release under macOS `launchd` or Linux `systemd` user services (falling back to a detached daemon when `systemd` is unavailable) so you can keep managing work while rebuilding `main`.

```sh
./forge.sh status                 # all configured instances
./forge.sh start                  # default instance (main initially)
./forge.sh restart main           # rebuild and restart only main
./forge.sh logs main              # last 100 lines per active log
./forge.sh export-logs main       # private temporary .jsonl.gz for review
./forge.sh export-logs dev        # same for the managed instance
./forge.sh stop main
./forge.sh start main --watch     # foreground watch mode, Ctrl+C to stop
./forge.sh start dev
./forge.sh restart dev            # rebuild only if the local commit changed
./forge.sh restart dev --restart-policy installed  # reuse the installed release once
./forge.sh upgrade dev            # build a fresh release from HEAD
./forge.sh rollback dev           # switch to the previous release
./forge.sh doctor
```

### Personal instance configuration

The first edit creates a full copy in `forge.instances.local.json` at the repository root. This Git-ignored file takes precedence over `forge.instances.json`. Back it up and move it aside to restore repository defaults. Stop affected instances before changing ports, workspaces, or runtimes.

```sh
./forge.sh instance list
./forge.sh instance add preview --port 28666 --workspace sandbox
./forge.sh instance edit preview --name Preview --port 29666
./forge.sh instance add stable --runtime managed --port 38666
./forge.sh instance edit stable --restart-policy installed
./forge.sh instance default preview
./forge.sh instance default main
./forge.sh instance remove preview
./forge.sh config edit            # uses VISUAL, EDITOR, or vi
./forge.sh config validate
```

- Instance and workspace IDs must start with a lowercase letter and contain only lowercase letters, digits, or hyphens (up to 48 characters).
- Ports must be unique integers between `1024` and `65535`.
- Supported source/runtime pairs are `local/background` (default) and `release/managed` (`--runtime launchd` and `systemd` remain accepted aliases).
- Managed instances default to `restartPolicy: "head"` for manual restarts: a changed local `HEAD` triggers a build before the old service stops (excluding uncommitted changes and without fetching remote commits). Set `restartPolicy` to `installed` to keep the installed version across restarts, including after a rollback. `upgrade` always rebuilds `HEAD`.
- Each managed instance stores release state under `.forge/instances/<id>/`. Removing a registration preserves those files and data.
- The script checks loopback process identity and refuses to interrupt running Tasks or Workflow Runs. A `-dirty` revision indicates uncommitted local edits.

## Shared SQLite workspace

Without workspace sharing, a source checkout uses `apps/forge/.forge/forge.sqlite` by default. Custom workspace IDs share `.forge/workspaces/<id>/workspace.sqlite` in the checkout.

After migration to shared mode, instances using `default` open `~/.forge/bootstrap/data/workspace.sqlite` (or `~/.forge/workspace.sqlite`) and share Projects, models, Agent Bindings, Skills, templates, Requirements, Tasks, history, and Artifacts while keeping browser preferences per origin. A sibling `.instances` file tracks heartbeats, execution locks, and change notifications. Active tasks are controlled from the port that started them; other ports return `409` on conflicting actions.

To migrate older independent instances, wait for running work to finish, back up both databases, and run:

```sh
./forge.sh stop main
./forge.sh share dev
./forge.sh start main
```

For migration tests or experiments with side effects, always use a free port and an isolated temporary SQLite database:

```sh
PORT=28666 FORGE_SQLITE_PATH="$(mktemp -d)/test.sqlite" ./forge.sh dev
```

Never point test processes at the live or shared database, and never delete the `.instances` file next to a live database.

## Diagnostic logs

Forge writes structured diagnostics to `~/.forge/logs/<port>/events.jsonl` on startup (including foreground runs), keeping 5 rotated segments of ~5 MiB each. Background and managed launchers also redirect stdout/stderr to `server.log` in the same directory.

To collect sanitized diagnostics for a bug report, note the timestamp, port, and `X-Request-Id` header, then run:

```sh
./forge.sh export-logs main
```

The command prints a local `.jsonl.gz` path and never uploads it. Inspect it with `gzip -dc <archive> | less` before sharing. Exports include UTC timestamps, request/entity IDs, route templates, status codes, timings, retries, Git summaries, and error categories, while excluding raw console output, headers, query strings, request bodies, prompts, model output, and raw exceptions.

## Local CLI discovery (`forgecli`)

You can configure Local CLIs directly in the Web console under **Settings → Model settings**. Optionally, use `forgecli` to discover executables and manage a standalone local Agent registry (independent of the Web console's execution settings):

```bash
pnpm build:forgecli
apps/forgecli/dist/index.js doctor
apps/forgecli/dist/index.js agent discover
apps/forgecli/dist/index.js agent add codex --preset codex
apps/forgecli/dist/index.js agent list
```

The registry defaults to `~/.config/forgecli/state.json`. Set `FORGECLI_HOME` to override the directory containing `state.json`.

## Workflow File (`.wf`) storage rules

| Scope | Location | Availability |
| --- | --- | --- |
| Current project (default) | `<project>/.forge/workflows/*.wf` | Shared by projects pointing at that directory; can be version-controlled in Git |
| Global | `~/.forge/workflows/*.wf` | Available to all projects for this OS user (override with `FORGE_WORKFLOWS_ROOT`) |
| System template | `apps/forge/workflows/*.wf` | Read-only, bundled at build time; use **Save a copy** to customize |

- Workflow Files use `version: "1.1"` and `scope: task`.
- Smart workflows run dynamically and only create a `.wf` file when you explicitly click **Save as template** after acceptance.
- Predefined workflows freeze a snapshot in SQLite (`workflow_files.definition`) when a Requirement is created so existing runs remain reproducible even if the source `.wf` file changes later.
- Review external `.wf` templates for verification commands before running them.
