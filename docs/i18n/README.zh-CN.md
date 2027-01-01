<div align="center">
  <img src="../../apps/forge/web/public/brand/forge.svg" alt="Forge 标志" width="92" />
  <h1>Forge</h1>
  <p><strong>给 Forge 一个目标，回来验收结果。</strong></p>
  <p>
    自托管 AI 工作编排控制平面，统一调度各类编码 Agent 与模型 API。<br />
    把简短目标拆解为可验证任务，并行驱动 10+ 本地 CLI 与大模型供应商，基于验证证据安心验收产物。
  </p>

  <p>
    <a href="https://github.com/jonaxio/forge/stargazers"><img src="https://img.shields.io/github/stars/jonaxio/forge?style=flat-square&logo=github&color=ff7b29" alt="GitHub Stars" /></a>
    <a href="https://github.com/jonaxio/forge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonaxio/forge/ci.yml?branch=master&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square" alt="Apache-2.0 License" /></a>
    <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/TypeScript-5.7%2B-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Self--Hosted-SQLite-0f172a?style=flat-square&logo=sqlite&logoColor=white" alt="Self-Hosted SQLite" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <strong>简体中文</strong> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.de.md">Deutsch</a>
  </p>
</div>

---

<p align="center">
  <img src="../assets/forge-task-mode-zh-CN.webp" alt="Forge 任务模式界面：独立 Git worktree 验证证据与侧边栏本地 CLI 额度监控" width="100%" />
</p>

## 为什么选择 Forge？

在零散的终端标签页里跑编码 Agent 适合单次问答，但一旦涉及多步骤目标、并行任务、自动验证修复、额度控制和代码审查，人就会沦为「盯着 Agent 干活的保姆」。**Forge** 架设在你现有的本地 CLI 与模型 API 之上，提供**单端口、自托管的工作编排控制平面**：

- **双工作模式，一个工作台** — 用**任务模式**处理日常开发（单条消息最多 4 张图片、只读巡检、随时切换 Agent），或用**工作流模式**交付完整目标（拆解计划 → 执行验证 → 验收产物），并按需开启 **Auto-Loop**。
- **有界自动修复，拒绝失控死循环** — 将失败的验证命令反馈给 Agent，在明确的预算与重试次数内自动修复复验；严格区分「执行完成」与「人工验收通过」。
- **Git Worktree 隔离与安全三方合并** — 在独立 worktree 中并行开发，不污染当前工作区；验收前查看完整 Diff、安全执行三方合并，并支持一键发布 GitHub PR。
- **声明式 `.wf` 工作流与自动发现 Skill** — 用可纳入 Git 的 YAML/JSON 定义串行或并行（`∥`）DAG 流程，内置 6 套系统模板与评审关卡，自动发现 `.forge/skills`、`.agents/skills` 与 `.claude/skills`。
- **统一调度已有 Agent，自带额度与容灾** — 同时编排 **10+ 本地 CLI** 与 **10 种模型 API 供应商**，内置本地 CLI 实时额度看板、定时自动化、成本质量统计与基于 SQLite 的断点续跑。

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. 提出目标"]:::goal --> P["2. 拆解计划 / .wf DAG"]:::step
  P --> E["3. 独立 Worktree 执行"]:::step
  E --> V{"4. 验证是否通过?"}:::check
  V -->|"预算内自动修复"| E
  V -->|"附带验证证据"| A["5. 人工验收与合并 / PR"]:::gate
```

## 快速开始

**环境要求：** Node.js 22+ · Git

```bash
# 一行命令全局安装（macOS / Linux，通过 npm -g 安装 `forge` 与 `forgecli`）
curl -fsSL https://raw.githubusercontent.com/jonaxio/forge/master/install.sh | sh

forge --daemon   # 后台启动 Forge（或直接运行 `forge` 前台启动）
```

> 也可直接通过 `npm install -g @jonaxio/forge`（npm 仓库）或 `npm install -g https://github.com/jonaxio/forge/releases/latest/download/forge-npm.tgz`（GitHub Releases；若开启了 npm 11 `strict-allow-scripts` 请附加 `--allow-scripts=better-sqlite3`）全局安装。SQLite 数据默认保存在 `~/.forge/` 下，升级不会丢失数据。

打开 **[http://localhost:8666](http://localhost:8666)** — Web 控制台与 Hono API 共用同一端口（健康检查：`/api/health`）。

1. 进入 **设置 → 模型配置**，启用本机已安装的 Agent CLI 或添加模型 API 密钥。
2. 创建一个**项目**（绑定现有 Git 仓库，或由 Forge 在 `~/.forge/workspaces/` 下自动创建目录）。
3. 在**任务模式**发起日常任务，或在**工作流模式**创建一个目标体验完整拆解与验收。

在**项目管理 → 编辑项目 → 项目长期记忆**中记录项目约定、决策或经验，可选择本项目已完成的任务作为来源。保存项目后，Forge 在需求规划和任务执行时向所选 Agent 提供启用的记忆。多个关键词用逗号分隔，标题或正文包含任一关键词即可匹配，忽略大小写。优先选取命中条目，再补充未设关键词的条目，每次最多 3,000 个正文字符。请勿填写密钥。停用或移除记忆无法撤回已发送的对话。

在**工作流模板**中选择**新建模板**或**可视化编辑副本**。新增节点默认依赖选中的节点。将前置节点拖到目标节点上可添加或取消依赖，也可直接勾选前置节点。清空依赖可创建并行分支，选择多个前置节点可汇合分支。逐个设置指令、产物、验证命令、重试和评审方式后保存。副本不会覆盖原模板，复杂产物声明和多技能组合可通过源码导入调整。

在**创建需求**中写下目标，按 Ctrl/⌘ + Enter 即可启动。勾选**执行前先看方案**可先查看计划，展开**工作流与名称**可指定模板和标题。Forge 参考项目智能团队的偏好与模型能力档位推荐 Agent。可在启动前手动指定 Agent，也可在计划中逐项调整。执行结束后仍由你验收。

在**设置 → 模型配置 → 编辑 → 能力档位**中查看[自动推荐依据](../task-collaboration.md#能力档位)，也可固定为轻量、标准或强力。无法识别模型时使用标准档。服务端每周检查公开榜单，不上传模型配置或项目数据。设置 `FORGE_MODEL_CATALOG_UPDATES=0` 可仅使用内置快照。推理强度单独设置。

<details>
<summary><strong>常用全局 <code>forge</code> CLI 命令</strong></summary>

```bash
forge doctor                   # 检查 Node、SQLite 路径、Web 静态资源与本机 Agent CLI
forge --daemon                 # 后台启动 Forge（默认 http://127.0.0.1:8666）
forge status                   # 查看运行状态与 PID
forge logs                     # 查看最近日志
forge stop                     # 空闲时安全停止服务
```

</details>

<details>
<summary><strong>从源码运行与 <code>./forge.sh</code> 多实例管理</strong></summary>

源码模式需要 **Node.js 22+**、**pnpm 9+**、**Git**（macOS / Linux 下使用 `./forge.sh` 需安装 `lsof`）：

```bash
git clone https://github.com/jonaxio/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # 或直接执行 ./forge.sh 打开交互式实例菜单
./forge.sh status              # 查看所有已配置实例状态
./forge.sh start main --watch  # 前台热重载模式启动
./forge.sh restart main        # 重新构建并重启本地源码实例
./forge.sh logs main           # 查看最近服务日志
./forge.sh stop main           # 安全停止（存在运行中任务时自动保护）
```

如需多实例部署（`main` + `launchd`/`systemd` 托管 `dev` 实例）、共享 SQLite 迁移、诊断日志导出与 `forgecli` 工具，请参阅 **[运维与实例管理指南](../operations.md)**。

</details>

## 交付验收与回放

从需求展开「交付验收报告」查看最新节点检查、产物和证据缺口。在任务设置的本地预览中填写浏览器操作和断言。在项目管理中审核来自已验收任务的记忆草稿。通过 `forge replay` 对比历史任务上的模型表现，通过 `forge pr-watch` 跟进已发布的 PR。[配置与操作说明](../delivery.md)

## 界面导览与 `.wf` 工作流

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="../assets/forge-control-room-zh-CN.webp" alt="Forge 工作流模式概览页：需求列表、进度与关联任务" width="100%" />
      <p align="center"><sub><strong>工作流模式</strong> — 将简短目标转化为可编辑计划、并行任务与可验证产物。</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="../assets/forge-workflows-zh-CN.webp" alt="Forge 可视化 DAG 工作流预览：代码编写模板" width="100%" />
      <p align="center"><sub><strong>声明式 <code>.wf</code> DAG</strong> — 内置 6 套开箱即用模板，支持可视化预览、Skill 注入与评审关卡。</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong>查看 <code>.wf</code> 工作流模板示例</strong></summary>

```yaml
name: "代码编写模板"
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
        - 计划列出要修改的文件、主要风险和必要的验证步骤。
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
        - 补丁精准实现任务目标，不做无关重构。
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
        - 验证输出明确列出执行的命令与跳过项说明。
```

</details>

## 支持的 Agent 与模型供应商

| 本地 Agent CLI（10 个内置预设 + 自定义） | 模型 API 供应商（10 个内置） |
| --- | --- |
| **Claude Code** (`claude`) — 流式输出 + 会话续跑 | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — 流式输出 + 会话续跑 + 额度监控 | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — 流式输出 + 会话续跑 + 额度监控 | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — 流式输出 + 会话续跑 | **Ollama**（本地）· **LM Studio**（本地） |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **自定义 CLI** | **OpenAI 兼容接口** |

## 系统架构

Forge 将 React 控制台与 Hono HTTP/SSE 后端打包为单源自托管服务，默认使用本地 SQLite 持久化。

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["Web 控制台 (:8666)"]
    Web["React 界面 · 任务模式 & 工作流模式"]:::ui
  end

  subgraph ControlPlane["Forge 控制平面 (Hono)"]
    API["HTTP API & SSE 事件流"]:::engine
    Orch["DAG 调度器与有界修复循环"]:::engine
    DB[("本地 SQLite")]:::store
  end

  subgraph Execution["执行平面"]
    WT["Git Worktree 与三方合并"]:::exec
    CLI["10+ 本地 Agent CLI"]:::exec
    LLM["10 种模型 API 供应商"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

深入文档：[系统架构](../../ARCHITECTURE.md) · [文档导航](../README.md) · [运维指南](../operations.md) · [效率基准](../efficiency.md) · [架构决策 ADR](../adr/README.md)

<details>
<summary><strong>仓库目录结构</strong></summary>

| 目录 | 职责 |
| --- | --- |
| `apps/forge` | 一体化 Web 控制台、Hono API 服务、编排与执行引擎 |
| `apps/forgecli` | 独立的本地 Agent 发现、注册与诊断 CLI 工具 |
| `packages/core` | `.wf` 解析器、DAG 规划、CLI 预设与工作流领域逻辑 |
| `packages/db` | SQLite 数据表定义、迁移与 Drizzle 数据访问层 |
| `packages/sdk` | 强类型 TypeScript API 客户端 |
| `packages/ui` | 共享 React 设计系统组件库 |
| `skills` / `examples` | 内置 Forge Skills 与示例工作区（`dogfood-calculator`） |

</details>

## 配置与安全边界

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `PORT` | API 与内置 Web 控制台端口 | `8666` |
| `FORGE_HOST` | 服务监听地址（默认仅本机回环） | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | 访问令牌（非回环监听时强制校验） | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | SQLite 数据库文件路径 | `~/.forge/forge.sqlite`（全局/发布包）或 `apps/forge/.forge/forge.sqlite`（源码） |
| `FORGE_WORKFLOWS_ROOT` | 全局 `.wf` 工作流模板目录 | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | 自定义已构建 Web 静态资源目录 | 应用内置静态资源 |

> **安全边界**：Forge 面向可信单用户自托管环境，当前基于本地 SQLite 持久化。如需非本机访问，请务必在反向代理层配置 TLS 与访问控制，并保护 SQLite 文件及宿主机账号。安全披露请见 [SECURITY.md](../../SECURITY.md)。

## 本地开发与贡献

```bash
pnpm test          # 单元测试与脚本测试
pnpm typecheck     # 全仓库 TypeScript 类型检查
pnpm lint          # ESLint 与模块边界规范检查
pnpm build         # Turborepo 全量构建
```

完整开发流程与 Playwright E2E 说明请见 [CONTRIBUTING.md](../../CONTRIBUTING.md)，更新日志见 [CHANGELOG.md](../../CHANGELOG.md)。

如果 Forge 帮你减少了盯着 Agent 干活的时间、让 AI 交付更可控可验证，欢迎点一颗 **⭐ Star** —— 也欢迎提交 Issue、`.wf` 模板、Skill 集成与 PR。

## 开源协议

基于 [Apache License 2.0](../../LICENSE) 开源。
