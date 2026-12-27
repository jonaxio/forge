<div align="center">
  <img src="../../apps/forge/web/public/brand/forge.svg" alt="Forge 로고" width="92" />
  <h1>Forge</h1>
  <p><strong>Forge에 목표를 맡기고, 돌아와 결과를 검토하세요.</strong></p>
  <p>
    코딩 에이전트와 모델 API를 위한 셀프 호스팅 AI 워크 오케스트레이션 컨트롤 플레인.<br />
    짧은 목표를 검증된 태스크로 분해하고, 10개 이상의 로컬 CLI와 LLM 프로바이더를 병렬 실행하며, 근거와 함께 결과물을 검수할 수 있습니다.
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
    <a href="./README.ja.md">日本語</a> ·
    <a href="./README.fr.md">Français</a> ·
    <strong>한국어</strong> ·
    <a href="./README.es.md">Español</a> ·
    <a href="./README.de.md">Deutsch</a>
  </p>
</div>

---

<p align="center">
  <img src="../assets/forge-task-mode-en.webp" alt="Forge 태스크 모드: 격리된 Git worktree 검증 결과와 실시간 로컬 CLI 쿼터 표시" width="100%" />
</p>

## 왜 Forge인가요?

여러 터미널 탭에서 코딩 에이전트를 개별 실행하는 방식은 단발성 프롬프트에는 유용하지만, 다단계 목표·병렬 에이전트·검증 루프·사용량 쿼터·코드 리뷰가 얽히는 순간 빠르게 한계에 부딪힙니다. **Forge**는 기존 CLI와 모델 API 위에 놓이는 **단일 포트 셀프 호스팅 컨트롤 플레인**입니다:

- **두 가지 모드, 하나의 워크스페이스** — 일상 개발에 빠른 **태스크 모드**(이미지 최대 4장 첨부, 읽기 전용 탐색, 스레드 중간 에이전트 전환)와 구조화된 전달을 위한 **워크플로우 모드**(선택적 **Auto-Loop** 지원)를 함께 제공합니다.
- **제한된 자동 복구, 폭주 없는 검증** — 실패한 검증 명령을 명시적인 재시도 한도와 예산 내에서 에이전트에게 피드백하며, 실행 완료와 사람의 검수를 엄격히 분리합니다.
- **Git Worktree 격리 및 안전한 3-Way 병합** — 현재 작업 트리를 건드리지 않고 격리된 worktree에서 개발하고, Diff를 확인한 뒤 안전하게 병합하거나 GitHub PR을 생성합니다.
- **선언형 `.wf` 워크플로우와 자동 Skill 탐색** — 6개의 내장 템플릿, 리뷰 게이트, Git으로 버전 관리되는 순차/병렬(`∥`) DAG 파이프라인과 함께 `.forge/skills`, `.agents/skills`, `.claude/skills`를 자동 탐색합니다.
- **이미 사용 중인 모든 에이전트 + 쿼터와 안전한 재개** — **10+ 로컬 CLI**와 **10개 모델 API 프로바이더**를 통합 오케스트레이션하고, 실시간 CLI 쿼터 바·정기 자동화·비용/품질 분석·SQLite 기반 장애 복구 재개를 제공합니다.

```mermaid
flowchart LR
  classDef goal fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef step fill:#eff6ff,stroke:#3b82f6,stroke-width:1.5px,color:#1e3a8a
  classDef check fill:#fefce8,stroke:#ca8a04,stroke-width:1.5px,color:#713f12
  classDef gate fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d

  G["1. 목표"]:::goal --> P["2. 계획 / .wf DAG"]:::step
  P --> E["3. 격리된 Worktree 실행"]:::step
  E --> V{"4. 검증 통과?"}:::check
  V -->|"예산 내 자동 수정"| E
  V -->|"검증 근거 확보"| A["5. 사람 리뷰 & 병합 / PR"]:::gate
```

## 빠른 시작

**사전 요구 사항:** Node.js 22+ · Git

```bash
# 한 줄 글로벌 설치 (macOS / Linux — npm -g로 `forge`와 `forgecli` 설치)
curl -fsSL https://raw.githubusercontent.com/jonaxliang/forge/master/install.sh | sh

forge --daemon   # 백그라운드에서 Forge 시작 (포그라운드 실행은 `forge`)
```

> `npm install -g @jonaxliang/forge`(npm 레지스트리) 또는 `npm install -g https://github.com/jonaxliang/forge/releases/latest/download/forge-npm.tgz`(GitHub Releases)로도 바로 설치할 수 있습니다. SQLite 데이터는 `~/.forge/` 아래에 보존되어 업그레이드 시에도 유지됩니다.

**[http://localhost:8666](http://localhost:8666)** 을 엽니다 — React 웹 콘솔과 Hono API가 하나의 포트를 공유합니다 (헬스 체크: `/api/health`).

1. **Settings → Model settings**에서 설치된 로컬 Agent CLI를 활성화하거나 모델 API 키를 추가합니다.
2. **Project**를 생성합니다 (기존 Git 저장소 연결 또는 `~/.forge/workspaces/` 아래 기본 폴더 생성).
3. **태스크 모드**에서 스레드를 시작하거나 **워크플로우 모드**에서 목표를 작성합니다.

<details>
<summary><strong>소스에서 실행 및 <code>./forge.sh</code> 멀티 인스턴스 관리</strong></summary>

소스 실행에는 **Node.js 22+**, **pnpm 9+**, **Git**(macOS/Linux에서 `./forge.sh` 사용 시 `lsof`)이 필요합니다:

```bash
git clone https://github.com/jonaxliang/forge.git
cd forge
pnpm install
./forge.sh doctor
./forge.sh start               # 대화형 메뉴는 ./forge.sh
./forge.sh status              # 설정된 모든 인스턴스 상태 확인
./forge.sh start main --watch  # 포그라운드 워치 모드 실행
./forge.sh restart main        # 로컬 체크아웃 재빌드 및 재시작
./forge.sh logs main           # 최근 서버 로그 실시간 확인
./forge.sh stop main           # 유휴 상태에서 안전하게 중지
```

멀티 인스턴스(`main` + `launchd`/`systemd` 관리 `dev`), 공유 SQLite 마이그레이션, 진단 로그 내보내기 및 `forgecli` 사용법은 **[운영 가이드](../operations.md)**(중국어)를 참고하세요.

</details>

## 화면 둘러보기 및 `.wf` 워크플로우

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="../assets/forge-control-room-en.webp" alt="요구사항과 연결된 태스크를 보여주는 Forge 워크플로우 모드 개요" width="100%" />
      <p align="center"><sub><strong>워크플로우 모드</strong> — 목표를 편집 가능한 계획, 병렬 태스크, 검증된 결과물로 전환합니다.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="../assets/forge-workflows-en.webp" alt="Software Change 템플릿의 Forge 비주얼 DAG 워크플로우 미리보기" width="100%" />
      <p align="center"><sub><strong>선언형 <code>.wf</code> DAG</strong> — 6개 내장 템플릿, 비주얼 DAG 미리보기, Skill 바인딩 및 리뷰 게이트.</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><strong><code>.wf</code> 워크플로우 정의 예시 보기</strong></summary>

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

## 지원 에이전트 및 프로바이더

| 로컬 Agent CLI (10개 프리셋 + 사용자 정의) | 모델 API 프로바이더 (10개 기본 내장) |
| --- | --- |
| **Claude Code** (`claude`) — 스트리밍 + 세션 재개 | **OpenAI** · **Anthropic** · **Google Gemini** |
| **Codex CLI** (`codex`) — 스트리밍 + 세션 재개 + 쿼터 | **DeepSeek** · **Mistral** · **Groq** |
| **Antigravity CLI** (`agy`) — 스트리밍 + 세션 재개 + 쿼터 | **OpenRouter** |
| **DeepSeek Harness** (`dsh`) — 스트리밍 + 세션 재개 | **Ollama** (로컬) · **LM Studio** (로컬) |
| **Gemini CLI** · **OpenCode** · **Cursor Agent** · **Pi** · **TRAE CLI** · **GitHub Copilot CLI** + **사용자 정의 CLI** | **OpenAI 호환 엔드포인트** |

## 아키텍처

Forge는 React 웹 콘솔과 Hono HTTP/SSE 서버를 단일 셀프 호스팅 오리진으로 통합하고 로컬 SQLite에 상태를 저장합니다.

```mermaid
flowchart LR
  classDef ui fill:#fff7ed,stroke:#ff7b29,stroke-width:2px,color:#7c2d12
  classDef engine fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
  classDef exec fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d
  classDef store fill:#f8fafc,stroke:#475569,stroke-width:2px,color:#0f172a

  subgraph Client["웹 콘솔 (:8666)"]
    Web["React UI · 태스크 & 워크플로우"]:::ui
  end

  subgraph ControlPlane["Forge 컨트롤 플레인 (Hono)"]
    API["HTTP API & SSE 스트림"]:::engine
    Orch["DAG 러너 & 제한된 자동 수정 루프"]:::engine
    DB[("로컬 SQLite")]:::store
  end

  subgraph Execution["실행 플레인"]
    WT["Git Worktree & 3-Way 병합"]:::exec
    CLI["10+ 로컬 Agent CLI"]:::exec
    LLM["10 모델 API 프로바이더"]:::exec
  end

  Web <-->|"HTTP / SSE"| API
  API --> Orch
  Orch <--> DB
  Orch --> WT
  Orch --> CLI
  Orch --> LLM
```

심화 문서: [ARCHITECTURE.md](../../ARCHITECTURE.md) · [문서 인덱스](../README.md) · [운영 가이드](../operations.md) (중국어) · [효율 벤치마크](../efficiency.md) (중국어) · [ADR](../adr/README.md) (중국어)

<details>
<summary><strong>저장소 구조</strong></summary>

| 경로 | 역할 |
| --- | --- |
| `apps/forge` | 통합 웹 콘솔, Hono API 서버, 오케스트레이션 및 실행 엔진 |
| `apps/forgecli` | 독립 실행형 로컬 에이전트 탐색·등록·진단 CLI |
| `packages/core` | `.wf` 파서, DAG 플래너, CLI 프리셋 및 도메인 로직 |
| `packages/db` | SQLite 스키마, 마이그레이션 및 Drizzle 리포지토리 |
| `packages/sdk` | 타입 안전 TypeScript API 클라이언트 |
| `packages/ui` | 공유 React 디자인 시스템 컴포넌트 |
| `skills` / `examples` | 내장 Forge Skills 및 샘플 워크스페이스 (`dogfood-calculator`) |

</details>

## 설정 및 보안

| 환경 변수 | 설명 | 기본값 |
| --- | --- | --- |
| `PORT` | API 및 내장 웹 서버 포트 | `8666` |
| `FORGE_HOST` | 바인드 주소 (기본값은 루프백) | `127.0.0.1` |
| `FORGE_AUTH_TOKEN` | 인증 토큰 (비루프백 바인드 시 필수) | `~/.forge/auth-token` |
| `FORGE_SQLITE_PATH` | SQLite 데이터베이스 파일 경로 | `apps/forge/.forge/forge.sqlite` |
| `FORGE_WORKFLOWS_ROOT` | 전역 `.wf` 템플릿 디렉터리 | `~/.forge/workflows` |
| `FORGE_WEB_ASSETS_ROOT` | 빌드된 웹 에셋 디렉터리 재정의 | 내장 앱 에셋 |

> **보안 경계**: Forge는 로컬 SQLite 기반의 단일 사용자 셀프 호스팅 플랫폼으로 빠르게 발전 중입니다. 비루프백 배포 시 반드시 앞단에 TLS와 접근 제어를 두고 SQLite 파일과 호스트 계정을 보호하세요. 취약점 제보는 [SECURITY.md](../../SECURITY.md)를 참고하세요.

## 개발 및 기여

```bash
pnpm test          # 단위 및 스크립트 테스트
pnpm typecheck     # 모노레포 전체 TypeScript 타입 검사
pnpm lint          # ESLint + 모듈 경계 규칙
pnpm build         # 전체 Turborepo 빌드
```

Playwright E2E 설정을 포함한 상세 가이드는 [CONTRIBUTING.md](../../CONTRIBUTING.md)와 [CHANGELOG.md](../../CHANGELOG.md)를 확인하세요.

Forge가 에이전트를 지켜보는 시간을 줄이고 검증된 결과물을 전달하는 데 도움이 되었다면 **⭐ Star**를 눌러주세요. 이슈, `.wf` 템플릿, Skill, PR을 언제나 환영합니다.

## 라이선스

[Apache License 2.0](../../LICENSE) 라이선스로 배포됩니다.
