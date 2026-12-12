# Project Profile — promocode_bot_cw

**Фаза:** A (анализ по доказательствам)
**Дата:** 2026-12-12
**Источник истины:** файлы репозитория; неизвестное помечено `unknown`.

```yaml
project:
  name: "promocode_bot_cw"
  root: "/home/samson/work/insomnia/promocode_bot_cw"
  type: "maintenance"          # рабочий проект в эксплуатации, не greenfield
  domain: "code"               # backend-бот + SPA-дашборд + эксплуатационные скрипты
  description: >
    Telegram-бот выдачи промокодов волонтёрам и организаторам фестиваля Insomnia.
    Работает на Cloudflare Workers (grammY, webhook), хранит данные в D1.
    Отдельный Worker отдаёт SPA-дашборд метрик; есть скрипты миграций и обслуживания.
  repo: "single"
  size: "small"                # 11 файлов src, 1 SQL-миграция, 10 unit-тестов
  risk: "high"                 # production-бот, персональные данные, реальные промокоды

stack:
  languages: ["TypeScript 5.7 (strict)", "JavaScript (dashboard/worker.js, SPA)", "SQL (D1/SQLite)"]
  runtimes: ["Cloudflare Workers (nodejs_compat)", "Node.js 22+ (tooling, тесты)"]
  frameworks: ["grammY 1.30 (webhook, cloudflare-mod)", "Chart.js (dashboard SPA)", "SheetJS xlsx 0.18 (dynamic import)"]
  package_managers: ["npm (package-lock.json)"]
  build_tools: ["wrangler 4.94 (bundle + deploy)", "wrangler types (генерация binding-типов)"]
  quality_tools: ["Biome 1.9 (lint + format)", "tsc --noEmit (strict, noUncheckedIndexedAccess)"]
  test_tools: ["Vitest 2.1", "@vitest/coverage-v8"]
  data_stores: ["Cloudflare D1 (SQLite)", "D1 log_event (бизнес-метрики)", "Durable Object FileProcessor (30s CPU)"]
  migrations: ["migrations/*.sql через wrangler d1 migrations apply; apply встроен в deploy-скрипты (AD-016)"]
  infra_cloud: ["Cloudflare Workers", "Cloudflare D1", "Cloudflare Durable Objects", "Cloudflare Observability (logs only)"]
  containers: []
  ci_cd: ["нет CI-конфига (unknown); проверки запускаются локально вручную/агентом"]
  deploy_runtime: ["wrangler deploy --env {dev,staging,production}; отдельный deploy дашборда"]
  observability: ["/health, /health/telegram, /health/config", "D1 log_event + дашборд метрик", "Cloudflare logs (traces/invocation logs выключены, AD-014)"]
  docs_adr: ["README.md", "AGENTS.md", "docs/{architecture,developer,deployment,admin}.md", "docs/ARCHITECTURE_DECISIONS.md (AD-001..AD-020)"]

commands:
  install:   { cmd: "npm install", source: "package.json", workdir: ".", safety: "mutating", human_gate: true }
  build:     { cmd: "npm run gen:types", source: "package.json", workdir: ".", safety: "mutating", human_gate: false }
  lint:      { cmd: "npm run lint", source: "package.json (biome check .)", workdir: ".", safety: "read-only", human_gate: false }
  format:    { cmd: "npm run format", source: "package.json (biome format .)", workdir: ".", safety: "read-only", human_gate: false }
  typecheck: { cmd: "npm run typecheck", source: "package.json (gen:types + tsc --noEmit)", workdir: ".", safety: "mutating", human_gate: false }
  test:      { cmd: "npm test", source: "package.json (vitest run)", workdir: ".", safety: "read-only", human_gate: false }
  test_coverage: { cmd: "npm run test:coverage", source: "package.json", workdir: ".", safety: "mutating", human_gate: false }
  verify:    { cmd: "npm run typecheck; npm run lint; npm test", source: "AGENTS.md §5.2 + package.json", workdir: ".", safety: "mutating", human_gate: false }
  run:       { cmd: "npm run dev", source: "package.json (wrangler dev --env dev)", workdir: ".", safety: "mutating", human_gate: true }
  deploy:    { cmd: "npm run deploy:production", source: "package.json", workdir: ".", safety: "production", human_gate: true }
  check:     { cmd: "npm run lint", source: "package.json", workdir: ".", safety: "read-only", human_gate: false }

# Дополнительные канонические команды (не входят в обязательные 10)
extra_commands:
  - { cmd: "npm test -- tests/unit/", source: "docs/developer.md", safety: "read-only", human_gate: false }
  - { cmd: "npm test -- tests/integration/agreemod.test.ts", source: "docs/developer.md", safety: "read-only", human_gate: true, reason: "живой внешний API + креды" }
  - { cmd: "npm run db:migrate:dev", source: "package.json", safety: "destructive", human_gate: true }
  - { cmd: "npm run db:migrate:staging", source: "package.json", safety: "production", human_gate: true }
  - { cmd: "npm run db:migrate:production", source: "package.json", safety: "production", human_gate: true }
  - { cmd: "npm run db:seed:dev", source: "package.json", safety: "destructive", human_gate: true }
  - { cmd: "npm run deploy:dev", source: "package.json", safety: "mutating", human_gate: true }
  - { cmd: "npm run deploy:staging", source: "package.json", safety: "production", human_gate: true }
  - { cmd: "npm run deploy:dashboard:dev", source: "package.json", safety: "mutating", human_gate: true }
  - { cmd: "npm run deploy:dashboard:staging", source: "package.json", safety: "production", human_gate: true }
  - { cmd: "npm run deploy:dashboard:production", source: "package.json", safety: "production", human_gate: true }
  - { cmd: "node scripts/backfill-roles.mjs", source: "scripts/AGENTS.md", safety: "destructive", human_gate: true }
  - { cmd: "node scripts/migrate-ae-to-d1.mjs", source: "scripts/AGENTS.md", safety: "destructive", human_gate: true }
  - { cmd: "npx wrangler secret put <NAME> --env <env>", source: "AGENTS.md §14.2", safety: "production", human_gate: true }
  - { cmd: "git status", source: "AGENTS.md §7", safety: "read-only", human_gate: false }
  - { cmd: "git diff", source: "AGENTS.md §7", safety: "read-only", human_gate: false }

risk_surface:
  production_targets:
    - "Worker promocode-bot-production (Cloudflare)"
    - "D1 promocode-bot-db-production"
    - "Dashboard Worker production + его D1 binding"
    - "Telegram webhook production-бота"
    - "Cloudflare secret-store (production env)"
  destructive_commands:
    - "wrangler delete / wrangler d1 delete"
    - "wrangler d1 execute с DROP/DELETE/UPDATE без WHERE"
    - "npm run db:migrate:* (применение миграций)"
    - "npm run db:seed:dev (перезапись данных D1 dev)"
    - "node scripts/backfill-roles.mjs, node scripts/migrate-ae-to-d1.mjs"
    - "git push --force / git reset --hard"
    - "rm -rf (любые данные, бэкапы, volumes)"
  secrets:
    - ".dev.vars"
    - "dashboard/.dev.vars"
    - ".env и .env.*"
    - "hardcoded/*.txt (реальные никнеймы)"
    - "tests/fixtures/test-users.json (реальные пользователи)"
    - "backup-*.sql, migration-*.sql (дампы с данными)"
    - ".wrangler/** (локальное состояние/кэш)"
    - "имена секретов: BOT_TOKEN, ADMINS, WEBHOOK_SECRET, AGREEMOD_LOGIN, AGREEMOD_PASSWORD"
  external_services:
    - "Telegram Bot API (webhook, sendMessage)"
    - "Agreemod API (HTTP Basic Auth, участия/роли)"
    - "Cloudflare API через wrangler (требует авторизации)"
  data_sensitivity: "personal"    # Telegram username/имя, кто получил какой промокод
  compliance_constraints:
    - "Пользовательские тексты только в src/texts.ts (AGENTS.md §4.2)"
    - "JSDoc на всех экспортируемых сущностях, на русском (AGENTS.md §4.1)"
    - "Секреты только через wrangler secret put; .dev.vars не в git (AGENTS.md §14)"
    - "Схема D1 только в migrations/*.sql, не в рантайме (AD-013/AD-016)"
    - "Не хранить собственный workers.dev URL в репозитории (AD-017)"
  naming_policy:
    - "В документации, примерах, state и промптах — только плейсхолдеры"
    - "Запрещены реальные database_id, workers.dev URL, токены, никнеймы, имена пользователей"
    - "Исключения: публичный Agreemod URL и имена binding'ов уже опубликованы в wrangler.jsonc"

work_types:
  - type: "design"
    frequency: "medium"
    complexity: "high"
    context_needed: ["AGENTS.md", "docs/architecture.md", "docs/ARCHITECTURE_DECISIONS.md", "app.config.ts", "src/types.ts"]
    tools: ["read", "grep", "glob"]
    risk: "medium"
    parallelizable: false
    outputs: [".opencode/state/architecture.md", "план этапа", "проект ADR"]
  - type: "implementation"
    frequency: "high"
    complexity: "high"
    context_needed: ["AGENTS.md", "docs/architecture.md", "src/**", "dashboard/**", "app.config.ts", "миграции"]
    tools: ["read", "edit", "shell (typecheck/lint/test)"]
    risk: "high"
    parallelizable: false
    outputs: ["изменения src/**, dashboard/**, scripts/**, tests/**", "обновлённая документация"]
  - type: "tests"
    frequency: "high"
    complexity: "medium"
    context_needed: ["tests/unit/**", "tests/helpers.ts", "vitest.config.ts", "src/logic.ts", "src/db.ts"]
    tools: ["read", "edit tests/**", "npm test"]
    risk: "medium"
    parallelizable: true            # независимые файлы тестов; в оркестрации не параллелим
    outputs: ["новые/обновлённые тесты", "отчёт покрытия"]
  - type: "verification"
    frequency: "high"
    complexity: "low"
    context_needed: ["package.json", "vitest.config.ts", "tsconfig.json", "biome.json"]
    tools: ["npm run typecheck", "npm run lint", "npm test"]
    risk: "low"
    parallelizable: false
    outputs: ["PASS/FAIL отчёт"]
  - type: "review"
    frequency: "high"
    complexity: "medium"
    context_needed: ["git diff", "AGENTS.md", "docs/ARCHITECTURE_DECISIONS.md", "секция безопасности docs/architecture.md"]
    tools: ["read", "grep", "git diff", "git status"]
    risk: "medium"
    parallelizable: false
    outputs: ["findings по severity", "решение approve/block"]
  - type: "docs"
    frequency: "medium"
    complexity: "medium"
    context_needed: ["docs/*.md", "README.md", "AGENTS.md", "изменения кода"]
    tools: ["read", "edit docs/**", "edit README.md"]
    risk: "low"
    parallelizable: false
    outputs: ["обновлённая документация", "ADR-запись"]
  - type: "migration"
    frequency: "low"
    complexity: "high"
    context_needed: ["migrations/*.sql", "src/db.ts", "docs/deployment.md", "AD-013/AD-016"]
    tools: ["read", "edit migrations/**"]
    risk: "critical"
    parallelizable: false
    outputs: ["новый migrations/NNNN_*.sql", "план применения (человек)"]
  - type: "ops"
    frequency: "low"
    complexity: "high"
    context_needed: ["docs/deployment.md", "docs/admin.md", "wrangler.jsonc"]
    tools: ["только человек: wrangler deploy/secret/d1"]
    risk: "critical"
    parallelizable: false
    outputs: ["деплой/ротация секретов/бэкапы — вручную по runbook"]
  - type: "research"
    frequency: "medium"
    complexity: "medium"
    context_needed: ["src/agreemod.ts", "tests/integration/agreemod.test.ts", "docs/architecture.md"]
    tools: ["read", "grep", "webfetch"]
    risk: "medium"
    parallelizable: true
    outputs: ["выводы об API/ролях", "обновлённые тесты-мониторинг"]

opencode:
  version: "2.5.1"
  existing_agents: []
  global_agents_found: []        # ~/.config/opencode/opencode.json без project-ролей; ~/.config/opencode/agents отсутствует
  available_providers: ["opencode", "openrouter"]
  available_free_models:
    - "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
    - "openrouter/nvidia/nemotron-3.5-lightning:free"
    - "openrouter/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free"
    - "openrouter/recursive/flint-v1.1:free"
    - "openrouter/scaledown/toolcall:free"
    - "openrouter/particle-ai/particle-1:free"
    - "openrouter/google/gemma-4-31b-it:free"
    - "openrouter/google/gemma-4-26b-a4b-it:free"
    - "openrouter/meta/muse-ember-1.1:free"
    - "openrouter/liquid/lfm-3-1.7b:free"
  subagent_depth: 1
  # Наблюдение: запущенный сервер кэширует агентов; после генерации нужен reload
  # и новая сессия с оркестратором (opencode-v2-facts.md §6).

evidence:
  - file: "package.json"
    finding: "scripts: gen:types, lint, typecheck, test, test:coverage, deploy:*, db:migrate:*, db:seed:dev"
    conclusion: "Команды профиля берутся из манифеста; deploy/seed/migrate — human gate"
  - file: "wrangler.jsonc"
    finding: "три env (dev/staging/production), D1 binding DB, Durable Object FILE_PROCESSOR, secrets.required"
    conclusion: "Production-таргеты и секреты подтверждены; агентам запрещён deploy"
  - file: "src/index.ts"
    finding: "health-эндпоинты /health, /health/telegram, /health/config; /api/config для дашборда"
    conclusion: "Диагностика возможна без БД, но URL воркера не хранится (AD-017) → operator не выделяем"
  - file: ".gitignore"
    finding: "игнорируются .dev.vars, hardcoded/*.txt, tests/fixtures/test-users.json, backup-*.sql, migration-*.sql, worker-configuration.d.ts"
    conclusion: "Secret-пути для deny read/edit подтверждены"
  - file: "migrations/0001_init.sql"
    finding: "единственная baseline-миграция; apply встроен в deploy-скрипты"
    conclusion: "Миграции — отдельный тип работ с critical-риском, только через человека"
  - file: "tests/unit, tests/integration, vitest.config.ts"
    finding: "10 unit-файлов, 1 integration; пороги coverage 80/80/90/75"
    conclusion: "Verifier-роль обоснована; интеграционные тесты требуют внешних кред"
  - file: "docs/ARCHITECTURE_DECISIONS.md"
    finding: "AD-001..AD-020, включая AD-016 (migrations apply) и AD-020 (структура документации)"
    conclusion: "Изменения архитектуры обязаны сопровождаться ADR — вход для planner/reviewer"
  - file: "AGENTS.md §7"
    finding: "после каждой итерации — git add/commit (Conventional Commits)"
    conclusion: "Коммит в оркестрации — human gate: агенты не коммитят, оркестратор спрашивает"
  - file: "AGENTS.md §8"
    finding: "TDD для багов, мутационно-устойчивые тесты, пороги покрытия"
    conclusion: "Acceptance implementer включает тест, воспроизводящий баг"
  - file: "docs/developer.md"
    finding: "npm run dev требует .dev.vars; интеграционные тесты с AGREEMOD_LOGIN/PASSWORD"
    conclusion: "Локальный запуск и интеграционные тесты — human gate"
  - file: "~/.config/opencode/opencode.json"
    finding: "только пользовательские настройки (плагин, провайдеры, компоновка), project-ролей нет"
    conclusion: "Global leak audit: чисто; роли создаём только в .opencode/"

unknowns:
  - "Наличие и стабильность free-tier лимитов OpenRouter на момент прогона"
  - "Точное качество tool-use бесплатных моделей — проверяется behavioral smoke test"
  - "Наличие CI: конфиги не найдены; проверки выполняются локально"
  - "Публичный URL воркера: намеренно отсутствует в репозитории (AD-017)"

notes: |
  Проект в эксплуатации, поэтому роль operator не создаётся: все ops-действия
  (deploy, secrets, migrations, backups) — human gates по runbook. Оркестратор
  только спрашивает пользователя и передаёт команды в отчёт.
  Документация объёмная; изменения кода обязаны обновлять docs/ADR, поэтому
  implementer владеет и кодом, и docs (один писатель на путь).
```

## Краткие выводы Phase A

1. **Стек:** TypeScript + Cloudflare Workers + D1 + grammY; SPA-дашборд отдельным Worker.
2. **Проверки:** `npm run typecheck`, `npm run lint`, `npm test` — быстрые, детерминированные, без сети.
3. **Риски:** production-бот, реальные промокоды и персональные данные; deploy/migrations/secrets — только человек.
4. **Секреты:** `.dev.vars`, `hardcoded/*.txt`, SQL-дампы, фикстуры — запрещены к чтению агентами.
5. **Работы:** реализация, тесты, верификация, ревью, документация/ADR, дизайн, миграции, ops, исследование API.
