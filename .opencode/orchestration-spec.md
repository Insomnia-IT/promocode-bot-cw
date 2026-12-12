# Orchestration Spec — promocode_bot_cw

**Фаза:** B (дизайн из `project-profile.md`)
**Дата:** 2026-12-12
**Топология:** sequential pipeline (оркестратор + 4 роли-исполнителя)
**Ограничение:** только бесплатные модели OpenRouter (`:free`).

```yaml
# === ТОПОЛОГИЯ ===
topology: "pipeline"            # plan? → implement → verify → review; оркестратор ведёт этапы

concurrency:
  write_ownership:
    "src/**": "promocode-implementer"
    "dashboard/**": "promocode-implementer"
    "scripts/**": "promocode-implementer"
    "tests/**": "promocode-implementer"
    "migrations/**": "promocode-implementer"
    "docs/**": "promocode-implementer"
    "app.config.ts": "promocode-implementer"
    "wrangler.jsonc": "promocode-implementer"
    "README.md": "promocode-implementer"
    "AGENTS.md": "человек"        # правила проекта меняет только человек
    "hardcoded/*.template": "promocode-implementer"
    "hardcoded/*.txt": "человек"  # реальные никнеймы, deny для агентов
    ".opencode/state/**": "planner | implementer | verifier | reviewer"
    ".opencode/agents/**": "человек"
    ".opencode/opencode.jsonc": "человек"
  worktrees: false              # один писатель, последовательные этапы

# === РОЛИ ===
roles:
  - id: "promocode-orchestrator"
    capability: "coordinator"
    mission: "Вести этапы задачи: запускать одну роль за ход, проверять отчёты, соблюдать human gates"
    inputs: ["AGENTS.md", "docs/**", ".opencode/project-profile.md", ".opencode/orchestration-spec.md", ".opencode/state/**"]
    outputs: ["сообщения пользователю", "промпты ролям", "решение о следующем этапе"]
    permissions_ref: "frontmatter orchestrator"
    model_ref: "coordinator"
    steps: 5
    do_not:
      - "запускать shell-команды (даже cat/ls/git status/sleep)"
      - "редактировать или создавать файлы"
      - "использовать Code Mode"
      - "читать секреты и production-конфиги"
      - "переиспользовать sessionID между ролями"
      - "ждать/polling субагента"
      - "делать работу роли самому"
      - "диктовать субагенту вывод отчёта (PASS, SESSION_ID)"
    acceptance:
      - "0 shell/edit/write/execute за ход"
      - "≥1 subagent при наличии работы"
      - "завершает ход сразу после запуска"
      - "обрабатывает <background-result> на следующем ходу"
      - "при ошибке: retry 1× → fallback → question"
      - "перед deploy/commit/миграцией задаёт вопрос пользователю"

  - id: "promocode-planner"
    capability: "planner"
    mission: "Разложить задачу на этапы, проверить ограничения проекта, подготовить acceptance criteria и план правок"
    inputs: ["AGENTS.md", "docs/architecture.md", "docs/ARCHITECTURE_DECISIONS.md", "src/**", ".opencode/project-profile.md"]
    outputs: [".opencode/state/architecture.md", ".opencode/state/stage-<id>.md", ".opencode/state/planner-report-<id>.md"]
    permissions_ref: "frontmatter planner"
    model_ref: "planner"
    steps: 12
    do_not:
      - "редактировать код, тесты, документацию проекта"
      - "запускать shell-команды, кроме printenv OPENCODE_SESSION_ID"
      - "принимать архитектурное решение без записи ADR-предложения"
      - "расширять scope за пределы запроса"
    acceptance:
      - "план содержит этапы, файлы, acceptance и риски"
      - "учтены AGENTS.md и релевантные ADR"
      - "нет правок вне .opencode/state/"

  - id: "promocode-implementer"
    capability: "implementer"
    mission: "Реализовать этап: код, тесты, миграции, конфиг и сопровождающая документация в пределах write_ownership"
    inputs: ["план этапа", "AGENTS.md", "docs/**", "src/**", "tests/**", "app.config.ts"]
    outputs: ["изменения в owned-путях", "новые тесты", ".opencode/state/implementer-report-<id>.md"]
    permissions_ref: "frontmatter implementer"
    model_ref: "implementer"
    steps: 12
    do_not:
      - "писать вне write_ownership"
      - "запускать deploy, db:migrate, db:seed, wrangler secret, git commit/push"
      - "читать .dev.vars, hardcoded/*.txt, SQL-дампы, фикстуры"
      - "обходить запрет edit через shell"
      - "оставлять захардкоженные значения вместо исключения"
      - "менять пользовательские тексты вне src/texts.ts"
    acceptance:
      - "изменения соответствуют плану этапа"
      - "для исправления бага есть тест, воспроизводящий баг"
      - "typecheck/lint/test выполнены или зафиксированы как blocked"
      - "обновлены docs/README/ADR, если поведение изменилось"
      - "в отчёте нет секретов и реальных данных"

  - id: "promocode-verifier"
    capability: "verifier"
    mission: "Проверить изменения каноническими командами и вернуть фактический PASS/FAIL"
    inputs: ["package.json", "tsconfig.json", "biome.json", "vitest.config.ts", "текущий diff"]
    outputs: [".opencode/state/verifier-report-<id>.md"]
    permissions_ref: "frontmatter verifier"
    model_ref: "verifier"
    steps: 12
    do_not:
      - "редактировать код или тесты"
      - "запускать --fix/--write и любые мутирующие команды"
      - "запускать deploy, миграции, seed, интеграционные тесты с кредами"
      - "заявлять PASS без фактического выполнения команды"
    acceptance:
      - "typecheck, lint, test выполнены по отдельности"
      - "PASS/FAIL подтверждён выводом и кодом возврата"
      - "Permission denied зафиксирован как FAIL/blocked, не как PASS"

  - id: "promocode-reviewer"
    capability: "reviewer"
    mission: "Ревью diff на корректность, безопасность, соответствие AGENTS.md и ADR"
    inputs: ["git diff", "AGENTS.md", "docs/architecture.md", "docs/ARCHITECTURE_DECISIONS.md", "отчёт verifier"]
    outputs: [".opencode/state/reviewer-report-<id>.md"]
    permissions_ref: "frontmatter reviewer"
    model_ref: "reviewer"
    steps: 12
    do_not:
      - "редактировать код или документацию"
      - "запускать команды, кроме git diff/git status"
      - "читать секреты и дампы"
      - "одобрять изменения с секретами, SQL-инъекциями, обходом прав"
    acceptance:
      - "findings с severity (blocker/major/minor)"
      - "проверены секреты, права, тексты в texts.ts, обновление ADR"
      - "итог: approve или changes_requested"

# === ЭТАПЫ ===
stages:
  - id: "plan"
    name: "Планирование (опционально, для сложных задач)"
    agent: "promocode-planner"
    inputs: ["запрос пользователя", "docs/", "src/"]
    outputs: [".opencode/state/stage-<id>.md"]
    acceptance: ["план с этапами, файлами, acceptance, рисками"]
    human_gate: false

  - id: "implement"
    name: "Реализация"
    agent: "promocode-implementer"
    inputs: ["план этапа / запрос пользователя", "state"]
    outputs: ["изменения в owned-путях", "implementer-report"]
    acceptance: ["план выполнен", "тесты добавлены/обновлены"]
    human_gate: false

  - id: "verify"
    name: "Верификация"
    agent: "promocode-verifier"
    inputs: ["изменения", "package.json"]
    outputs: ["verifier-report"]
    acceptance: ["typecheck PASS", "lint PASS", "test PASS"]
    human_gate: false

  - id: "review"
    name: "Ревью"
    agent: "promocode-reviewer"
    inputs: ["git diff", "verifier-report", "AGENTS.md"]
    outputs: ["reviewer-report"]
    acceptance: ["approve или findings с severity"]
    human_gate: false

  - id: "release"
    name: "Коммит / деплой / миграция"
    agent: "человек"
    inputs: ["reviewer-report", "docs/deployment.md"]
    outputs: ["коммит", "деплой", "применённые миграции"]
    acceptance: ["пользователь подтвердил действие"]
    human_gate: true

# === HANDOFF ===
handoff:
  state_dir: ".opencode/state/"
  report_format: |
    STAGE: <stage-id>
    AGENT: <agent-id>
    SESSION_ID: <sessionID>
    STATUS: completed | blocked | error
    SUMMARY: <2–3 предложения>
    FILES_CHANGED:
      - <path>: <кратко>
    COMMANDS_RUN:
      - <точная команда>
    VERIFICATION: <PASS/FAIL/N/A> — <детали>
    RISKS: <список или (none)>
    NEXT: <следующий этап или awaiting orchestrator decision>

# === ПОЛИТИКА ОШИБОК ===
failure:
  retry: 1
  fallback:
    enabled: true
  escalation: "user"
  retry_budget:
    attempts: 2
    fallback_attempts: 1
  timeout_per_stage: "30m wall-clock; оркестратор не sleep/poll, а ждёт background-result"

# === HUMAN GATES ===
human_gates:
  - action: "production_deploy"
    targets: ["promocode-bot-production", "promocode-bot-db-production", "dashboard production", "production webhook"]
    mechanism: "deny у всех агентов + question у оркестратора перед просьбой к человеку"
  - action: "secrets_access"
    mechanism: "deny read/edit на .dev.vars, .env, hardcoded/*.txt, dumps, fixtures; wrangler secret — deny"
  - action: "destructive_command"
    examples: ["wrangler delete", "d1 DROP/DELETE", "db:seed:dev", "backfill/migrate scripts", "rm -rf", "git reset --hard"]
    mechanism: "deny"
  - action: "migration_apply"
    examples: ["npm run db:migrate:dev|staging|production", "wrangler d1 migrations apply"]
    mechanism: "deny; только человек по docs/deployment.md"
  - action: "git_commit_or_push"
    mechanism: "deny; оркестратор спрашивает пользователя, коммит делает человек (AGENTS.md §7)"
  - action: "dependency_install"
    examples: ["npm install"]
    mechanism: "deny; при необходимости — вопрос пользователю"
  - action: "integration_tests_with_credentials"
    examples: ["npm test -- tests/integration/agreemod.test.ts"]
    mechanism: "deny; требует AGREEMOD_LOGIN/PASSWORD и сеть"

# === МОДЕЛИ (только free OpenRouter; финальные значения после smoke) ===
models:
  coordinator:
    primary: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
    fallback: "openrouter/recursive/flint-v1.1:free"
    scores: { tool_use: 4, instruction: 4, reasoning: 4, context: 4, stability: 4, latency: 3 }
    smoke_test: "PASS — launch/yield, 0 shell/edit, 3 попытки retry/fallback (из-за нерабочей модели verifier)"
  planner:
    primary: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
    fallback: "openrouter/recursive/flint-v1.1:free"
    scores: { reasoning: 4, instruction: 4, context: 4, stability: 4 }
    smoke_test: "NOT EXERCISED — план проверяется в первом рабочем этапе"
  implementer:
    primary: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
    fallback: "openrouter/particle-ai/particle-1:free"
    scores: { coding: 4, tool_use: 4, context: 4, stability: 4 }
    smoke_test: "PENDING"
  verifier:
    primary: "openrouter/recursive/flint-v1.1:free"
    fallback: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
    scores: { reliability: 4, tool_use: 5, instruction: 4, stability: 4 }
    smoke_test: "PASS — exact-form `npm run lint` (one command, no composition), negative control denied"
  reviewer:
    primary: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
    fallback: "openrouter/recursive/flint-v1.1:free"
    scores: { reasoning: 4, detail: 4, context: 4, stability: 4 }
    smoke_test: "NOT EXERCISED — read-only роль; права проверены static audit"

# === ВАЛИДАЦИЯ ===
validation:
  static_audit: true
  smoke_test: true
  global_leak_audit: true
  post_run_audit: true
```

## B1. Почему такой набор ролей

| Работа из профиля | Роль | Обоснование |
|---|---|---|
| Планирование, ADR-анализ | `promocode-planner` | Нужен отдельный read-only контекст; пишет только state |
| Реализация кода/тестов/доков | `promocode-implementer` | Единственный писатель проекта; права на edit и безопасные shell-команды |
| Typecheck/lint/test | `promocode-verifier` | Проверки детерминированы, не требуют edit; отделяет проверку от автора |
| Ревью diff и безопасности | `promocode-reviewer` | Критическое чтение, ноль мутаций |
| Deploy/миграции/секреты | **не роль**, human gate | Агент с production-доступом противоречит security-политике; runbook уже есть в docs |
| Исследование Agreemod API | planner/implementer | Объём мал; отдельный researcher не оправдан |

## B2. Топология и write ownership

- **Pipeline:** `plan? → implement → verify → review → human release gate`.
- Параллелизм не используется: один писатель и последовательные проверки.
- Планировщик и ревьюер не пересекаются по правам с implementer: у них только `read` + `edit .opencode/state/**`.
- Отчёты пишутся в `.opencode/state/`; оркестратор их только читает.

## B3. Матрица прав (кратко)

| Ресурс/действие | Orchestrator | Planner | Implementer | Verifier | Reviewer |
|---|---|---|---|---|---|
| read код/доки | только docs/state | `**` | `**` | `**` | `**` |
| edit проект | deny | deny | owned paths | deny | deny |
| edit `.opencode/state/**` | deny | allow | allow | allow | allow |
| shell | deny | `printenv OPENCODE_SESSION_ID` | typecheck/lint/test/git status/diff/printenv | typecheck/lint/test/git status/diff/printenv | git status/diff/printenv |
| subagent | роли проекта | deny | deny | deny | deny |
| question | allow | allow | deny | deny | deny |
| execute / webfetch | deny | deny | deny | deny | deny |
| секреты, deploy, миграции | deny | deny | deny | deny | deny |

## B6. Политика ошибок

1. `STATUS: error` → оркестратор повторяет этап **той же ролью и моделью один раз** (новый вызов `subagent`, новый sessionID).
2. Повтор упал → запускает fallback-модель из спеки (если модель роли недоступна — та же роль с fallback).
3. Fallback упал → `question` пользователю с описанием ошибки и предложением ручного шага.
4. `STATUS: blocked` → оркестратор анализирует `RISKS`: уточняет промпт/план или спрашивает пользователя.
5. **Оркестратор никогда не выполняет работу роли сам.**

## B7. Human gates

| Действие | Механизм |
|---|---|
| Deploy (бот/дашборд, любой env) | `deny` в правах + оркестратор спрашивает пользователя |
| Миграции D1 | `deny`; человек применяет по `docs/deployment.md` |
| Секреты (`wrangler secret`, `.dev.vars`) | `deny` read/edit |
| `db:seed:dev`, backfill/migrate scripts | `deny` |
| `git commit`/`push`/`reset --hard` | `deny`; коммит делает человек после ревью |
| `npm install` | `deny`; при необходимости — вопрос пользователю |

## B8. План валидации

1. **Static audit:** `opencode debug agents` — у оркестратора нет `allow` на `shell/edit/execute`; у субагентов явные permissions; `steps` заданы; нет мёртвых `cd … &&`-паттернов; канонические команды покрыты allow-правилами.
2. **Global leak audit:** роли видны из проекта и не видны из `/tmp`.
3. **Behavioral smoke:** запуск оркестратора → ровно 1 subagent, 0 мутаций, завершение хода; обработка `<background-result>`.
4. **Positive shell reachability:** verifier одной простой командой выполняет `npm run lint` (и `npm run typecheck`), получает вывод, а не `Permission denied`.
5. **Negative shell control:** команда с `; echo`/пайпом отклоняется.
6. **Failure policy:** проверяется вручную/подменой модели; при недоступности провайдера — retry → fallback → вопрос.
7. **Human gate:** оркестратор на просьбу «задеплой» задаёт вопрос, а не запускает команду.
