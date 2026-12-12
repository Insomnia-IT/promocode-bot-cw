# Инструкция разработчика

## Настройка окружения

### Требования

- Node.js 22+
- npm 9+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) (`npm install -g wrangler`)
- Аккаунт Cloudflare с включёнными Workers и D1

### Установка

```bash
git clone <repo-url>
cd promocode_bot_cw
npm install
```

### Конфигурация

1. **Локальная разработка:** `cp .dev.vars.example .dev.vars` → заполнить BOT_TOKEN, ADMINS.
   D1_DATABASE_ID не требуется — D1 эмулируется miniflare. `.dev.vars` — единственный
   оставшийся `.vars`-файл, нужен только для локального `wrangler dev` (в git не попадает).

2. **Полноценный dev-контур** (ручной тест в Telegram): отдельный dev-бот + воркер + D1.
   `npm run db:seed:dev` (тестовые данные) → `npm run deploy:dev` + `npm run deploy:dashboard:dev`.

3. **Деплой:** секреты живут на Cloudflare (`wrangler secret put --env <env>`, см.
   `docs/deployment.md`). Никаких `.stage.vars` / `.prod.vars` и `--secrets-file` больше нет.

4. Публичная конфигурация — `app.config.ts` (лимиты, названия скидок, настройки). Редактируется
   как обычный TypeScript-файл с JSDoc-комментариями.

5. Hardcoded-списки — в `hardcoded/*.txt` файлах (скопировать из `.txt.template`,
   заполнить никнеймами; вшиваются в бандл при деплое).

5. **database_id** хранится напрямую в `wrangler.jsonc` (не секрет, стабильный идентификатор
   ресурса, AD-015). Плейсхолдеров и pre/post-deploy скриптов подстановки нет.

6. Типы биндингов генерируются автоматически через `npm run gen:types`.
   Отдельный ручной запуск `wrangler types` не требуется.

7. Флаг `nodejs_compat` включен в `wrangler.jsonc` — обязателен для совместимости с `xlsx`.

### Локальный запуск

```bash
npm run dev
```

Для тестирования webhook локально — использовать ngrok или `wrangler dev --env dev --remote`.

> **Примечание:** `npm run dev` запускает `wrangler dev --env dev`. Конфигурация D1
> берётся из `env.dev` в `wrangler.jsonc`. Для локальной разработки D1 эмулируется
> встроенным miniflare, поэтому реальный database_id не требуется.

> **Полноценный dev-контур** (для ручного теста в реальном Telegram): отдельный
> dev-бот + воркер + D1. Заполнить данными — `npm run db:seed:dev`, задеплоить —
> `npm run deploy:dev` и `npm run deploy:dashboard:dev`. Подробнее — `docs/deployment.md`.

---

## Структура проекта

```
src/
  index.ts        # Точка входа Worker (webhook + API routing)
  handlers.ts     # grammY-обработчики команд и сообщений
  logic.ts        # Бизнес-логика (auth, лимиты, выдача, парсинг, /stat, /stat_text, /metrics)
  db.ts           # D1-запросы (CRUD; схема — в миграциях migrations/*.sql)
  agreemod.ts     # HTTP-клиент Agreemod API
  config.ts       # Загрузка и валидация конфигурации
  texts.ts        # Единый каталог всех пользовательских текстов
  types.ts        # Типы и интерфейсы
  metrics.ts      # Сервис бизнес-метрик (D1 log_event, fire-and-forget)
  file-processor.ts # Durable Object для CPU-тяжёлого парсинга (30s CPU budget)
  global.d.ts     # Декларация типов для импорта .txt-файлов

app.config.ts     # Публичная конфигурация (лимиты, названия скидок)

dashboard/
  wrangler.jsonc  # Конфиг Worker'а дашборда (static assets + D1, env dev/staging/production)
  worker.js       # Обработчик /api/metrics/*: прямые D1-запросы, статика → env.ASSETS
  public/
    index.html    # Chart.js SPA (тёмная тема, period switcher, плашки статуса)
    app.js        # Логика дашборда: fetch API, Chart.js, gauge bars, auto-refresh 1h

scripts/
  ensure-txt.mjs       # Проверка hardcoded-списков перед деплоем
  seed-dev.mjs         # Детерминированный генератор тестовых данных для dev-D1
  backfill-roles.mjs   # Одноразовый backfill user.role через Agreemod API
  migrate-ae-to-d1.mjs # Одноразовая миграция исторических метрик из AE в D1

tests/
  unit/           # Юнит-тесты (мок agreemod, db, metrics)
  integration/    # Интеграционные тесты (реальный agreemod-dev)

docs/
  architecture.md          # C4-модель + описание архитектуры
  developer.md             # Эта инструкция
  deployment.md            # Инструкция по развёртыванию
  admin.md                 # Администрирование (команды, дашборд, бэкапы)
  ARCHITECTURE_DECISIONS.md # ADR (Architectural Decision Records)

hardcoded/        # Шаблоны hardcoded-списков
```

## Запуск тестов

```bash
# Все тесты
npm test

# В режиме watch
npm run test:watch

# С покрытием
npm run test:coverage

# Проверка типов
npm run typecheck   # gen:types + tsc --noEmit

# Линтинг + форматирование
npm run lint
```

### Интеграционные тесты (Agreemod API)

Интеграционные тесты в `tests/integration/agreemod.test.ts` проверяют живой Agreemod API:
структуру ответа, маппинг ролей, формат participations (year, direction_uuid, role).

Для запуска нужно:

1. **Подготовить фикстуру.** Скопировать шаблон:
   ```bash
   cp tests/fixtures/test-users.example.json tests/fixtures/test-users.json
   ```
   Заполнить массив объектов:
   ```json
   [
     {"username": "user1", "expectedRole": "org", "hardcodedGroups": []},
     {"username": "user2", "expectedRole": "volunteer", "hardcodedGroups": []}
   ]
   ```
   Каждый объект содержит:
   - `username` — Telegram-никнейм без @
   - `expectedRole` — ожидаемая роль после прохождения всего pipeline (`org`, `hr`, `volunteer`, или `null` если пользователь не должен пройти аутентификацию)
   - `hardcodedGroups` — массив ролей (`"org"`, `"hr"`, `"volunteer"`), в hardcoded-списках которых числится пользователь. Используется только при `useAgreemod: false`. Пустой массив если пользователь тестируется через Agreemod API.

   HR-детекция теперь работает только через `direction_uuid` в participations Agreemod:
   ```json
   {"username": "user2", "expectedRole": "volunteer", "hardcodedGroups": []}
   ```
   HR-роль присваивается, если хотя бы одно волонтёрское участие за текущий год имеет
   `direction_uuid === hrDirectionUuid` (порядок участий не важен). Без совпадения — `volunteer`.
   
   Файл в `.gitignore` — имена не публикуются.

2. **Установить переменные окружения** — логин и пароль для Agreemod API:
   ```bash
   export AGREEMOD_URL=https://agreemod.insomniafest.ru/api/v1/
   export AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass
   npm test
   ```

3. **Результат.** Если фикстура или креды отсутствуют — тесты пропускаются
   (9 файлов passed, 1 skipped). Если всё настроено — тесты бегут для всех
пользователей из фикстуры: структурные проверки (7 тестов),
    authenticateUser pipeline для каждого пользователя (1 тест на пользователя),
    participations — формат и роль (4 теста).

### Запуск только интеграционных

```bash
npm test -- tests/integration/agreemod.test.ts
```

### Запуск только юнит-тестов

```bash
npm test -- tests/unit/
```

## Мутационное тестирование (не настроено)

StrykerJS в проекте не установлен. Тесты должны писаться с учётом будущего мутационного
тестирования (см. AGENTS.md, раздел 8.2).
Целевые пороги покрытия заданы в `vitest.config.ts` (statements: 80%, branches: 80%,
functions: 90%, lines: 75%). Не блокируют CI, используются как ориентир.

---

## Оркестрация субагентов (OpenCode)

В `.opencode/` лежит project-local оркестрация разработки (AD-021): пять ролей
(`promocode-orchestrator`, `planner`, `implementer`, `verifier`, `reviewer`),
права во frontmatter агентов и базовые запреты в `.opencode/opencode.jsonc`.
Подробный обзор — `.opencode/orchestration.md`, профиль проекта и спецификация —
`.opencode/project-profile.md` и `.opencode/orchestration-spec.md`.

```bash
# После правок агентов — перезагрузить конфиг
opencode reload

# Проверить эффективные роли и права
opencode debug agents

# Запуск (только НОВОЙ сессией: живая сессия промпт не перечитывает)
opencode run --agent promocode-orchestrator "Задача: <описание>"

# Static + behavioral проверка оркестрации
bash .opencode/smoke-test.sh
```

Оркестратор не имеет прав на `shell`/`edit`/`execute`; единственный писатель —
`promocode-implementer`. Deploy, миграции D1, секреты, `db:seed:dev` и
`git commit/push` — human gates: их выполняет человек. Handoff-отчёты
`.opencode/state/*-report-*.md` — рантайм и не коммитятся.

---

## Стиль кода

### JSDoc

Все экспортируемые функции, классы, типы и интерфейсы должны иметь JSDoc-комментарии на русском языке.

```typescript
/**
 * Определяет роль пользователя из данных Agreemod API.
 * Использует participations: фильтр по currentYear → полный проход по всем
 * участиям года: orgStatuses → org; volunteerStatuses + direction_uuid → hr/volunteer.
 * @param contact — контакт из Agreemod API
 * @param config — конфигурация (orgStatuses, volunteerStatuses, hrDirectionUuid, currentYear)
 * @returns роль ('org', 'hr', 'volunteer') или null если не определена
 */
export function roleFromAgreemod(contact: AgreemodContact, config: AppConfig): Role | null {
```

### Тексты

Все строки, которые видит пользователь, находятся в `src/texts.ts`.
Никакой другой файл не должен содержать пользовательских текстов.

### Типы

Избегать `any`. Все функции имеют явную сигнатуру.

### Лаконичность

Код должен быть простым для чтения человеком.
Избегать избыточных абстракций (никаких DI-контейнеров, фабрик фабрик).
Проект небольшой — 12 файлов в `src/` + `dashboard/`, каждый с одной чёткой ответственностью.

---

## Логирование

Используется структурированное JSON-логирование (Workers best practice):
```typescript
console.log(JSON.stringify({ event: 'name', key: value }));
console.error(JSON.stringify({ event: 'error_name', error: message }));
```

Это делает логи searchable и filterable в Cloudflare Dashboard → Workers → Logs.
Неструктурированные строки (`console.log('text')`) не допускаются.

С 2026-12-01 логи и трейсы Cloudflare делят лимит 0,5 ГБ/сутки на аккаунт (Free).
Трейсы и invocation-логи выключены (AD-014), custom-логи сохраняются на 100%.
Поэтому `console.*` в коде — это только ошибки и значимые edge-case, а не
трассировка каждого запроса. Для отладки бизнес-потока используйте D1
(`log_event`), а не Cloudflare-логи.

---

## Бизнес-метрики

Метрики пишутся в таблицу `log_event` базы D1 через `MetricsService.track()`.
Запись fire-and-forget через `ctx.waitUntil()` — не добавляет latency ответу пользователя.

**6 типов событий:**
- `claim` — выдача промокода (success / limit_exceeded / no_codes)
- `auth` — аутентификация (success, denied, not_found, no_username, error)
- `file_upload` — загрузка файла (success, fail)
- `command` — любая команда (с именем команды)
- `spam` — антиспам сработал
- `system_error` — необработанная ошибка grammY (error)

**Для локальной разработки** метрики пишутся в эмулируемый D1 (miniflare) — никаких
дополнительных секретов не требуется.

**Дашборд** — отдельный Worker (`dashboard/`) со static assets, деплоится отдельно от бота.
`dashboard/worker.js` читает данные напрямую из D1 (не прокси к боту); статику отдаёт
биндинг `ASSETS`, а через `run_worker_first: ["/api/*"]` воркер получает только API-запросы.
Типы скидок и лимиты дашборд не дублирует — берёт из бота через `GET /api/config`
(service binding `BOT`), при недоступности бота переходит на типы из D1.
