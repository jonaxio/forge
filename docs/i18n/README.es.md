<div align="center">
  <img src="../../apps/forge/web/public/brand/forge.svg" alt="Logo de Forge" width="92" />
  <h1>Forge</h1>
  <p><strong>Dale un objetivo a Forge. Vuelve para revisar los resultados.</strong></p>
  <p>
    Plano de control autoalojado de orquestación de trabajo con IA para agentes de código y APIs de modelos.<br />
    Convierte objetivos cortos en tareas verificadas, ejecuta más de 10 CLI locales y proveedores LLM en paralelo y aprueba entregables respaldados por evidencia.
  </p>

  <p>
    <a href="https://github.com/jonaxliang/forge/stargazers"><img src="https://img.shields.io/github/stars/jonaxliang/forge?style=flat-square&logo=github&color=ff7b29" alt="GitHub Stars" /></a>
    <a href="https://github.com/jonaxliang/forge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonaxliang/forge/ci.yml?branch=master&style=flat-square&logo=githubactions&logoColor=white&label=CI" alt="CI" /></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square" alt="Licencia Apache-2.0" /></a>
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
    <strong>Español</strong> ·
    <a href="./README.de.md">Deutsch</a>
  </p>
</div>

---

<p align="center">
  <img src="../assets/forge-task-mode-en.webp" alt="Modo Tarea de Forge con verificación en Git worktree aislado y cuotas de CLI locales en tiempo real" width="100%" />
</p>

## ¿Por qué Forge?

Ejecutar agentes de código en pestañas sueltas de terminal funciona para prompts puntuales, pero se desmorona en cuanto gestionas objetivos de varios pasos, agentes en paralelo, bucles de verificación, límites de cuota y revisiones de código. **Forge** opera sobre tus CLI y APIs existentes como un **plano de control autoalojado en un solo puerto**:

- **Dos modos, un espacio de trabajo** — Usa el **Modo Tarea** para hilos rápidos del día a día (hasta 4 imágenes adjuntas, exploración en solo lectura, cambio de agente a mitad de hilo) o el **Modo Flujo de trabajo** para entregas estructuradas con **Auto-Loop** opcional.
- **Autorreparación acotada, sin bucles descontrolados** — Devuelve los fallos de verificación al agente dentro de límites explícitos de reintentos y presupuesto, manteniendo la ejecución separada de la aceptación humana.
- **Aislamiento con Git Worktree y fusión 3-way segura** — Desarrolla en worktrees aislados sin tocar tu árbol de trabajo, revisa diffs, fusiona con seguridad y abre PRs de GitHub opcionalmente.
- **Flujos `.wf` declarativos y Skills autodescubiertos** — Versiona pipelines DAG secuenciales o paralelos (`∥`) en Git con 6 plantillas integradas, compuertas de revisión y descubrimiento automático de Skills (`.forge/skills`, `.agents/skills`, `.claude/skills`).
- **Todos tus agentes actuales, con cuotas y recuperación** — Orquesta **10+ CLI locales** y **10 proveedores de API** con barras de cuota CLI en vivo, automatizaciones programadas, métricas de coste/calidad y reanudación segura desde SQLite.

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. Objetivo"]:::goal --> P["2. Plan / DAG .wf"]:::step
  P --> E["3. Ejecución en Worktree"]:::step
  E --> V{"4. ¿Pasa verificación?"}:::check
  V -->|"Reintento en presupuesto"| E
  V -->|"Evidencia verificada"| A["5. Revisión humana y Merge / PR"]:::gate
```

## Inicio rápido

**Requisitos:** Node.js 22+ · Git

```bash
# Instalación global en una línea (macOS / Linux — instala `forge` y `forgecli` vía npm -g)
curl -fsSL https://raw.githubusercontent.com/jonaxliang/forge/master/install.sh | sh

forge --daemon   # inicia Forge en segundo plano (o ejecuta `forge` en primer plano)
```

> También se puede instalar directamente con `npm install -g @jonaxliang/forge` (registro npm) o `npm install -g https://github.com/jonaxliang/forge/releases/latest/download/forge-npm.tgz` (GitHub Releases). Los datos SQLite se guardan en `~/.forge/` y se conservan tras actualizar.

Abre **[http://localhost:8666](http://localhost:8666)** — la consola Web React y la API Hono comparten un único puerto (health check: `/api/health`).

1. Ve a **Settings → Model settings** para habilitar un CLI local instalado o añadir una clave API.
2. Crea un **Proyecto** (vincula un repositorio Git existente o deja que Forge cree una carpeta en `~/.forge/workspaces/`).
3. Inicia un hilo en **Modo Tarea** o redacta un objetivo en **Modo Flujo de trabajo**.

<details>
<summary><strong>Ejecutar desde el código fuente y gestión multi-instancia con <code>./forge.sh</code></strong></summary>

Requiere **Node.js 22+**, **pnpm 9+**, **Git** (`lsof` en macOS/Linux para `./forge.sh`):

```bash
git clone https://github.com/jonaxliang/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # o ./forge.sh para el menú interactivo
./forge.sh status              # revisar el estado de las instancias
./forge.sh start main --watch  # ejecutar en primer plano en modo watch
./forge.sh restart main        # recompilar y reiniciar la copia local
./forge.sh logs main           # ver registros recientes del servidor
./forge.sh stop main           # detener con seguridad cuando esté inactivo
```

Para configuración multi-instancia (`main` + instancia `dev` con `launchd`/`systemd`), migración de SQLite compartido, exportación de logs y `forgecli`, consulta la **[Guía de operaciones](../operations.md)** (en chino).

</details>

## Recorrido visual y flujos `.wf`

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="../assets/forge-control-room-en.webp" alt="Vista del Modo Flujo de trabajo de Forge con requisitos y tareas vinculadas" width="100%" />
      <p align="center"><sub><strong>Modo Flujo de trabajo</strong> — Convierte objetivos en planes editables, tareas paralelas y entregables verificables.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="../assets/forge-workflows-en.webp" alt="Vista previa visual DAG de Forge para la plantilla Software Change" width="100%" />
      <p align="center"><sub><strong>DAGs <code>.wf</code> declarativos</strong> — 6 plantillas integradas con vista DAG, Skills y compuertas de revisión.</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong>Ver un ejemplo de definición de flujo <code>.wf</code></strong></summary>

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

## Agentes y proveedores compatibles

| CLI de agentes locales (10 preajustes + personalizado) | Proveedores de API (10 integrados) |
| --- | --- |
| **Claude Code** (`claude`) — streaming + reanudación | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — streaming + reanudación + cuota | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — streaming + reanudación + cuota | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — streaming + reanudación | **Ollama** (local) · **LM Studio** (local) |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **CLI personalizado** | Endpoints **compatibles con OpenAI** |

## Arquitectura

Forge empaqueta la consola Web React y el servidor HTTP/SSE Hono en un único origen autoalojado respaldado por SQLite local.

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["Consola Web (:8666)"]
    Web["Interfaz React · Tareas y Flujos"]:::ui
  end

  subgraph ControlPlane["Plano de control Forge (Hono)"]
    API["API HTTP y Stream SSE"]:::engine
    Orch["Motor DAG y Reparación acotada"]:::engine
    DB[("SQLite local")]:::store
  end

  subgraph Execution["Plano de ejecución"]
    WT["Git Worktrees y Fusión 3-way"]:::exec
    CLI["10+ CLI de agentes locales"]:::exec
    LLM["10 proveedores de API"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

Más detalles: [ARCHITECTURE.md](../../ARCHITECTURE.md) · [Índice de docs](../README.md) · [Operaciones](../operations.md) (chino) · [Benchmark de eficiencia](../efficiency.md) (chino) · [ADR](../adr/README.md) (chino)

<details>
<summary><strong>Estructura del repositorio</strong></summary>

| Ruta | Responsabilidad |
| --- | --- |
| `apps/forge` | Consola Web integrada, servidor API Hono, orquestación y ejecución |
| `apps/forgecli` | CLI independiente de descubrimiento, registro y diagnóstico de agentes |
| `packages/core` | Parser `.wf`, planificador DAG, preajustes CLI y lógica de dominio |
| `packages/db` | Esquema SQLite, migraciones y repositorios Drizzle |
| `packages/sdk` | Cliente API TypeScript tipado |
| `packages/ui` | Componentes React compartidos del sistema de diseño |
| `skills` / `examples` | Skills integrados y espacios de ejemplo (`dogfood-calculator`) |

</details>

## Configuración y seguridad

| Variable de entorno | Descripción | Valor por defecto |
| --- | --- | --- |
| `PORT` | Puerto de la API y la consola Web | `8666` |
| `FORGE_HOST` | Dirección de escucha (loopback por defecto) | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | Token de autenticación (obligatorio fuera de loopback) | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | Ruta al archivo SQLite | `apps/forge/.forge/forge.sqlite` |
| `FORGE_WORKFLOWS_ROOT` | Directorio global de plantillas `.wf` | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | Sobrescribe el directorio de assets Web compilados | assets integrados |

> **Límite de seguridad**: Forge es una plataforma autoalojada monousuario en evolución activa basada en SQLite local. Coloca siempre TLS y control de acceso delante de despliegues fuera de loopback y protege tu archivo SQLite y la cuenta del host. Consulta [SECURITY.md](../../SECURITY.md).

## Desarrollo y contribuciones

```bash
pnpm test          # pruebas unitarias y de scripts
pnpm typecheck     # comprobación de tipos TypeScript en el monorepo
pnpm lint          # ESLint + reglas de límites entre módulos
pnpm build         # compilación completa con Turborepo
```

Consulta [CONTRIBUTING.md](../../CONTRIBUTING.md) (incluyendo Playwright E2E) y [CHANGELOG.md](../../CHANGELOG.md).

Si Forge te ayuda a pasar menos tiempo vigilando agentes y más tiempo entregando trabajo verificado, considera **darle una estrella (Star)** al repositorio — issues, plantillas `.wf`, Skills y PRs son siempre bienvenidos.

## Licencia

Distribuido bajo la licencia [Apache License 2.0](../../LICENSE).
