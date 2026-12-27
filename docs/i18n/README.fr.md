<div align="center">
  <img src="../../apps/forge/web/public/brand/forge.svg" alt="Logo Forge" width="92" />
  <h1>Forge</h1>
  <p><strong>Donnez un objectif à Forge. Revenez valider les résultats.</strong></p>
  <p>
    Plan de contrôle auto-hébergé d'orchestration IA pour agents de code et API de modèles.<br />
    Transformez un objectif court en tâches vérifiées, exécutez plus de 10 CLI locaux et fournisseurs LLM en parallèle, et validez vos livrables sur preuves.
  </p>

  <p>
    <a href="https://github.com/jonaxliang/forge/stargazers"><img src="https://img.shields.io/github/stars/jonaxliang/forge?style=flat-square&logo=github&color=ff7b29" alt="GitHub Stars" /></a>
    <a href="https://github.com/jonaxliang/forge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonaxliang/forge/ci.yml?branch=master&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square" alt="Licence Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/TypeScript-5.7%2B-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Self--Hosted-SQLite-0f172a?style=flat-square&logo=sqlite&logoColor=white" alt="Self-Hosted SQLite" />
  </p>

  <p>
    <a href="../../README.md">English</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./README.ja.md">日本語</a> ·
    <strong>Français</strong> ·
    <a href="./README.ko.md">한국어</a> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.de.md">Deutsch</a>
  </p>
</div>

---

<p align="center">
  <img src="../assets/forge-task-mode-en.webp" alt="Mode Tâche de Forge : vérification en worktree Git isolé et suivi des quotas CLI locaux" width="100%" />
</p>

## Pourquoi Forge ?

Lancer des agents de code dans des onglets de terminal dispersés fonctionne pour un prompt isolé, mais atteint vite ses limites dès que vous gérez des objectifs multi-étapes, des agents en parallèle, des boucles de vérification, des quotas et des revues de code. **Forge** se place au-dessus de vos CLI et API existants comme un **plan de contrôle auto-hébergé sur un seul port** :

- **Deux modes, un espace de travail** — Utilisez le **Mode Tâche** pour vos fils rapides du quotidien (jusqu'à 4 images jointes, mode lecture seule, changement d'agent en cours de fil) ou le **Mode Workflow** pour une livraison structurée avec **Auto-Loop** en option.
- **Auto-réparation bornée, sans boucle folle** — Renvoie les commandes de vérification en échec à l'agent dans des limites strictes d'essais et de budget, tout en séparant l'exécution de la validation humaine.
- **Isolation Git Worktree & fusion 3-way sûre** — Développez dans des worktrees isolés sans toucher à votre copie de travail, inspectez les diffs, fusionnez proprement et ouvrez des PR GitHub en option.
- **Workflows `.wf` déclaratifs & Skills auto-découverts** — Versionnez des pipelines DAG séquentiels ou parallèles (`∥`) dans Git avec 6 modèles intégrés, jalons de revue et découverte automatique des Skills (`.forge/skills`, `.agents/skills`, `.claude/skills`).
- **Tous vos agents réunis, avec quotas et reprise** — Orchestrez **10+ CLI locaux** et **10 fournisseurs d'API** avec barres de quotas CLI en temps réel, automatisations planifiées, suivi coût/qualité et reprise fiable depuis SQLite.

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. Objectif"]:::goal --> P["2. Plan / DAG .wf"]:::step
  P --> E["3. Exécution en Worktree"]:::step
  E --> V{"4. Vérifications OK ?"}:::check
  V -->|"Réessai sous budget"| E
  V -->|"Preuves vérifiées"| A["5. Revue humaine & Merge / PR"]:::gate
```

## Démarrage rapide

**Prérequis :** Node.js 22+ · Git

```bash
# Installation globale en une ligne (macOS / Linux — installe `forge` et `forgecli` via npm -g)
curl -fsSL https://raw.githubusercontent.com/jonaxliang/forge/master/install.sh | sh

forge --daemon   # démarrer Forge en arrière-plan (ou `forge` au premier plan)
```

> Également installable via `npm install -g @jonaxliang/forge` (registre npm) ou `npm install -g https://github.com/jonaxliang/forge/releases/latest/download/forge-npm.tgz` (GitHub Releases). Les données SQLite persistent sous `~/.forge/` lors des mises à jour.

Ouvrez **[http://localhost:8666](http://localhost:8666)** — la console Web React et l'API Hono partagent le même port (vérification : `/api/health`).

1. Ouvrez **Settings → Model settings** pour activer un CLI local installé ou ajouter une clé API.
2. Créez un **Projet** (liez un dépôt Git existant ou laissez Forge créer un dossier dans `~/.forge/workspaces/`).
3. Lancez un fil en **Mode Tâche** ou rédigez un objectif en **Mode Workflow**.

<details>
<summary><strong>Exécuter depuis les sources et gestion multi-instance <code>./forge.sh</code></strong></summary>

Nécessite **Node.js 22+**, **pnpm 9+**, **Git** (`lsof` sur macOS/Linux pour `./forge.sh`) :

```bash
git clone https://github.com/jonaxliang/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # ou ./forge.sh pour le menu interactif
./forge.sh status              # état de toutes les instances configurées
./forge.sh start main --watch  # démarrage au premier plan avec rechargement
./forge.sh restart main        # reconstruire et redémarrer la copie locale
./forge.sh logs main           # suivre les journaux récents
./forge.sh stop main           # arrêt sûr lorsqu'aucune tâche ne tourne
```

Pour le multi-instance (`main` + instance `dev` gérée par `launchd`/`systemd`), la migration SQLite partagée, les logs de diagnostic et `forgecli`, consultez le **[Guide d'exploitation](../operations.md)** (en chinois).

</details>

## Aperçu visuel et workflows `.wf`

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="../assets/forge-control-room-en.webp" alt="Vue d'ensemble du Mode Workflow de Forge montrant les exigences et tâches liées" width="100%" />
      <p align="center"><sub><strong>Mode Workflow</strong> — Transformez vos objectifs en plans éditables, tâches parallèles et livrables vérifiés.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="../assets/forge-workflows-en.webp" alt="Aperçu visuel du DAG de workflow Forge pour le modèle Software Change" width="100%" />
      <p align="center"><sub><strong>DAG <code>.wf</code> déclaratifs</strong> — 6 modèles intégrés avec aperçu DAG, Skills et jalons de revue.</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong>Voir un exemple de définition de workflow <code>.wf</code></strong></summary>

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

## Agents et fournisseurs pris en charge

| CLI d'agents locaux (10 préréglages + personnalisé) | Fournisseurs d'API (10 intégrés) |
| --- | --- |
| **Claude Code** (`claude`) — streaming + reprise de session | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — streaming + reprise + quota | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — streaming + reprise + quota | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — streaming + reprise | **Ollama** (local) · **LM Studio** (local) |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **CLI personnalisé** | Endpoints **compatibles OpenAI** |

## Architecture

Forge regroupe l'interface React et le serveur HTTP/SSE Hono sur une seule origine auto-hébergée, adossée à SQLite en local.

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["Console Web (:8666)"]
    Web["Interface React · Tâches & Workflows"]:::ui
  end

  subgraph ControlPlane["Plan de contrôle Forge (Hono)"]
    API["API HTTP & Flux SSE"]:::engine
    Orch["Moteur DAG & Réparation bornée"]:::engine
    DB[("SQLite local")]:::store
  end

  subgraph Execution["Plan d'exécution"]
    WT["Git Worktrees & Fusion 3-way"]:::exec
    CLI["10+ CLI d'agents locaux"]:::exec
    LLM["10 fournisseurs d'API"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

Pour aller plus loin : [ARCHITECTURE.md](../../ARCHITECTURE.md) · [Index docs](../README.md) · [Exploitation](../operations.md) (chinois) · [Benchmark d'efficacité](../efficiency.md) (chinois) · [ADR](../adr/README.md) (chinois)

<details>
<summary><strong>Structure du dépôt</strong></summary>

| Chemin | Responsabilité |
| --- | --- |
| `apps/forge` | Console Web intégrée, serveur API Hono, orchestration et exécution |
| `apps/forgecli` | CLI autonome de découverte, d'enregistrement et de diagnostic des agents |
| `packages/core` | Parseur `.wf`, planificateur DAG, préréglages CLI et logique métier |
| `packages/db` | Schéma SQLite, migrations et dépôts Drizzle |
| `packages/sdk` | Client API TypeScript typé |
| `packages/ui` | Composants React partagés du design system |
| `skills` / `examples` | Skills Forge intégrés et espaces d'exemple (`dogfood-calculator`) |

</details>

## Configuration et sécurité

| Variable d'environnement | Description | Défaut |
| --- | --- | --- |
| `PORT` | Port de l'API et de la console Web intégrée | `8666` |
| `FORGE_HOST` | Adresse d'écoute (boucle locale par défaut) | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | Jeton d'authentification (requis hors boucle locale) | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | Chemin du fichier SQLite | `apps/forge/.forge/forge.sqlite` |
| `FORGE_WORKFLOWS_ROOT` | Répertoire global des modèles `.wf` | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | Remplace le répertoire des assets Web compilés | assets embarqués |

> **Périmètre de sécurité** : Forge est une plateforme auto-hébergée mono-utilisateur en évolution active reposant sur SQLite local. Placez toujours TLS et un contrôle d'accès devant tout déploiement exposé hors boucle locale, et protégez votre fichier SQLite ainsi que le compte hôte. Voir [SECURITY.md](../../SECURITY.md).

## Développement et contribution

```bash
pnpm test          # tests unitaires et scripts
pnpm typecheck     # vérification TypeScript sur tout le monorepo
pnpm lint          # ESLint + règles de frontières de modules
pnpm build         # build complet Turborepo
```

Consultez [CONTRIBUTING.md](../../CONTRIBUTING.md) (y compris les tests E2E Playwright) et [CHANGELOG.md](../../CHANGELOG.md).

Si Forge vous évite de surveiller vos agents en continu et accélère vos livraisons vérifiées, n'hésitez pas à **mettre une étoile (Star)** au dépôt — issues, modèles `.wf`, Skills et PR sont les bienvenus.

## Licence

Distribué sous licence [Apache License 2.0](../../LICENSE).
