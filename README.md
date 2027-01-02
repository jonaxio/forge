<div align="center">
  <img src="./apps/forge/web/public/brand/forge.svg" alt="Forge logo" width="92" />
  <h1>Forge</h1>
  <p><strong>Give Forge a goal. Come back to review the results.</strong></p>
  <p>
    Self-hosted AI work orchestration control plane for coding agents and model APIs.<br />
    Turn short goals into verified tasks, run 10+ local CLIs &amp; LLM providers in parallel, and accept deliverables with evidence.
  </p>

  <p>
    <a href="https://github.com/jonaxio/forge/stargazers"><img src="https://img.shields.io/github/stars/jonaxio/forge?style=flat-square&logo=github&color=ff7b29" alt="GitHub Stars" /></a>
    <a href="https://github.com/jonaxio/forge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonaxio/forge/ci.yml?branch=master&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square" alt="Apache-2.0 License" /></a>
    <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/TypeScript-5.7%2B-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Self--Hosted-SQLite-0f172a?style=flat-square&logo=sqlite&logoColor=white" alt="Self-Hosted SQLite" />
  </p>

  <p>
    <strong>English</strong> ·
    <a href="./docs/i18n/README.zh-CN.md">简体中文</a> ·
    <a href="./docs/i18n/README.ja.md">日本語</a> ·
    <a href="./docs/i18n/README.fr.md">Français</a> ·
    <a href="./docs/i18n/README.ko.md">한국어</a> ·
    <a href="./docs/i18n/README.es.md">Español</a> ·
    <a href="./docs/i18n/README.de.md">Deutsch</a>
  </p>
</div>

---

<p align="center">
  <img src="./docs/assets/forge-task-mode-en.webp" alt="Forge Task Mode with isolated worktree verification and live Local CLI quota bars" width="100%" />
</p>

## Why Forge?

Scattered terminal tabs work for one-off prompts, but break down as soon as you manage multi-step goals, parallel agents, verification loops, quota limits, and code reviews. **Forge** runs above your existing CLIs and model APIs as a **single-port, self-hosted control plane**:

- **Two Modes, One Workspace** — Use **Task Mode** for fast day-to-day threads (up to 4 image attachments, read-only exploration, mid-thread agent switching) or **Workflow Mode** for structured multi-step delivery with optional **Auto-Loop**.
- **Bounded Self-Repair, Not Runaway Loops** — Feed failed verification commands back to the agent within explicit retry limits and budgets, while keeping execution completion strictly separate from human acceptance.
- **Git Worktree Isolation & Safe 3-Way Merge** — Develop in isolated Git worktrees without touching your working tree, inspect diffs, merge cleanly against the starting snapshot, and optionally open GitHub PRs.
- **Declarative `.wf` Workflows & Auto-Discovered Skills** — Version sequential or parallel (`∥`) DAG pipelines in Git with 6 built-in templates, review gates, and automatic Skill discovery (`.forge/skills`, `.agents/skills`, `.claude/skills`).
- **Every Agent You Already Use, Plus Quotas & Recovery** — Orchestrate **10+ local CLIs** and **10 Model API providers** with live CLI quota bars, scheduled automations, cost/quality analytics, and crash-safe resumption from SQLite.

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. Goal"]:::goal --> P["2. Plan or .wf DAG"]:::step
  P --> E["3. Isolated Worktree Run"]:::step
  E --> V{"4. Checks Pass?"}:::check
  V -->|"Retry within budget"| E
  V -->|"Verified evidence"| A["5. Human Review & Merge / PR"]:::gate
```

## Quick Start

**Prerequisites:** Node.js 22+ · Git

```bash
# One-line global install (macOS / Linux — installs `forge` and `forgecli` via npm -g)
curl -fsSL https://raw.githubusercontent.com/jonaxio/forge/master/install.sh | sh

forge --daemon   # start Forge in background (or run `forge` in foreground)
```

> Also installable directly via `npm install -g @jonaxio/forge` (npm registry) or `npm install -g https://github.com/jonaxio/forge/releases/latest/download/forge-npm.tgz` (GitHub Releases; append `--allow-scripts=better-sqlite3` if npm 11 `strict-allow-scripts` is enabled). Persistent SQLite data is stored under `~/.forge/` and survives global upgrades.

Open **[http://localhost:8666](http://localhost:8666)** — both the React Web console and Hono API share one port (health check: `/api/health`).

1. Open **Settings → Model settings** to enable an installed Local Agent CLI or add a Model API key.
2. Create a **Project** (bind an existing Git repo or let Forge create a workspace under `~/.forge/workspaces/`).
3. Start a thread in **Task Mode** or draft a goal in **Workflow Mode**.

In **New Requirement**, enter a goal and press Ctrl/⌘ + Enter to start. Select **Preview before running** to review the plan first. Expand **Workflow and title** for a template or custom name. Forge uses the project’s smart-team preferences and model capability tiers to suggest an agent. You can override the choice before starting or per task in the plan. Delivery still waits for acceptance.

**Settings → Model settings → Edit → Capability tier** defaults to Auto. Forge matches model IDs against a bundled [benchmark snapshot](docs/task-collaboration.md#能力档位) and uses Standard for unknown models. The server checks public leaderboards weekly without sending your model or project data. Set `FORGE_MODEL_CATALOG_UPDATES=0` to use only the bundled snapshot. Manual choices stay fixed. Reasoning effort is independent.

### Delivery review, browser checks and agent evaluation

Open **Delivery review** on a Requirement to inspect the latest node checks, missing evidence and upstream changes. Use **View evidence** for outputs, reviews and retries. Verification and acceptance are separate.

In Task settings, set a local preview URL and one browser step per line, for example `click: #filter` followed by `visible: #results`. Use test data. Each check runs on desktop and mobile. Isolated Tasks can start a dedicated preview service. Project memory suggests disabled drafts from accepted work.

Use `forge replay <config.json>` to compare local agents on a historical snapshot and `forge pr-watch <config.json>` to follow an accepted Task's GitHub PR. Both run trusted commands and can incur model costs. See [configuration and review gates](docs/delivery.md).

### Project memory and visual workflows

In **Manage Projects → Edit Project → Project memory**, add notes about conventions, decisions or lessons from completed Tasks. Optionally select a completed Task as the source. Save the Project to persist changes. Enabled notes go to the selected agent during Requirement planning and Task execution. Comma-separated keywords match substrings of the title or body, ignoring case. Matching notes come first, followed by notes without keywords, up to 3,000 characters of note text per request. Keep secrets out. Disabling or removing a note cannot erase previous agent conversations.

In **Templates**, choose **New Workflow** or **Edit a copy**. Add a node after the selected one. Drag a predecessor onto another node to toggle the dependency, or use the checkboxes. Remove all predecessors to start a parallel branch. Select multiple predecessors to join branches. Configure instructions, outputs, verification commands, retries and review before saving. Copies preserve the original template. Use source import for advanced artifact declarations or multiple Skills on a node.

<details>
<summary><strong>Everyday <code>forge</code> CLI commands</strong></summary>

```bash
forge doctor                   # inspect Node, SQLite path, Web assets & local Agent CLIs
forge --daemon                 # start Forge in background on http://127.0.0.1:8666
forge status                   # check health and PID
forge logs                     # view recent logs
forge stop                     # safely stop when no tasks/workflows are running
forge run "Add metrics API and UI" --agents codex,agy --mode development --wait
forge task status <taskId>     # inspect progress, scopes, checks and review link
forge task diff <taskId>       # inspect isolated worktree diff
forge mcp                      # start stdio MCP server (connect from agy, Codex, Claude Code)
```

In **Parallel development**, worker paths can be left blank to auto-partition non-overlapping scopes at launch, or previewed and edited first via **Auto-split paths**. `forge mcp` exposes read/delegate/status/diff/followup/cancel tools while keeping final acceptance and main-worktree merge behind human review.

</details>

<details>
<summary><strong>Run from source &amp; multi-instance <code>./forge.sh</code> management</strong></summary>

Requires **Node.js 22+**, **pnpm 9+**, **Git** (`lsof` on macOS/Linux for `./forge.sh`):

```bash
git clone https://github.com/jonaxio/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # or ./forge.sh for the interactive instance menu
./forge.sh status              # inspect all configured instances
./forge.sh start main --watch  # run in foreground watch mode
./forge.sh restart main        # rebuild and restart local checkout
./forge.sh logs main           # tail recent server logs
./forge.sh stop main           # safely stop when idle
```

For multi-instance setup (`main` + managed `launchd`/`systemd` `dev` instance), shared SQLite migration, diagnostic logs, and `forgecli`, see the **[Operations Guide](./docs/operations.md)** (Chinese).

</details>

## Visual Tour & `.wf` Workflows

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/assets/forge-control-room-en.webp" alt="Forge Workflow Mode overview showing Requirements and Linked Tasks" width="100%" />
      <p align="center"><sub><strong>Workflow Mode</strong> — Turn goals into editable plans, parallel tasks, and verifiable deliverables.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/assets/forge-workflows-en.webp" alt="Forge visual DAG Workflow Preview for the Software Change template" width="100%" />
      <p align="center"><sub><strong>Declarative <code>.wf</code> DAGs</strong> — 6 built-in templates with visual DAG preview, Skills, and review gates.</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong>See an example <code>.wf</code> workflow definition</strong></summary>

```yaml
name: "Software change"
scope: task
version: "1.1"
inputs:
  - { id: task, type: task, required: true }
skills:
  - { id: planning, ref: "skill:implementation-planning" }
  - { id: coding, ref: "skill:code-change" }
  - { id: verification, ref: "skill:verification" }
artifacts:
  - { id: plan, type: markdown, path: plan.md }
  - { id: patch, type: patch, path: diff.patch }
  - { id: verification, type: report, path: verification.md }
nodes:
  - id: plan
    type: implementation-plan
    uses: [skill:planning]
    inputs: [task]
    outputs: [{ artifact: plan }]
    exit:
      maxRetries: 1
      review: model
      criteria:
        - Plan names target files, risks, and the narrow verification path.
  - id: implement
    type: code-change
    dependsOn: plan
    uses: [skill:coding]
    inputs: [artifact:plan]
    outputs: [{ artifact: patch }]
    exit:
      maxRetries: 2
      review: model
      criteria:
        - Patch implements the Task without unrelated refactors.
  - id: verify
    type: test-and-typecheck
    dependsOn: implement
    uses: [skill:verification]
    inputs: [artifact:patch]
    outputs: [{ artifact: verification }]
    exit:
      maxRetries: 1
      review: model
      criteria:
        - Verification output lists commands run and any skipped checks.
```

</details>

## Supported Agents & Providers

| Local Agent CLIs (10 presets + Custom) | Model API Providers (10 built-in) |
| --- | --- |
| **Claude Code** (`claude`) — streaming + session resume | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — streaming + session resume + quota | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — streaming + session resume + quota | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — streaming + session resume | **Ollama** (local) · **LM Studio** (local) |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **Custom CLI** | **OpenAI-compatible** endpoints |

## Architecture

Forge bundles the React Web console and Hono HTTP/SSE server into a single self-hosted origin backed by local SQLite.

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["Web Console (:8666)"]
    Web["React UI · Task & Workflow Modes"]:::ui
  end

  subgraph ControlPlane["Forge Control Plane (Hono)"]
    API["HTTP API & SSE Stream"]:::engine
    Orch["DAG Runner & Bounded Repair Loop"]:::engine
    DB[("Local SQLite")]:::store
  end

  subgraph Execution["Execution Plane"]
    WT["Git Worktrees & 3-Way Merge"]:::exec
    CLI["10+ Local Agent CLIs"]:::exec
    LLM["10 Model API Providers"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

Deep dives: [ARCHITECTURE.md](./ARCHITECTURE.md) · [Docs Index](./docs/README.md) · [Operations](./docs/operations.md) (Chinese) · [Efficiency Benchmark](./docs/efficiency.md) (Chinese) · [ADRs](./docs/adr/README.md) (Chinese)

<details>
<summary><strong>Repository layout</strong></summary>

| Path | Responsibility |
| --- | --- |
| `apps/forge` | Integrated Web console, Hono API server, orchestration & execution |
| `apps/forgecli` | Standalone local Agent discovery, registration, and diagnostics CLI |
| `packages/core` | `.wf` parser, DAG planner, CLI presets, and workflow domain logic |
| `packages/db` | SQLite schema, migrations, and Drizzle repositories |
| `packages/sdk` | Typed TypeScript API client |
| `packages/ui` | Shared React design system components |
| `skills` / `examples` | Built-in Forge Skills and sample workspaces (`dogfood-calculator`) |

</details>

## Configuration & Security

| Environment Variable | Description | Default |
| --- | --- | --- |
| `PORT` | API and bundled Web server port | `8666` |
| `FORGE_HOST` | Listen address (loopback by default) | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | Auth token (required for non-loopback) | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | Path to SQLite database file | `~/.forge/forge.sqlite` (global/release) or `apps/forge/.forge/forge.sqlite` (source) |
| `FORGE_WORKFLOWS_ROOT` | Global `.wf` templates directory | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | Override built Web assets directory | bundled app assets |

> **Security Boundary**: Forge is an actively evolving, single-user self-hosted platform backed by local SQLite. Always place TLS and access controls in front of non-loopback deployments and protect your SQLite file and host account. See [SECURITY.md](./SECURITY.md) for vulnerability reporting.

### Direct Task timeouts

For a direct Task's primary Local CLI agent, the node timeout measures inactivity (600 seconds by default). New output or a changed execution trace resets the timer. The Workflow Run duration limit (3600 seconds by default) still counts from the start of the run, including retries. Explicit node timeouts remain fixed. Automations use their own timeout and permissions. Continuing a report as a Task uses the Task settings.

### Codex automation permissions

In **Automations**, choose **Act automatically** with Codex CLI. New automations in this mode default to **Full access**. Selecting permissions and saving authorizes manual and scheduled runs in the displayed workspace. Report and review runs stay read-only. The default for ordinary Tasks is unchanged.

| Execution permissions | `config.codexSandbox` | Shell access |
| --- | --- | --- |
| Full access (default) | `danger-full-access` | Disables the Codex sandbox. Commands can modify files outside the workspace and access credentials available to the host account. Use only for trusted goals. |
| Workspace access | `workspace-write-network` | Allows workspace edits, network access and local listeners. The sandbox can restrict Git commits and Skill sync in protected directories. |

The automation list and detail view show the permissions for the next run. Older automations without a saved Codex permission level stay offline until edited. Select **Full access** or **Workspace access** and click **Save** to apply the change. Saving preserves the paused state and past run reports. Automatic approval controls prompts separately from the sandbox.

Before each run Forge verifies the authorized directory, executor and conflicting CLI flags. The agent checks the goal's prerequisites inside its execution environment before acting, including connectivity, browser startup and write permissions. Full access is still subject to host permissions and available credentials.

Reports use a JSON `status` of `succeeded`, `partial`, `blocked` or `failed` alongside `summary` and optional `findings`. Use `partial` for completed work with gaps and `blocked` when the environment prevents execution. Both trigger change notifications even without new findings. Continuing a partial report creates a direct Task awaiting confirmation. Continuing a blocked or failed report creates a failed Task that you can retry. The Task keeps the report, trace and any saved CLI session and uses the Task's execution settings.

Selecting a run in automation history marks its report as read and keeps it open, including when the Unread filter is active. Copy the address to reopen that report directly, or use the browser's Back and Forward buttons to revisit reports.

When you continue an unfinished report as a Task, automation history shows when that Task is running, awaiting confirmation or completed. The original result and logs stay with the report. Completing the linked Task removes the report from **Incomplete**. A Task created for a single finding only tracks that finding.

New automations and runs use separate numeric ID sequences in each workspace database, for example `/tasks?project=letsplay&automation=2&run=14`. Existing links keep their original IDs. The run ID spans all automations, so it can differ from the history number shown within one automation.

## Development & Contributing

```bash
pnpm test          # unit & script tests
pnpm typecheck     # TypeScript checks across the monorepo
pnpm lint          # ESLint + module boundary rules
pnpm build         # full Turborepo build
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) (including Playwright E2E setup) and [CHANGELOG.md](./CHANGELOG.md).

If Forge helps you spend less time babysitting agents and more time shipping verified work, consider **starring the repository** — issues, `.wf` templates, Skills, and PRs are always welcome.

## License

Licensed under the [Apache License 2.0](./LICENSE).
