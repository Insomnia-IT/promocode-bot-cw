# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers одной командой.
Конфигурация разделена на две части:

- **`wrangler.jsonc`** — коммитится в git. Содержит инфраструктурную конфигурацию
  (D1 binding, Durable Object, secrets declaration, observability). `database_id` — плейсхолдер,
  подставляется pre-deploy скриптом `scripts/inject-db-id.mjs`.
  Значения секретов загружаются из `.vars` файлов через `--secrets-file`.
  Типы биндингов генерируются автоматически (`npm run gen:types`).
- **`app.config.ts`** — коммитится в git. Вся публичная бизнес-конфигурация
  (лимиты, названия скидок, настройки). Редактируется как обычный JSON-файл.

Три окружения:
- **dev** — `promocode-bot-dev` (полноценный контур для разработки и ручного теста в Telegram; отдельный dev-бот)
- **staging** — `promocode-bot-staging` (проверка на копии прод-данных)
- **production** — `promocode-bot-production` (реальные пользователи)

Везде далее: `{env}` — плейсхолдер, заменяемый на `dev`, `staging` или `production`.
Команды с `staging` — пример, для других окружений замените соответствующие имена.

Dev-контур заполняется тестовыми данными через `npm run db:seed:dev`
(детерминированный генератор, синтетика), деплой — `npm run deploy:dev` + `npm run deploy:dashboard:dev`.

---

## Первичная настройка

### 1. Клонировать и установить зависимости

```bash
git clone <repo-url>
cd promocode_bot_cw
npm install
```

### 2. Создать базы данных D1

```bash
npx wrangler d1 create promocode-bot-db-staging
npx wrangler d1 create promocode-bot-db-production
```

Вставить полученные `database_id` в `.stage.vars` / `.prod.vars` / `.dev.vars` → `D1_DATABASE_ID`.

> **Важно:** `wrangler d1 create` предлагает binding-имя (например, `promocode_bot_db_staging`).
> **Игнорируйте его.** В `wrangler.jsonc` binding должен быть строго `"DB"` — именно так
> к нему обращается код (`env.DB`). Поле `"binding": "DB"` не менять.

#### Схема БД (миграции)

Схема описана в version-controlled миграциях (`migrations/*.sql`) и **не создаётся в рантайме**.
Применяется при деплое командой `wrangler d1 migrations apply` (учёт — в таблице `d1_migrations`).

```bash
# Применить миграции вручную (например, для production — отдельно, под контролем):
npm run db:migrate:dev        # dev
npm run db:migrate:staging    # staging
npm run db:migrate:production # production (осознанно)

# deploy:dev и deploy:staging применяют миграции автоматически перед деплоем кода.
# deploy:production НЕ применяет миграции автоматически — запускайте db:migrate:production отдельно.
```

Новая схема = новый файл `migrations/0002_*.sql` (не редактировать `0001_init.sql`).
Baseline `0001_init.sql` идемпотентен (`IF NOT EXISTS`) — безопасен на уже существующих БД.

`database_id` не хранится напрямую в `wrangler.jsonc` — вместо него используются
плейсхолдеры (`__D1_DATABASE_ID_DEV__` / `__D1_DATABASE_ID_STAGING__` / `__D1_DATABASE_ID_PRODUCTION__`).
Pre-deploy скрипт `scripts/inject-db-id.mjs` подставляет реальное значение (и `WORKER_PUBLIC_URL`) из `.vars` файла,
post-deploy скрипт `scripts/restore-db-id.mjs` возвращает плейсхолдеры обратно.

> Для локальной разработки (`npm run dev`) используется `wrangler dev --env dev`,
> который берёт конфигурацию D1 из `env.dev`. Локально D1 эмулируется miniflare,
> поэтому реальный database_id не требуется.

### 3. Настроить секреты

Секреты хранятся в `.vars` файлах (по одному на окружение) и загружаются
вместе с кодом при деплое через флаг `--secrets-file`.

```bash
cp .stage.vars.example .stage.vars
vim .stage.vars   # заполнить BOT_TOKEN, ADMINS
```

Файлы .vars находятся в `.gitignore` и не коммитятся. Шаблоны `.vars.example`
коммитятся с пустыми значениями и описанием полей.

| Секрет | Обязательный? | Описание | Как получить |
|---|---|---|---|
| `BOT_TOKEN` | ✅ Да | Токен бота | `@BotFather` → `/mybots` → API Token |
| `ADMINS` | ✅ Да | Никнеймы админов через запятую | Telegram-никнеймы пользователей с правами админа |
| `D1_DATABASE_ID` | ✅ Да (для деплоя) | ID базы D1 | `npx wrangler d1 create <name>` |
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook | `openssl rand -hex 32` |
| `AGREEMOD_URL` | Нет | URL Agreemod API | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |

> **Интеграционные тесты с Agreemod:** для запуска нужны креды
> `AGREEMOD_LOGIN` / `AGREEMOD_PASSWORD` и подготовленная фикстура
> `tests/fixtures/test-users.json`.
> См. раздел «Интеграционные тесты» в `README.md`.

### 4. Создать hardcoded-списки

```bash
cp hardcoded/hardcoded_org.txt.template hardcoded/hardcoded_org.txt
cp hardcoded/hardcoded_hr.txt.template hardcoded/hardcoded_hr.txt
cp hardcoded/hardcoded_volunteer.txt.template hardcoded/hardcoded_volunteer.txt
```

Отредактировать `.txt` файлы — добавить никнеймы (по одному на строку, с @ или без).
Файлы находятся в `.gitignore` и не коммитятся.

Списки вшиваются в JS-бандл при сборке wrangler/esbuild.
Размер списка ограничен размером бандла Worker (1 МБ free / 10 МБ paid).

### 5. Настроить публичную конфигурацию

Файл `app.config.ts` содержит бизнес-логику доступов (коммитится в git,
общий для всех окружений):

- **`limits`** — какие типы скидок и в каком количестве доступны каждой роли.
  `-1` = безлимит, `0` = нет доступа (кнопка не показывается),
  положительное число = лимит. Проверка: сначала общий лимит (`total`), потом на тип.
- **`discountTypes`** — массив типов скидок: `{ id, discountName, category }`. `id` используется в лимитах, БД, callback data. `discountName` — на кнопках и в статистике. `category` — `'percentage'` (не архивируется) / `'fixed'` (архивируется при перезагрузке).
- **`orgStatuses`** — список статусов в Agreemod, которых бот считает организаторами. Если у пользователя хотя бы один такой статус → роль `org`. По умолчанию: организатор, бригадир, зам. руководителя.
- **`volunteerStatuses`** — список статусов, которых бот считает волонтёрами. По умолчанию: волонтёр, волонтёр нефед. локации, медик, лектор, лидер нефед. локации. Если UUID направления совпадает с `hrDirectionUuid` → `hr`, иначе `volunteer`.
- **`currentYear`** — текущий год фестиваля. Учитываются только участия за этот год.
- **`hrDirectionUuid`** — UUID HR-направления в базе Agreemod (`5597c445-8212-4852-a73a-237fe0afb812`). Direction-based HR-детекция: если `participation.direction_uuid` совпадает — волонтёр становится HR. Если UUID не заполнен — волонтёр получает роль `volunteer`.
- **`requestLimitSeconds`** — интервал антиспама в секундах (по умолчанию 0.5).

При изменении настроек — задеплоить бота (`npm run deploy:staging`).

### 6. Деплой (staging)

```bash
npm run deploy:staging
```

### 7. Установить webhook

```bash
curl "https://api.telegram.org/bot{STAGING_BOT_TOKEN}/setWebhook?url=https://promocode-bot-staging.{subdomain}.workers.dev&secret_token={STAGING_WEBHOOK_SECRET}"
```

URL webhook должен совпадать со значением `WORKER_PUBLIC_URL` в `.vars` —
иначе плашка Telegram на дашборде покажет рассинхрон (`/health/telegram`).

### 8. Проверить работу

Отправить `/start` боту в Telegram.

---

## Деплой дашборда (Workers static assets)

Дашборд — отдельный Worker: статика в `dashboard/public/`, API в `dashboard/worker.js`.
Деплоится отдельно от бота, но тем же аккаунтом Cloudflare.

### Как это работает

`dashboard/worker.js` читает данные напрямую из D1:

- Запросы к `/api/metrics/*` выполняет SQL-запросы к D1 (полная копия логики эндпоинтов)
- Всё остальное (`index.html`, `app.js`) отдаёт биндинг `ASSETS` из `dashboard/public/`
- `run_worker_first: ["/api/*"]` — воркер получает только API-запросы, статику edge отдаёт сам
- Для индикатора статуса бота обращается к нему через service binding `BOT` (`/health`)

**Важно:** D1 binding `DB` и service binding `BOT` заданы в `dashboard/wrangler.jsonc` для
каждого окружения. `database_id` подставляется из `.vars` скриптом `inject-db-id.mjs` перед
деплоем, в git хранится только плейсхолдер.

Service binding, а не внешний HTTP-запрос: Cloudflare блокирует обращения Worker → Worker
на `workers.dev` (ошибка 1042), поэтому статус бота пингуется только через биндинг.
Он же означает, что дашборд и бот должны жить в одном аккаунте Cloudflare.

### Нагрузка на D1 и кэш (free tier)

D1 free tier: 5 млн rows read/сутки. Дашборд — главный потребитель, поэтому:

- **Cache API** (`caches.default`) кэширует ответы `/api/metrics/*`: summary/timeseries/users
  на 15 минут, health/errors — на 5. Кэшируется только ответ 200, при ошибке кэша —
  прозрачный fallback на прямой запрос. `?nocache=1` обходит кэш.
- **Автообновление** дашборда — раз в час (`REFRESH_MS` в `app.js`), есть кнопка «↻ Обновить».
- **Консолидация**: `summary` — 5 запросов (условная агрегация период/всё-время),
  `users` — 1 запрос.

Замер на staging: ~10 тыс. rows read/час при 10 вкладках (было ~3.8 млн/сутки).
CPU invocation ~5 мс (лимит 10 мс). Диагностика: `wrangler d1 insights <db> --sort-by=reads`.

### Деплой

```bash
# staging
npm run deploy:dashboard:staging

# production
npm run deploy:dashboard:production
```

Скрипты делают три шага: подстановка значений из `.vars` → `wrangler deploy -c dashboard/wrangler.jsonc --env <env>`
→ восстановление конфига из бэкапа.

**Не деплоить вручную без `--env`.** Верхнеуровневый `name` в конфиге намеренно отличается от боевых
имён, поэтому случайный `wrangler deploy -c dashboard/wrangler.jsonc` создаст мусорный воркер
`insomnia-giver-bot-dashboard-local`, но не перезапишет staging или production.

Адреса после деплоя:

| Контур | URL |
|---|---|
| Staging | `https://insomnia-giver-bot-dashboard-staging.{subdomain}.workers.dev` |
| Production | `https://insomnia-giver-bot-dashboard.{subdomain}.workers.dev` |

### Первый деплой

Воркер создаётся автоматически при первом `wrangler deploy`. Ничего создавать вручную не нужно.
Если у аккаунта ещё не выбран `workers.dev`-поддомен, wrangler предложит его задать.

---

## Наблюдаемость и free tier (с 2026-12-01)

С 1 декабря 2026 Cloudflare переводит Workers Logs и Workers Traces на
[Observability pricing](https://developers.cloudflare.com/observability/pricing/).
Логи, трейсы и Issues делят **один лимит на аккаунт**: на Free это **0,5 ГБ
ingested в сутки** и 7 дней хранения. При исчерпании лимита приём данных
**останавливается до 00:00 UTC** — докупить объём на Free нельзя.

### Текущие настройки

В `wrangler.jsonc` и `dashboard/wrangler.jsonc` (top-level, наследуется всеми env):

```jsonc
"observability": {
  "enabled": true,
  "logs": {
    "enabled": true,
    "head_sampling_rate": 1,
    "persist": true,
    "invocation_logs": false
  },
  "traces": {
    "enabled": false
  }
}
```

- **Трейсы выключены.** Они давали основной объём: 2–10 спанов на каждый вызов
  (D1-запросы, service binding, fetch), то есть в разы больше самих логов.
- **Invocation-логи выключены.** Одно событие на каждый запрос/крон — второй по
  объёму источник. Request-level картина остаётся в Workers Analytics.
- **Custom-логи включены на 100%.** В коде это только ошибки и edge-case
  (`grammy_error`, `agreemod_error`, `d1_query_error`, parse-skipped и т.п.),
  их единицы в сутки — терять их нельзя.
- **Cron только в production.** Keep-warm (`*/1`) нужен из-за CPU-лимита на
  холодном старте grammY. В dev/staging `crons: []` — это 2 880 лишних вызовов
  в сутки меньше.

`observability` — inheritable-ключ Wrangler, поэтому дублировать блок в
`env.dev/staging/production` не нужно.

### Что смотреть после деплоя

1. Cloudflare Dashboard → **Observability → Billable Usage** — ingestion ГБ/день
   по аккаунту. Целевой ориентир — **< 250 МБ/день** (половина лимита).
2. Worker → Observability: новые трейсы не появляются, invocation-записей нет.
3. Если ingestion приближается к 0,5 ГБ:
   - проверить, не включились ли трейсы/Issues снова;
   - найти Worker-потребитель;
   - при необходимости временно снизить `logs.head_sampling_rate` (помнить, что
     вместе с шумом пропадёт часть ошибок);
   - разобрать error-storm: повторяющиеся ошибки лучше троттлить в коде.

**Не включать Issues** (`observability.issues`) и не подключать Containers logs,
R2 Data Access Logs, AI Gateway logs к этому аккаунту без пересчёта бюджета —
они входят в тот же лимит.

Бизнес-события и ошибки бота пишутся в D1 (`log_event`) и от Cloudflare-логов
не зависят: даже при исчерпании лимита `/stat`, `/metrics` и дашборд работают.

---

## Администрирование

Все инструкции по администрированию (загрузка промокодов, команды /stat и /metrics,
дашборд, бэкапы, мониторинг) — в отдельной документации:
[docs/admin.md](docs/admin.md).

---

## Деплой (production)

```bash
# Создать .prod.vars из шаблона
cp .prod.vars.example .prod.vars
vim .prod.vars   # заполнить секретами

# Задеплоить
npm run deploy:production

# Установить webhook
curl "https://api.telegram.org/bot{PROD_BOT_TOKEN}/setWebhook?url=https://promocode-bot-production.{subdomain}.workers.dev&secret_token={PROD_WEBHOOK_SECRET}"
```

---

## Обновление hardcoded-списков

1. Отредактировать нужные `.txt` файлы
2. Выполнить `npm run deploy:{env}` (заменить `{env}` на `staging` или `production`)

Списки вшиваются в JS-бандл при сборке. Одна команда — сборка + деплой.

## Обновление секретов

```bash
vim .{env}.vars    # отредактировать значение (заменить {env} на stage или prod)
npm run deploy:{env}   # задеплоить с обновлёнными секретами
```

## Настройка HR-волонтёров в Agreemod API

Настраивается в `app.config.ts`:
- **`hrDirectionUuid`** — UUID HR-направления (`5597c445-8212-4852-a73a-237fe0afb812`).

Direction-based HR-детекция: проверяется `participations[].direction_uuid` на совпадение с этим UUID. Если совпадает — волонтёр становится HR. Если UUID не заполнен (API не вернул direction_uuid) — волонтёр получает роль `volunteer` (без hardcoded fallback).

## Переключение между staging и production ботами

Staging и production — это **разные боты** с разными токенами (или один бот, но webhook указывает только на один Worker одновременно).

Рекомендуемый подход:
- Создать два бота через @BotFather (promocode_staging_bot и promocode_bot)
- Разные `BOT_TOKEN` загрузить как секреты для staging и production
- Тестировать на staging-боте, production-бот обслуживает реальных пользователей

## Обновление промокодов

Загрузка нового файла с промокодами (CSV или XLSX) через бота делает следующее:

1. **Архивация:** все неиспользованные промокоды с **фиксированной ценой**
   (категория `'fixed'`) становятся `'archived'` —
   НО ТОЛЬКО если эти типы присутствуют в загружаемом файле.
   `'percentage'`-категория не архивируется никогда.
2. **Загрузка:** новые промокоды добавляются в базу. Если код с таким же именем уже
   существует — обновляются его `amount` и `type`, а история выдачи (`used_by`, `used_dt`)
   сохраняется.
3. Архивные коды не удаляются физически, а только помечаются как `'archived'`.
   Механизма удаления промокодов из базы не предусмотрено.

## Бэкапы базы данных D1

> Замените `{env}` на `staging` или `production` в командах ниже.

```bash
# Экспорт всей базы в SQL-файл (хранить в ~/backup/promocode_bot_cw/, НЕ в /tmp — tmpfs)
npx wrangler d1 export promocode-bot-db-{env} --remote --output ~/backup/promocode_bot_cw/backup-{env}-$(date +%Y%m%d).sql

# Импорт из бэкапа (в новую базу)
npx wrangler d1 execute new-database --file=backup.sql

# Экспорт отдельной таблицы
npx wrangler d1 execute promocode-bot-db-{env} --remote \
  --command "SELECT * FROM code" --json > codes.json
```

> Бэкапы и ценные артефакты хранить в `~/backup/<проект>/` (диск), а не в `/tmp`
> (tmpfs, RAM, очищается при перезагрузке).

Рекомендуется делать бэкап:
- Перед каждой загрузкой нового файла с промокодами
- Перед обновлением конфигурации с изменением схемы
- Периодически (раз в неделю) для продакшен-окружения
