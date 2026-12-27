<div align="center">
  <img src="../../apps/forge/web/public/brand/forge.svg" alt="Forge Logo" width="92" />
  <h1>Forge</h1>
  <p><strong>Gib Forge ein Ziel. Komm zurück, um die Ergebnisse abzunehmen.</strong></p>
  <p>
    Self-hosted Control Plane für KI-Arbeitsorchestrierung mit Coding-Agents und Modell-APIs.<br />
    Zerlege kurze Ziele in verifizierte Tasks, betreibe über 10 lokale CLIs &amp; LLM-Anbieter parallel und nimm Ergebnisse auf Basis echter Prüfbelege ab.
  </p>

  <p>
    <a href="https://github.com/jonaxliang/forge/stargazers"><img src="https://img.shields.io/github/stars/jonaxliang/forge?style=flat-square&logo=github&color=ff7b29" alt="GitHub Stars" /></a>
    <a href="https://github.com/jonaxliang/forge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonaxliang/forge/ci.yml?branch=master&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square" alt="Apache-2.0 Lizenz" /></a>
    <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/TypeScript-5.7%2B-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Self--Hosted-SQLite-0f172a?style=flat-square&logo=sqlite&logoColor=white" alt="Self-Hosted SQLite" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.fr.md">Français</a> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.es.md">Español</a> ·
    <strong>Deutsch</strong>
  </p>
</div>

---

<p align="center">
  <img src="../assets/forge-task-mode-en.webp" alt="Forge Task-Modus mit isolierter Git-Worktree-Verifikation und Live-CLI-Kontingenten" width="100%" />
</p>

## Warum Forge?

Coding-Agents in verstreuten Terminal-Tabs auszuführen funktioniert für einzelne Prompts, stößt aber sofort an Grenzen, sobald mehrstufige Ziele, parallele Agents, Verifikationsschleifen, Kontingentlimits und Code-Reviews zusammenkommen. **Forge** legt sich als **Single-Port Self-Hosted Control Plane** über deine bestehenden CLIs und Modell-APIs:

- **Zwei Modi, ein Workspace** — Nutze den **Task-Modus** für schnelle Alltags-Threads (bis zu 4 Bildanhänge, Nur-Lese-Exploration, Agent-Wechsel mitten im Thread) oder den **Workflow-Modus** für strukturierte Lieferung mit optionalem **Auto-Loop**.
- **Begrenzte Selbstreparatur statt Endlosschleifen** — Gibt fehlgeschlagene Prüfkommandos innerhalb expliziter Retry- und Budgetgrenzen zurück und trennt Ausführung strikt von menschlicher Abnahme.
- **Git-Worktree-Isolation & sicherer 3-Way-Merge** — Entwickle in isolierten Worktrees ohne dein Arbeitsverzeichnis zu verändern, prüfe Diffs, merge sauber und erstelle optional GitHub-PRs.
- **Deklarative `.wf`-Workflows & Auto-Discovery für Skills** — Versioniere sequenzielle oder parallele (`∥`) DAG-Pipelines in Git mit 6 integrierten Vorlagen, Review-Gates und automatischer Skill-Erkennung (`.forge/skills`, `.agents/skills`, `.claude/skills`).
- **Alle vorhandenen Agents vereint, inkl. Kontingente & Recovery** — Orchestriere **10+ lokale CLIs** und **10 Modell-API-Anbieter** mit Live-Kontingentbalken, geplanten Automatisierungen, Kosten-/Qualitätsanalyse und absturzsicherer Wiederaufnahme aus SQLite.

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. Ziel"]:::goal --> P["2. Plan / .wf-DAG"]:::step
  P --> E["3. Isolierter Worktree-Lauf"]:::step
  E --> V{"4. Checks bestanden?"}:::check
  V -->|"Retry im Budget"| E
  V -->|"Verifizierte Belege"| A["5. Human Review & Merge / PR"]:::gate
```

## Schnellstart

**Voraussetzungen:** Node.js 22+ · Git

```bash
# Globale Einzeiler-Installation (macOS / Linux — installiert `forge` und `forgecli` via npm -g)
curl -fsSL https://raw.githubusercontent.com/jonaxliang/forge/master/install.sh | sh

forge --daemon   # Forge im Hintergrund starten (oder `forge` im Vordergrund)
```

> Alternativ direkt per `npm install -g @jonaxliang/forge` (npm-Registry) oder `npm install -g https://github.com/jonaxliang/forge/releases/latest/download/forge-npm.tgz` (GitHub Releases) installierbar. SQLite-Daten liegen unter `~/.forge/` und bleiben bei Upgrades erhalten.

Öffne **[http://localhost:8666](http://localhost:8666)** — React-Webkonsole und Hono-API teilen sich einen Port (Health-Check: `/api/health`).

1. Öffne **Settings → Model settings**, um eine installierte lokale Agent-CLI zu aktivieren oder einen API-Schlüssel zu hinterlegen.
2. Lege ein **Projekt** an (binde ein bestehendes Git-Repo oder lasse Forge einen Ordner unter `~/.forge/workspaces/` erstellen).
3. Starte einen Thread im **Task-Modus** oder formuliere ein Ziel im **Workflow-Modus**.

<details>
<summary><strong>Aus dem Quellcode starten &amp; Multi-Instanz-Verwaltung mit <code>./forge.sh</code></strong></summary>

Benötigt **Node.js 22+**, **pnpm 9+**, **Git** (`lsof` unter macOS/Linux für `./forge.sh`):

```bash
git clone https://github.com/jonaxliang/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # oder ./forge.sh für das interaktive Menü
./forge.sh status              # Status aller konfigurierten Instanzen
./forge.sh start main --watch  # im Vordergrund im Watch-Modus starten
./forge.sh restart main        # lokalen Checkout neu bauen und neu starten
./forge.sh logs main           # aktuelle Server-Logs verfolgen
./forge.sh stop main           # sicher stoppen, sobald keine Tasks laufen
```

Für Multi-Instanz-Setups (`main` + via `launchd`/`systemd` verwaltete `dev`-Instanz), gemeinsame SQLite-Migration, Diagnose-Logs und `forgecli` siehe den **[Betriebsleitfaden](../operations.md)** (Chinesisch).

</details>

## Visuelle Tour & `.wf`-Workflows

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="../assets/forge-control-room-en.webp" alt="Forge Workflow-Modus Übersicht mit Anforderungen und verknüpften Tasks" width="100%" />
      <p align="center"><sub><strong>Workflow-Modus</strong> — Wandle Ziele in editierbare Pläne, parallele Tasks und prüfbare Ergebnisse um.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="../assets/forge-workflows-en.webp" alt="Forge visuelle DAG-Workflow-Vorschau für die Software-Change-Vorlage" width="100%" />
      <p align="center"><sub><strong>Deklarative <code>.wf</code>-DAGs</strong> — 6 integrierte Vorlagen mit DAG-Vorschau, Skills und Review-Gates.</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong>Beispiel einer <code>.wf</code>-Workflow-Definition ansehen</strong></summary>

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

## Unterstützte Agents & Anbieter

| Lokale Agent-CLIs (10 Presets + Custom) | Modell-API-Anbieter (10 integriert) |
| --- | --- |
| **Claude Code** (`claude`) — Streaming + Session-Resume | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — Streaming + Resume + Kontingent | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — Streaming + Resume + Kontingent | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — Streaming + Session-Resume | **Ollama** (lokal) · **LM Studio** (lokal) |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **Custom CLI** | **OpenAI-kompatible** Endpunkte |

## Architektur

Forge bündelt die React-Webkonsole und den Hono-HTTP/SSE-Server unter einem einzigen Self-Hosted-Origin mit lokalem SQLite.

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["Webkonsole (:8666)"]
    Web["React UI · Task- & Workflow-Modus"]:::ui
  end

  subgraph ControlPlane["Forge Control Plane (Hono)"]
    API["HTTP API & SSE-Stream"]:::engine
    Orch["DAG-Runner & Begrenzte Reparatur"]:::engine
    DB[("Lokales SQLite")]:::store
  end

  subgraph Execution["Execution Plane"]
    WT["Git Worktrees & 3-Way-Merge"]:::exec
    CLI["10+ Lokale Agent-CLIs"]:::exec
    LLM["10 Modell-API-Anbieter"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

Vertiefung: [ARCHITECTURE.md](../../ARCHITECTURE.md) · [Doku-Index](../README.md) · [Betrieb](../operations.md) (Chinesisch) · [Effizienz-Benchmark](../efficiency.md) (Chinesisch) · [ADRs](../adr/README.md) (Chinesisch)

<details>
<summary><strong>Repository-Aufbau</strong></summary>

| Pfad | Verantwortung |
| --- | --- |
| `apps/forge` | Integrierte Webkonsole, Hono-API-Server, Orchestrierung & Ausführung |
| `apps/forgecli` | Eigenständige CLI für Agent-Erkennung, Registrierung und Diagnose |
| `packages/core` | `.wf`-Parser, DAG-Planer, CLI-Presets und Workflow-Domänenlogik |
| `packages/db` | SQLite-Schema, Migrationen und Drizzle-Repositories |
| `packages/sdk` | Typisierter TypeScript-API-Client |
| `packages/ui` | Gemeinsame React-Design-System-Komponenten |
| `skills` / `examples` | Integrierte Forge Skills und Beispiel-Workspaces (`dogfood-calculator`) |

</details>

## Konfiguration & Sicherheit

| Umgebungsvariable | Beschreibung | Standard |
| --- | --- | --- |
| `PORT` | Port für API und integrierte Webkonsole | `8666` |
| `FORGE_HOST` | Listen-Adresse (standardmäßig Loopback) | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | Auth-Token (erforderlich außerhalb von Loopback) | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | Pfad zur SQLite-Datenbankdatei | `apps/forge/.forge/forge.sqlite` |
| `FORGE_WORKFLOWS_ROOT` | Globales Verzeichnis für `.wf`-Vorlagen | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | Überschreibt das Verzeichnis gebauter Web-Assets | integrierte Assets |

> **Sicherheitsgrenze**: Forge ist eine aktiv weiterentwickelte Single-User-Self-Hosted-Plattform auf Basis von lokalem SQLite. Nutze außerhalb von Loopback stets TLS und Zugriffskontrollen und schütze deine SQLite-Datei sowie den Host-Account. Siehe [SECURITY.md](../../SECURITY.md).

## Entwicklung & Mitwirken

```bash
pnpm test          # Unit- & Skript-Tests
pnpm typecheck     # TypeScript-Prüfungen im gesamten Monorepo
pnpm lint          # ESLint + Modul-Grenzenregeln
pnpm build         # vollständiger Turborepo-Build
```

Details inklusive Playwright-E2E findest du in [CONTRIBUTING.md](../../CONTRIBUTING.md) und [CHANGELOG.md](../../CHANGELOG.md).

Wenn dir Forge hilft, weniger Zeit mit dem Beaufsichtigen von Agents zu verbringen und mehr verifizierte Ergebnisse zu liefern, freuen wir uns über einen **⭐ Star** — Issues, `.wf`-Vorlagen, Skills und PRs sind jederzeit willkommen.

## Lizenz

Lizenziert unter der [Apache License 2.0](../../LICENSE).
