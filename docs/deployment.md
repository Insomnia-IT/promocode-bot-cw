# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers одной командой.
Конфигурация разделена на две части:

- **`wrangler.jsonc`** — коммитится в git. Содержит инфраструктурную конфигурацию
  (D1 binding, Analytics Engine binding, secrets declaration, observability). `database_id` и имя датасета `ANALYTICS` — плейсхолдеры,
  подставляются pre-deploy скриптом `scripts/inject-db-id.mjs`.
  Значения секретов загружаются из `.vars` файлов через `--secrets-file`.
  Типы биндингов генерируются автоматически (`npm run gen:types`).
- **`app.config.ts`** — коммитится в git. Вся публичная бизнес-конфигурация
  (лимиты, названия скидок, настройки). Редактируется как обычный JSON-файл.

Два окружения:
- **staging** — `promocode-bot-staging` (ручной деплой)
- **production** — `promocode-bot-production` (ручной деплой)

Везде далее: `{env}` — плейсхолдер, заменяемый на `staging` или `production`.
Команды с `staging` — пример, для production замените соответствующие имена.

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

Вставить полученные `database_id` в `.stage.vars` / `.prod.vars` → `D1_DATABASE_ID`.

> **Важно:** `wrangler d1 create` предлагает binding-имя (например, `promocode_bot_db_staging`).
> **Игнорируйте его.** В `wrangler.jsonc` binding должен быть строго `"DB"` — именно так
> к нему обращается код (`env.DB`). Поле `"binding": "DB"` не менять.

`database_id` и имя датасета Analytics Engine не хранятся напрямую в `wrangler.jsonc` — вместо них используются
плейсхолдеры (`__D1_DATABASE_ID_STAGING__` / `__D1_DATABASE_ID_PRODUCTION__` и
`__ANALYTICS_DATASET_STAGING__` / `__ANALYTICS_DATASET_PRODUCTION__`).
Pre-deploy скрипт `scripts/inject-db-id.mjs` подставляет реальные значения из `.vars` файла,
post-deploy скрипт `scripts/restore-db-id.mjs` возвращает плейсхолдеры обратно.

> Для локальной разработки (`npm run dev`) используется `wrangler dev --env staging`,
> который берёт конфигурацию D1 из `env.staging`. Локально D1 эмулируется miniflare,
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
| `ANALYTICS_DATASET` | Нет | Имя датасета Analytics Engine (по умолчанию `promocode_bot_metrics`). Для staging/production задаётся в `.vars` | — |
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook | `openssl rand -hex 32` |
| `AGREEMOD_URL` | Нет | URL Agreemod API | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |
| `CF_ACCOUNT_ID` | Нет (без метрик) | Cloudflare Account ID | Cloudflare Dashboard → Workers → Account ID |
| `CF_ANALYTICS_TOKEN` | Нет (без метрик) | API-токен с правом Analytics Read | Cloudflare Dashboard → My Profile → API Tokens → Create → Analytics Read |

> **Для работы метрик и дашборда** нужны `CF_ACCOUNT_ID` и `CF_ANALYTICS_TOKEN`.
> Без них метрики не записываются (ошибок нет — просто игнорируются), и API дашборда
> возвращает пустые данные. Основная функциональность бота работает без них.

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

### 6. Analytics Engine

Analytics Engine включается автоматически при деплое через binding в `wrangler.jsonc`:

```json
"analytics_engine_datasets": [
  {
    "binding": "ANALYTICS",
    "dataset": "__ANALYTICS_DATASET_STAGING__"
  }
]
```

Отдельного создания dataset не требуется — он создаётся при первой записи data point.
Без токена `CF_ANALYTICS_TOKEN` метрики всё равно пишутся в Analytics Engine
(через `writeDataPoint()`), но API для дашборда не может их прочитать.

### 7. Деплой (staging)

```bash
npm run deploy:staging
```

### 8. Установить webhook

```bash
curl "https://api.telegram.org/bot{STAGING_BOT_TOKEN}/setWebhook?url=https://promocode-bot-staging.{subdomain}.workers.dev&secret_token={STAGING_WEBHOOK_SECRET}"
```

### 9. Проверить работу

Отправить `/start` боту в Telegram.

---

## Деплой дашборда (Cloudflare Pages)

Дашборд — статический SPA в папке `dashboard/`. Деплоится отдельно в Cloudflare Pages.

### Как это работает

`dashboard/_worker.js` — Pages Functions прокси, который:

- Запросы к `/api/metrics/*` перенаправляет на Worker с метриками (URL берётся из переменной окружения `API_BASE`)
- Всё остальное (`index.html`, `app.js`) отдаёт как статику через `env.ASSETS`

**Важно:** URL Worker **не хардкодится** в коде — он задаётся через переменную окружения
в Cloudflare Pages Dashboard. Это позволяет менять целевой Worker без передеплоя дашборда.

### Через Wrangler CLI

---
**Staging и production — разные Pages-проекты.** Оба используют один и тот же код из `dashboard/`, но с разным `API_BASE`:
- staging-дашборд → `API_BASE: https://promocode-bot-staging.{subdomain}.workers.dev`
- production-дашборд → `API_BASE: https://promocode-bot-production.{subdomain}.workers.dev`

Создаётся каждый проект один раз (через CLI или веб-интерфейс), затем деплоится отдельно:

```bash
# staging
npx wrangler pages deploy dashboard/ --project-name promocode-bot-dashboard-staging --branch main

# production
npx wrangler pages deploy dashboard/ --project-name promocode-bot-dashboard-production --branch main
```

---

При первом деплое wrangler спросит:
- `Create a new project?` → Yes
- `Enter the production branch name:` → укажи ветку, из которой планируешь развёртывать дашборд (обычно `main`).

  Production branch — важная настройка: Cloudflare Pages считает production-окружением только деплои, пришедшие с этой ветки. `wrangler pages deploy` без `--branch` использует текущую git-ветку:
  - Если ветка совпадает с production branch → обновляется основной URL (`{project}.pages.dev`)
  - Если не совпадает → деплой уходит в preview (`{hash}.{project}.pages.dev`), основной URL не меняется

  Уже ошиблись? Исправляется в настройках: Cloudflare Dashboard → Workers & Pages → проект → Settings → Build settings → Production branch.

  **Совет:** всегда указывай `--branch main` при деплое, чтобы явно задать ветку независимо от того, в какой ветке git вы находитесь:
  ```bash
  npx wrangler pages deploy dashboard/ --project-name {PAGES_PROJECT_NAME} --branch main
  ```

### Через веб-интерфейс Cloudflare

| № | Действие |
|---|----------|
| 1 | Зайти в [Cloudflare Dashboard](https://dash.cloudflare.com) |
| 2 | Workers & Pages → **Create** → **Pages** |
| 3 | Выбрать **Connect to Git** (рекомендуется) или **Upload assets** |
| 4 | **Connect to Git:** выбрать репозиторий → ветка → **Build output directory:** `dashboard` |
| 5 | **Upload assets:** перетащить папку `dashboard/` в окно браузера |
| 6 | Project name: `{PAGES_PROJECT_NAME}` (можно любое) |
| 7 | Production branch: указать ветку для продакшен-деплоя |
| 8 | Build command: оставить пустым |
| 9 | Build output directory: `dashboard` |
| 10 | Нажать **Save and Deploy** |

После деплоя дашборд доступен по URL вида `https://{project-name}.pages.dev`.

> **Примечание:** После первого деплоя SSL-сертификат может разъезжаться по edge несколько минут.
> Если браузер показывает `SSL_ERROR_NO_CYPHER_OVERLAP` — подождать и обновить страницу.

### Настройка переменных окружения

После деплоя нужно указать URL Worker с метриками:

| № | Действие |
|---|----------|
| 1 | Cloudflare Dashboard → Workers & Pages → **{PAGES_PROJECT_NAME}** |
| 2 | Вкладка **Settings** → **Environment variables** (в разделе Production) |
| 3 | **Add variable** → имя: `API_BASE`, значение: полный URL до Worker (без слеша на конце) |
| 4 | Нажать **Save** |

Пример значения `API_BASE`:

```
https://promocode-bot-staging.{subdomain}.workers.dev
```

**Без `/api/metrics`** — `_worker.js` подставляет путь автоматически.

### Переменные окружения

| Переменная | Обязательная? | Описание |
|---|---|---|
| `API_BASE` | ✅ Да | Полный URL до Cloudflare Worker, например `https://promocode-bot-staging.{subdomain}.workers.dev` |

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
# Экспорт всей базы в SQL-файл
npx wrangler d1 export promocode-bot-db-{env} --remote --output backup.sql

# Импорт из бэкапа (в новую базу)
npx wrangler d1 execute new-database --file=backup.sql

# Экспорт отдельной таблицы
npx wrangler d1 execute promocode-bot-db-{env} --remote \
  --command "SELECT * FROM code" --json > codes.json
```

Рекомендуется делать бэкап:
- Перед каждой загрузкой нового файла с промокодами
- Перед обновлением конфигурации с изменением схемы
- Периодически (раз в неделю) для продакшен-окружения
