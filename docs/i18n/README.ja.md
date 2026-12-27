<div align="center">
  <img src="../../apps/forge/web/public/brand/forge.svg" alt="Forge ロゴ" width="92" />
  <h1>Forge</h1>
  <p><strong>目標を Forge に渡して、あとは結果をレビューするだけ。</strong></p>
  <p>
    コーディングエージェントとモデル API のためのセルフホスト型 AI ワークオーケストレーション制御プレーン。<br />
    短い要件を検証済みタスクへと変換し、10 以上のローカル CLI と LLM プロバイダーを並列実行して、根拠付きで成果物を検収できます。
  </p>

  <p>
    <a href="https://github.com/jonaxliang/forge/stargazers"><img src="https://img.shields.io/github/stars/jonaxliang/forge?style=flat-square&logo=github&color=ff7b29" alt="GitHub Stars" /></a>
    <a href="https://github.com/jonaxliang/forge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonaxliang/forge/ci.yml?branch=master&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square" alt="Apache-2.0 License" /></a>
    <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/TypeScript-5.7%2B-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Self--Hosted-SQLite-0f172a?style=flat-square&logo=sqlite&logoColor=white" alt="Self-Hosted SQLite" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <strong>日本語</strong> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.de.md">Deutsch</a>
  </p>
</div>

---

<p align="center">
  <img src="../assets/forge-task-mode-en.webp" alt="Forge タスクモード：独立した Git worktree での検証結果とローカル CLI クォータ表示" width="100%" />
</p>

## なぜ Forge なのか？

複数のターミナルタブでコーディングエージェントを個別に動かす方法は単発のプロンプトには便利ですが、複数ステップの目標、並列タスク、検証と修正のループ、利用クォータ管理、コードレビューが絡むとすぐに破綻します。**Forge** は既存の CLI やモデル API の上に配置される**単一ポート・セルフホスト型の制御プレーン**です：

- **2 つのモードを 1 つのワークスペースで** — 日常開発向けの軽快な **タスクモード**（画像添付最大 4 枚、読み取り専用調査、スレッド途中でのエージェント切替）と、構造化デリバリー向けの **ワークフローモード**（任意で **Auto-Loop** 対応）を統合。
- **上限付きの自動修復、暴走しない設計** — 失敗した検証コマンドをエージェントへ返し、明示的なリトライ上限と予算内で再検証。実行完了と人間の検収は厳密に分離されます。
- **Git Worktree 隔離と安全な 3-Way マージ** — 現在の作業ツリーを汚さずに独立した worktree で開発し、差分確認・安全なマージ・任意の GitHub PR 作成まで完結。
- **宣言的 `.wf` ワークフローと Skill 自動検出** — 6 種の組み込みテンプレート、レビューゲート、Git 管理可能な直列/並列（`∥`）DAG パイプラインに加え、`.forge/skills`・`.agents/skills`・`.claude/skills` を自動検出。
- **既存エージェントを総動員、クォータ監視と再開機能も標準装備** — **10 以上のローカル CLI** と **10 のモデル API プロバイダー**を統合管理し、リアルタイムの CLI クォータ表示、定期自動化、コスト/品質分析、SQLite からの安全な再開を提供。

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. 目標"]:::goal --> P["2. 計画 / .wf DAG"]:::step
  P --> E["3. 独立 Worktree 実行"]:::step
  E --> V{"4. 検証に合格?"}:::check
  V -->|"予算内で自動修復"| E
  V -->|"検証根拠付き"| A["5. 人間レビュー & マージ / PR"]:::gate
```

## クイックスタート

**前提条件:** Node.js 22+ · Git

```bash
# ワンラインでグローバルインストール（macOS / Linux — npm -g で `forge` と `forgecli` を導入）
curl -fsSL https://raw.githubusercontent.com/jonaxliang/forge/master/install.sh | sh

forge --daemon   # バックグラウンドで起動（フォアグラウンドは `forge`）
```

> `npm install -g @jonaxliang/forge`（npm レジストリ）または `npm install -g https://github.com/jonaxliang/forge/releases/latest/download/forge-npm.tgz`（GitHub Releases）でも直接インストールできます。SQLite データは `~/.forge/` に保存され、アップグレードしても保持されます。

**[http://localhost:8666](http://localhost:8666)** を開きます — React Web コンソールと Hono API が同一ポートで稼働します（ヘルスチェック: `/api/health`）。

1. **Settings → Model settings** でインストール済みのローカル Agent CLI を有効化するか、モデル API キーを追加。
2. **Project** を作成（既存の Git リポジトリを紐付けるか、`~/.forge/workspaces/` 配下に新規作成）。
3. **タスクモード**でスレッドを開始するか、**ワークフローモード**で目標を作成。

<details>
<summary><strong>ソースからの実行と <code>./forge.sh</code> マルチインスタンス管理</strong></summary>

ソース実行には **Node.js 22+**、**pnpm 9+**、**Git**（macOS/Linux の `./forge.sh` には `lsof`）が必要です：

```bash
git clone https://github.com/jonaxliang/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # 対話式メニューは ./forge.sh
./forge.sh status              # 設定済みインスタンスの状態一覧
./forge.sh start main --watch  # フォアグラウンドのウォッチモード起動
./forge.sh restart main        # ローカルソースを再ビルドして再起動
./forge.sh logs main           # 最新のサーバーログを表示
./forge.sh stop main           # アイドル時に安全停止
```

マルチインスタンス運用（`main` + `launchd`/`systemd` 管理の `dev`）、共有 SQLite 移行、診断ログ出力、`forgecli` の詳細は **[運用ガイド](../operations.md)**（中国語）を参照してください。

</details>

## ビジュアルツアーと `.wf` ワークフロー

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="../assets/forge-control-room-en.webp" alt="Forge ワークフローモード概要：要件と関連タスク一覧" width="100%" />
      <p align="center"><sub><strong>ワークフローモード</strong> — 目標を編集可能な計画・並列タスク・検証済み成果物へ展開。</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="../assets/forge-workflows-en.webp" alt="Forge ビジュアル DAG ワークフロープレビュー：Software Change テンプレート" width="100%" />
      <p align="center"><sub><strong>宣言的 <code>.wf</code> DAG</strong> — 6 種の組み込みテンプレート、DAG プレビュー、Skill 連携、レビューゲート。</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong><code>.wf</code> ワークフロー定義の例を見る</strong></summary>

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

## 対応エージェントとプロバイダー

| ローカル Agent CLI（10 プリセット + カスタム） | モデル API プロバイダー（10 種組み込み） |
| --- | --- |
| **Claude Code** (`claude`) — ストリーミング + セッション再開 | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — ストリーミング + セッション再開 + クォータ | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — ストリーミング + セッション再開 + クォータ | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — ストリーミング + セッション再開 | **Ollama**（ローカル）· **LM Studio**（ローカル） |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **カスタム CLI** | **OpenAI 互換エンドポイント** |

## アーキテクチャ

Forge は React Web コンソールと Hono HTTP/SSE サーバーを単一オリジンに統合し、ローカル SQLite で永続化します。

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["Web コンソール (:8666)"]
    Web["React UI · タスク & ワークフロー"]:::ui
  end

  subgraph ControlPlane["Forge 制御プレーン (Hono)"]
    API["HTTP API & SSE ストリーム"]:::engine
    Orch["DAG ランナー & 上限付き修復ループ"]:::engine
    DB[("ローカル SQLite")]:::store
  end

  subgraph Execution["実行プレーン"]
    WT["Git Worktree & 3-Way マージ"]:::exec
    CLI["10+ ローカル Agent CLI"]:::exec
    LLM["10 モデル API プロバイダー"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

詳細ドキュメント: [ARCHITECTURE.md](../../ARCHITECTURE.md) · [ドキュメント一覧](../README.md) · [運用ガイド](../operations.md)（中国語） · [効率ベンチマーク](../efficiency.md)（中国語） · [ADR](../adr/README.md)（中国語）

<details>
<summary><strong>リポジトリ構成</strong></summary>

| パス | 役割 |
| --- | --- |
| `apps/forge` | 統合 Web コンソール、Hono API サーバー、オーケストレーションと実行基盤 |
| `apps/forgecli` | ローカル Agent 検出・登録・診断用スタンドアロン CLI |
| `packages/core` | `.wf` パーサー、DAG プランナー、CLI プリセット、ドメインロジック |
| `packages/db` | SQLite スキーマ、マイグレーション、Drizzle リポジトリ |
| `packages/sdk` | 型付き TypeScript API クライアント |
| `packages/ui` | 共有 React デザインシステムコンポーネント |
| `skills` / `examples` | 組み込み Forge Skills とサンプルワークスペース（`dogfood-calculator`） |

</details>

## 設定とセキュリティ

| 環境変数 | 説明 | デフォルト |
| --- | --- | --- |
| `PORT` | API および組み込み Web サーバーのポート | `8666` |
| `FORGE_HOST` | バインドアドレス（既定はループバック） | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | 認証トークン（非ループバック時は必須） | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | SQLite データベースファイルのパス | `apps/forge/.forge/forge.sqlite` |
| `FORGE_WORKFLOWS_ROOT` | グローバル `.wf` テンプレートディレクトリ | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | ビルド済み Web アセットの格納先を上書き | アプリ同梱アセット |

> **セキュリティ境界**: Forge は現在活発に開発中のシングルユーザー向けセルフホスト基盤（ローカル SQLite）です。非ループバック環境で公開する場合は必ず前段に TLS とアクセス制御を配置し、SQLite ファイルとホストアカウントを保護してください。脆弱性報告は [SECURITY.md](../../SECURITY.md) をご覧ください。

## 開発とコントリビューション

```bash
pnpm test          # ユニット・スクリプトテスト
pnpm typecheck     # モノレポ全体の TypeScript 型チェック
pnpm lint          # ESLint + モジュール境界ルール
pnpm build         # Turborepo フルビルド
```

Playwright E2E 手順を含む詳細は [CONTRIBUTING.md](../../CONTRIBUTING.md) と [CHANGELOG.md](../../CHANGELOG.md) をご覧ください。

Forge がエージェントの見守り時間を減らし、検証済みデリバリーに役立ったなら、ぜひ **⭐ Star** で応援してください。Issue・`.wf` テンプレート・Skill・PR を歓迎します。

## ライセンス

[Apache License 2.0](../../LICENSE) の下で公開されています。
