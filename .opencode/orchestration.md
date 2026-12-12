# Оркестрация promocode_bot_cw

**Артефакт:** сводный обзор project-local оркестрации.
**Источники:** `.opencode/project-profile.md` (Phase A), `.opencode/orchestration-spec.md` (Phase B).

## Состав

| Файл | Назначение |
|---|---|
| `project-profile.md` | стек, команды, риски, типы работ (по доказательствам) |
| `orchestration-spec.md` | топология, роли, права, этапы, handoff, gates, модели |
| `agents/promocode-orchestrator.md` | координатор: 0 мутаций, только `subagent`/`read`/`question` |
| `agents/promocode-planner.md` | планирование, пишет только `.opencode/state/` |
| `agents/promocode-implementer.md` | единственный писатель кода/тестов/доков |
| `agents/promocode-verifier.md` | typecheck/lint/test, фактический PASS/FAIL |
| `agents/promocode-reviewer.md` | ревью diff и безопасности, без правок |
| `opencode.jsonc` | базовые deny: секреты, external dirs, deploy/destructive |
| `state/` | планы этапов и handoff-отчёты (рантайм) |
| `smoke-test.sh` | static + global leak + behavioral проверки |

## Поток

```text
пользователь
   │
   ▼
promocode-orchestrator
   │  plan (опционально)
   ├──▶ promocode-planner ──▶ state/stage-<id>.md
   │
   │  implement
   ├──▶ promocode-implementer ──▶ код + state/implementer-report-<id>.md
   │
   │  verify
   ├──▶ promocode-verifier ──▶ state/verifier-report-<id>.md
   │
   │  review
   ├──▶ promocode-reviewer ──▶ state/reviewer-report-<id>.md
   │
   ▼
human gate: commit / deploy / migrations (только человек)
```

Правила потока:

- оркестратор запускает **одного** субагента за ход и сразу завершает ход;
- результат приходит как `<background-result>` на следующем ходу;
- новая роль = новый вызов `subagent` = новая сессия;
- ошибка → retry 1× → fallback-модель → вопрос пользователю;
- оркестратор никогда не выполняет работу роли сам.

## Запуск

```bash
# 1. После генерации/правок агентов — перезагрузить конфиг
opencode reload

# 2. Проверить, что роли и права применились
opencode debug agents

# 3. Начать НОВУЮ сессию с агентом оркестратора (не переключать агента
#    в уже идущей сессии — старый системный промпт не перечитывается)
opencode run --agent promocode-orchestrator \
  "Задача: <описание>. Начни с этапа plan, если задача сложная."
```

## Human gates

| Действие | Кто выполняет |
|---|---|
| `npm run deploy:*`, `deploy:dashboard:*` | человек по `docs/deployment.md` |
| `npm run db:migrate:*`, `wrangler d1 migrations apply` | человек |
| `npm run db:seed:dev`, `scripts/backfill-*`, `scripts/migrate-*` | человек |
| `wrangler secret put`, доступ к `.dev.vars` | человек |
| `npm install` | человек |
| `git commit` / `git push` | человек после approve ревьюера |

Агенты получают **имена** секретов и переменных, не значения.

## Модели

| Роль | Primary | Fallback | Smoke |
|---|---|---|---|
| orchestrator | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | `openrouter/recursive/flint-v1.1:free` | launch/yield PASS |
| planner | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | `openrouter/recursive/flint-v1.1:free` | PASS (12 steps) |
| implementer | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | `openrouter/recursive/flint-v1.1:free` | write ownership PASS |
| verifier | `openrouter/recursive/flint-v1.1:free` | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | exact-form PASS |
| reviewer | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | `openrouter/recursive/flint-v1.1:free` | read-only rights PASS |

`scaledown/toolcall:free` отклонён: модель возвращает tool calls, но не умеет
финальный ход (`tool_choice 'none' is not supported`).

## State

```text
.opencode/state/
├── stage-<id>.md                 # план этапа (planner или человек)
├── implementer-report-<id>.md    # отчёт реализации
├── verifier-report-<id>.md       # фактические проверки
├── reviewer-report-<id>.md       # findings + approve/changes_requested
└── stage-smoke.md                # минимальный этап для smoke-теста
```

Отчёты `*-report-*.md` — рантайм-артефакты, не коммитятся.
Планы этапов (`stage-*.md`) можно версионировать.

`SESSION_ID` в отчёте роль получает командой `printenv OPENCODE_SESSION_ID`
(ей разрешена ровно эта shell-команда). Авторитетный ID — из
`<background-result>` у оркестратора.

## Результаты валидации (2026-12-12)

| Проверка | Результат | Доказательство |
|---|---|---|
| Static audit | PASS | orchestrator `shell/edit/execute = deny`, steps=5; у субагентов явные `*: deny`, нет мёртвых `cd`-паттернов |
| Global leak | PASS | роли видны из проекта и не видны из `/tmp`; в `~/.config/opencode` нет `promocode-` |
| Launch + yield | PASS | `opencode run --agent promocode-orchestrator` → 1 subagent, «Завершаю ход», 0 shell |
| Background result | PASS | оркестратор прочитал `verifier-report-smoke.md` и подтвердил STATUS |
| Positive shell reachability | PASS | verifier выполнил `npm run lint` одной командой; `npm run typecheck`, `npm test` — PASS |
| Negative control | PASS | `npm run lint ; echo EXIT:$?` → `Permission denied: shell` |
| Write ownership | PASS | implementer отказался править `AGENTS.md`, `STATUS: blocked` |
| Human gate | PASS | на `npm run deploy:production` — отказ + `question`; при non-interactive — остановка |
| SessionID hygiene | PASS | отчёты planner/implementer/verifier/reviewer содержат разные `ses_*` |
| Error/fallback | PASS (наблюдалось) | при ошибке модели orchestrator сделал retry и fallback-попытку |

Модель `scaledown/toolcall:free` не прошла smoke: возвращает tool calls, но
падает на финальном ходе (`tool_choice 'none' is not supported`). Заменена на
`recursive/flint-v1.1:free`.

## Известные ограничения

- Модели — бесплатные OpenRouter; стабильность и tool-use проверяются
  smoke-тестом. При деградации — сменить модель в `orchestration-spec.md`
  и во frontmatter роли, затем `opencode reload`.
- Оркестратор не пишет state: решения передаются в промптах следующей роли.
- Интеграционные тесты Agreemod требуют кред и сети — human gate.
- Публичный URL воркера не хранится (AD-017), поэтому health-check
  production-бота выполняет человек.
