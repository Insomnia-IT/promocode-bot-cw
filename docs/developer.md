# Инструкция разработчика

## Настройка окружения

### Требования

- Node.js 22+
- npm 9+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) (`npm install -g wrangler`)
- Аккаунт Cloudflare с включёнными Workers, D1 и Analytics Engine

### Установка

```bash
git clone <repo-url>
cd promocode_bot_cw
npm install
```

### Конфигурация

1. **Локальная разработка:** `cp .dev.vars.example .dev.vars` → заполнить BOT_TOKEN, ADMINS.
   D1_DATABASE_ID не требуется — D1 эмулируется miniflare.
   **Новые секреты** (для метрик): `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` — опциональны локально,
   без них метрики не пишутся, остальная функциональность работает.

2. **Деплой:** секреты загружаются из `.stage.vars` / `.prod.vars` через `--secrets-file`
   (см. `docs/deployment.md`). Шаблоны: `.stage.vars.example`, `.prod.vars.example`.

3. Публичная конфигурация — `app.config.ts` (лимиты, названия скидок, настройки). Редактируется
   как обычный TypeScript-файл с JSDoc-комментариями.

4. Hardcoded-списки — в `hardcoded/*.txt` файлах (скопировать из `.txt.template`,
   заполнить никнеймами; вшиваются в бандл при деплое).

5. **database_id** не хранится напрямую в `wrangler.jsonc` — используется плейсхолдер
   (`__D1_DATABASE_ID_STAGING__` / `__D1_DATABASE_ID_PRODUCTION__`), который заменяется
   pre-deploy скриптом `scripts/inject-db-id.mjs`.

6. Типы биндингов генерируются автоматически через `npm run gen:types`.
   Отдельный ручной запуск `wrangler types` не требуется.

7. Флаг `nodejs_compat` включен в `wrangler.jsonc` — обязателен для совместимости с `xlsx`.

### Локальный запуск

```bash
npm run dev
```

Для тестирования webhook локально — использовать ngrok или `wrangler dev --env staging --remote`.

> **Примечание:** `npm run dev` запускает `wrangler dev --env staging`. Конфигурация D1
> берётся из `env.staging` в `wrangler.jsonc`. Для локальной разработки D1 эмулируется
> встроенным miniflare, поэтому реальный database_id не требуется.

---

## Структура проекта

```
src/
  index.ts        # Точка входа Worker (webhook + API routing)
  handlers.ts     # grammY-обработчики команд и сообщений
  logic.ts        # Бизнес-логика (auth, лимиты, выдача, парсинг, /stat, /metrics)
  db.ts           # D1-запросы и инициализация схемы
  agreemod.ts     # HTTP-клиент Agreemod API
  config.ts       # Загрузка и валидация конфигурации
  texts.ts        # Единый каталог всех пользовательских текстов
  types.ts        # Типы и интерфейсы
  metrics.ts      # Сервис бизнес-метрик (Analytics Engine, fire-and-forget)
  api.ts          # REST API для дашборда (5 эндпоинтов, прокси Analytics Engine SQL API)
  file-processor.ts # Durable Object для CPU-тяжёлого парсинга (30s CPU budget)
  global.d.ts     # Декларация типов для импорта .txt-файлов

app.config.ts     # Публичная конфигурация (лимиты, названия скидок)

dashboard/
  index.html      # Chart.js SPA (тёмная тема, period switcher)
  app.js          # Логика дашборда: fetch API, Chart.js, gauge bars, auto-refresh 30s
  _worker.js      # Pages Functions прокси (/api/metrics/* → Worker, статика → env.ASSETS)

scripts/
  ensure-txt.mjs  # Проверка hardcoded-списков перед деплоем
  inject-db-id.mjs # Подстановка database_id и ANALYTICS_DATASET из .vars в wrangler.jsonc
  restore-db-id.mjs # Восстановление wrangler.jsonc после деплоя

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
     {"username": "dmitriisamsonov", "expectedRole": "org", "hardcodedGroups": []},
     {"username": "artopiums", "expectedRole": "volunteer", "hardcodedGroups": []}
   ]
   ```
   Каждый объект содержит:
   - `username` — Telegram-никнейм без @
   - `expectedRole` — ожидаемая роль после прохождения всего pipeline (`org`, `hr`, `volunteer`, или `null` если пользователь не должен пройти аутентификацию)
   - `hardcodedGroups` — массив ролей (`"org"`, `"hr"`, `"volunteer"`), в hardcoded-списках которых числится пользователь. Используется только при `useAgreemod: false`. Пустой массив если пользователь тестируется через Agreemod API.

   HR-детекция теперь работает только через `direction_uuid` в participations Agreemod:
   ```json
   {"username": "artopiums", "expectedRole": "volunteer", "hardcodedGroups": []}
   ```
   HR-роль присваивается, если `participation.direction_uuid === hrDirectionUuid`. Без совпадения — `volunteer`.
   
   Файл в `.gitignore` — имена не публикуются.

2. **Установить переменные окружения** — логин и пароль для Agreemod API
   (из `.stage.vars`):
   ```bash
   export $(grep -v '^#' .stage.vars | xargs) && npm test
   ```
   Или выборочно через `.stage.vars`:
   ```bash
   export $(grep -E '^(AGREEMOD_URL|AGREEMOD_LOGIN|AGREEMOD_PASSWORD)=' .stage.vars) && npm test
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

## Стиль кода

### JSDoc

Все экспортируемые функции, классы, типы и интерфейсы должны иметь JSDoc-комментарии на русском языке.

```typescript
/**
 * Определяет роль пользователя из данных Agreemod API.
 * Использует participations: фильтр по currentYear → orgStatuses
 * → volunteerStatuses + direction_uuid для HR.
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

---

## Бизнес-метрики

Метрики пишутся в Cloudflare Analytics Engine (binding `ANALYTICS`). Имя датасета задаётся через env-переменную `ANALYTICS_DATASET` (из `.vars`). Для staging используется отдельный датасет (`promocode_bot_staging_metrics`), для production — свой (`promocode_bot_production_metrics`). Fallback: `promocode_bot_metrics`.

**7 типов событий:**
- `claim` — выдача промокода (success / limit_exceeded / no_codes)
- `auth` — аутентификация (success, denied, not_found, no_username, error)
- `file_upload` — загрузка файла (success, fail)
- `command` — любая команда (с именем команды)
- `spam` — антиспам сработал
- `timing` — время выполнения операции (processing_ms)
- `system_error` — необработанная ошибка grammY (error)

**Для локальной разработки** метрики не пишутся без binding `ANALYTICS` — сервис корректно
работает и без них. При деплое binding подставляется автоматически из `wrangler.jsonc`.

**Дашборд** — статический SPA в `dashboard/`, деплоится отдельно в Cloudflare Pages.
Запрашивает данные через `/api/metrics/*` эндпоинты этого же Worker.
