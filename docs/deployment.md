# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers одной командой.
Конфигурация разделена на несколько частей по принципу «секретное — на Cloudflare,
публичное — в git»:

- **`wrangler.jsonc`** — коммитится в git. Содержит инфраструктурную конфигурацию
  (D1 binding с реальным `database_id`, Durable Object, декларацию секретов,
  observability) и **публичный vars** (`AGREEMOD_URL`).
  `database_id` и `AGREEMOD_URL` — не секреты, хранятся прямо здесь (AD-015).
  Никаких плейсхолдеров и pre/post-deploy скриптов подстановки нет.
- **Секреты** (`BOT_TOKEN`, `ADMINS`, `WEBHOOK_SECRET`, `AGREEMOD_LOGIN`,
  `AGREEMOD_PASSWORD`) — **не в git**. Загружаются на Cloudflare один раз на каждый
  контур командой `wrangler secret put --env <env>` и живут в шифрованном
  secret-store, привязанные к воркеру и окружению.
- **`app.config.ts`** — коммитится в git. Публичная бизнес-конфигурация
  (лимиты, названия скидок, настройки). Редактируется как обычный JSON-файл.
- **Hardcoded-списки** (`hardcoded/*.txt`) — не в git (`.gitignore`), вшиваются в бандл.

> **Собственный URL воркера (workers.dev) не хранится нигде** — ни в git, ни в
> секретах. Он содержит персональный аккаунт-поддомен, а воркер не может вывести
> его в рантайме. Health webhook строится из фактического URL, который возвращает
> Telegram (`actualUrl`); «webhook смотрит не туда» проявляется как отсутствие
> свежих апдейтов. См. AD-017.

Три окружения:
- **dev** — `promocode-bot-dev` (полноценный контур для разработки и ручного теста в Telegram; отдельный dev-бот)
- **staging** — `promocode-bot-staging` (проверка на копии прод-данных)
- **production** — `promocode-bot-production` (реальные пользователи)

Каждый контур имеет **свои** секреты (разные боты, разные креды) и **свои** публичные
значения (`database_id`, `AGREEMOD_URL`) в `wrangler.jsonc`.

Везде далее: `{env}` — плейсхолдер, заменяемый на `dev`, `staging` или `production`.
Команды с `staging` — пример, для других окружений замените соответствующие имена.

Dev-контур заполняется тестовыми данными через `npm run db:seed:dev`
(детерминированный генератор, синтетика), деплой — `npm run deploy:dev` + `npm run deploy:dashboard:dev`.

> **Два типа инструкций.** *Первичная настройка* (раздел ниже) — для форка проекта
> или нового аккаунта Cloudflare: создать D1, задать секреты. *Текущее обслуживание*
> (раздел «Обслуживание обновления») — для рутинного деплоя обновлений сторонним
> деплоером: `git pull` + `npm run deploy:{env}`, без секретов и плейсхолдеров.

---

## Краткие памятки по ролям

Ниже — сжатые пошаговые чеклисты для трёх типов задач. Подробности — в разделах
ниже и в [docs/admin.md](docs/admin.md).

### A. Первичное разворачивание (новый проект / аккаунт Cloudflare)

Выполняется один раз. Подробности — раздел «Первичная настройка» ниже.

1. `git clone` → `npm install`.
2. Создать три D1 (`wrangler d1 create ...`), вписать `database_id` в `wrangler.jsonc`
   и `dashboard/wrangler.jsonc`, закоммитить.
3. Загрузить секреты на каждый контур (`wrangler secret put <NAME> --env <env>`).
4. Создать hardcoded-списки из `.txt.template`.
5. Проверить/отредактировать `app.config.ts` (лимиты, типы скидок, `currentYear`).
6. `npm run deploy:{env}` + `npm run deploy:dashboard:{env}` (dev — ещё `npm run db:seed:dev`).
7. Установить webhook (`curl .../setWebhook`).
8. Проверить: отправить боту `/start`.

### B. Деплой обновления (уже работающий и настроенный проект)

Секреты уже на Cloudflare, ID и URL — в `wrangler.jsonc`. Подробности — раздел
«Обслуживание обновления» ниже.

1. `git pull`.
2. `npm install` — только если менялся `package.json`.
3. `npm run deploy:{env}` (`{env}` = `dev` | `staging` | `production`) — сам применяет
   миграции схемы (идемпотентно) и деплоит воркер.
4. `npm run deploy:dashboard:{env}` — если менялся дашборд.
5. Перед `production` при новой миграции — бэкап D1 (см. «Бэкапы базы данных D1»).

> **Production не деплоится автоматически** — только явной командой деплоера.

#### B1. Смена типов и размеров скидок на будущий год

Настройки общие для всех контуров и живут в `app.config.ts` (коммитится в git).
Подробности — раздел «Настроить публичную конфигурацию» ниже.

1. В `app.config.ts` обновить **`currentYear`** (напр. `2026` → `2027`).
2. При необходимости — **`discountTypes`**: `{ id, discountName, category }`
   (`category`: `'percentage'` не архивируется, `'fixed'` архивируется при перезагрузке).
3. Обновить **`limits`** для каждой роли: добавить/переименовать ключи по `id` из
   `discountTypes` (`-1` безлимит, `0` нет доступа, `N>0` лимит).
4. При смене статусов ролей — **`orgStatuses`** / **`volunteerStatuses`** / **`hrDirectionUuid`**.
5. Закоммитить и задеплоить: `npm run deploy:{env}` (+ дашборд не трогаем — типы он берёт из бота).
6. Проверить: `/showconfig` в боте (или карточки дашборда) — новые типы/лимиты видны.

### C. Админ бота (загрузка / обновление промокодов)

Подробности — [docs/admin.md](docs/admin.md).

1. Взять файл ticketscloud (2 колонки: code, amount) — подготовка не нужна.
2. Отправить файл боту в Telegram.
3. Выбрать тип скидки через inline-кнопки (`confirm_type:X`).
4. Пользователи получают промокоды через `/claim`.
5. Мониторинг: `/stat`, `/stat_text`, `/metrics`, `/showconfig`, дашборд.
6. Периодически — бэкап D1.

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
npx wrangler d1 create promocode-bot-db-dev
```

Полученные `database_id` вписать в `wrangler.jsonc` — в `env.{dev,staging,production}.d1_databases`
(и в `dashboard/wrangler.jsonc` для дашборда), затем закоммитить:

```jsonc
"d1_databases": [
  { "binding": "DB", "database_name": "promocode-bot-db-production", "database_id": "<новый-id>" }
]
```

> **Важно:** `database_id` — не секрет, его место в git (AD-015). binding должен быть
> строго `"DB"` — именно так к нему обращается код (`env.DB`). Поле `"binding": "DB"` не менять.

#### Схема БД (миграции)

Схема описана в version-controlled миграциях (`migrations/*.sql`) и **не создаётся в рантайме**.
Применяется командой `wrangler d1 migrations apply` (учёт — в таблице `d1_migrations`).

**Миграции применяются автоматически при каждом деплое** (`deploy:dev`, `deploy:staging`,
`deploy:production` запускают `d1 migrations apply` перед `wrangler deploy`). Команда
идемпотентна: если новых миграций нет — это no-op. Поэтому деплоер **не отслеживает**
необходимость миграций вручную — единый ритуал деплоя (см. «Обслуживание обновления»)
применяет всё, что появилось в `migrations/`, ровно один раз (AD-016).

```bash
# Применить миграции вручную (аварийно, вне деплоя):
npm run db:migrate:dev        # dev
npm run db:migrate:staging    # staging
npm run db:migrate:production # production
```

Новая схема = новый файл `migrations/0002_*.sql` (не редактировать `0001_init.sql`).
Baseline `0001_init.sql` идемпотентен (`IF NOT EXISTS`) — безопасен на уже существующих БД.

> Для локальной разработки (`npm run dev`) используется `wrangler dev --env dev`,
> который берёт конфигурацию D1 из `env.dev`. Локально D1 эмулируется miniflare,
> поэтому реальный database_id не требуется.

### 3. Настроить секреты

Секреты загружаются **один раз** на каждый контур в шифрованный secret-store Cloudflare
командой `wrangler secret put`. Wrangler интерактивно запросит значение (или примет его
из stdin). После загрузки секреты живут на Cloudflare и **не требуют локальных файлов**
при последующих деплоях.

```bash
# production (повторить для staging и dev со своими значениями)
npx wrangler secret put BOT_TOKEN --env production
npx wrangler secret put ADMINS --env production
npx wrangler secret put WEBHOOK_SECRET --env production
npx wrangler secret put AGREEMOD_LOGIN --env production
npx wrangler secret put AGREEMOD_PASSWORD --env production
```

| Секрет | Обязательный? | Описание | Как получить |
|---|---|---|---|
| `BOT_TOKEN` | ✅ Да | Токен бота | `@BotFather` → `/mybots` → API Token |
| `ADMINS` | ✅ Да | Никнеймы админов через запятую | Telegram-никнеймы пользователей с правами админа |
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook | `openssl rand -hex 32` |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod | Без него — runtime-ошибка при useAgreemod: true; не нужен при false |

> `AGREEMOD_URL` и `D1_DATABASE_ID` — **не секреты**: они живут в `wrangler.jsonc`
> (`vars` / `d1_databases`), а не в secret-store. Собственный URL воркера (workers.dev)
> не хранится нигде (AD-017).
>
> **При миграции со старой схемы** (если раньше деплоили через `--secrets-file .prod.vars`):
> старые секреты `WORKER_PUBLIC_URL`, `AGREEMOD_URL`, `D1_DATABASE_ID` могли остаться в
> secret-store. Теперь они не нужны — удалите их:
> ```bash
> npx wrangler secret delete WORKER_PUBLIC_URL --env production
> npx wrangler secret delete AGREEMOD_URL --env production
> npx wrangler secret delete D1_DATABASE_ID --env production
> ```
> (повторить для staging/dev). Локальные `.stage.vars` / `.prod.vars` после этого можно удалить.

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
- **`orgStatuses`** — список статусов в Agreemod, которых бот считает организаторами. Сканируются все участия за год: если есть хотя бы один такой статус → роль `org` (приоритет выше волонтёра). По умолчанию: организатор, бригадир, зам. руководителя.
- **`volunteerStatuses`** — список статусов, которых бот считает волонтёрами. По умолчанию: волонтёр, волонтёр нефед. локации, медик, лектор, лидер нефед. локации. Сканируются все участия за год: если хотя бы одно волонтёрское участие привязано к `hrDirectionUuid` → `hr`, иначе `volunteer`.
- **`currentYear`** — текущий год фестиваля. Учитываются только участия за этот год.
- **`hrDirectionUuid`** — UUID HR-направления в базе Agreemod (`5597c445-8212-4852-a73a-237fe0afb812`). Direction-based HR-детекция: если хотя бы одно волонтёрское участие за год имеет такой `direction_uuid` — волонтёр становится HR. Порядок участий не важен. Если UUID не заполнен — волонтёр получает роль `volunteer`.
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

URL webhook — это публичный адрес воркера (`https://<worker-name>.<account-subdomain>.workers.dev`),
он же виден в дашборде как `actualUrl` ( `/health/telegram` → блок статуса сервера).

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
каждого окружения. `database_id` хранится прямо в конфиге (не секрет, AD-015) — плейсхолдеров
и скриптов подстановки нет.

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

Скрипт делает один шаг: `wrangler deploy -c dashboard/wrangler.jsonc --env <env>`.
Никакой подстановки значений и восстановления конфига из бэкапа — всё уже в конфиге.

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

## Обслуживание обновления (для стороннего деплоера)

Рутинный деплой обновления **не требует** знать секреты, создавать D1 или трогать
плейсхолдеры. Все секреты уже на Cloudflare, все ID и публичные URL — в `wrangler.jsonc`.
Единый ритуал для любого контура:

```bash
git pull
npm install            # только если менялись зависимости (package.json)
npm run deploy:{env}           # {env} = dev | staging | production
npm run deploy:dashboard:{env}
```

`deploy:{env}` сам применяет миграции схемы (`d1 migrations apply`, идемпотентно — no-op,
если новых нет, AD-016) и деплоит воркер. Ничего проверять про миграции вручную не нужно.

**Перед деплоем production рекомендуется бэкап D1** (см. «Бэкапы базы данных D1» ниже) —
особенно если в обновлении есть новая миграция схемы.

**Кто может деплоить:** любой, у кого есть доступ к аккаунту Cloudflare (`wrangler login`
своими кредами) и доступ к git-репозиторию. Деплой выполняется от его имени; все настройки
проекта берутся из git (`wrangler.jsonc`) и secret-store Cloudflare.

> **Production не деплоится автоматически.** CI/CD может автоматически катить staging по push,
> но production — только явной командой деплоера (`npm run deploy:production`).

---

## Обновление секретов

Секреты меняются на стороне Cloudflare, без правки кода и без редеплоя (новое значение
подхватывается на следующем запросе изолята):

```bash
npx wrangler secret put BOT_TOKEN --env production   # интерактивно ввести новое значение
```

Удалить секрет (например, отключить `WEBHOOK_SECRET`):

```bash
npx wrangler secret delete WEBHOOK_SECRET --env production
```

Посмотреть список имён секретов (значения не показываются):

```bash
npx wrangler secret list --env production
```

## Обновление публичных vars (AGREEMOD_URL)

Публичные значения живут в `wrangler.jsonc` (`env.{env}.vars`). Чтобы изменить —
отредактировать файл, закоммитить, задеплоить:

```bash
# отредактировать env.production.vars в wrangler.jsonc
git commit -am "chore: обновить AGREEMOD_URL"
npm run deploy:production
```

## Обновление hardcoded-списков

1. Отредактировать нужные `.txt` файлы
2. Выполнить `npm run deploy:{env}` (заменить `{env}` на `staging` или `production`)

Списки вшиваются в JS-бандл при сборке. Одна команда — сборка + деплой.

## Настройка HR-волонтёров в Agreemod API

Настраивается в `app.config.ts`:
- **`hrDirectionUuid`** — UUID HR-направления (`5597c445-8212-4852-a73a-237fe0afb812`).

Direction-based HR-детекция: проверяются все `participations[].direction_uuid` за текущий год на совпадение с этим UUID. Если хотя бы одно волонтёрское участие совпадает — волонтёр становится HR (порядок участий не важен). Если UUID не заполнен (API не вернул direction_uuid) — волонтёр получает роль `volunteer` (без hardcoded fallback).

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
