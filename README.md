# Promocode Bot (Cloudflare Workers edition)

Telegram-бот для выдачи промокодов (скидочных кодов) волонтёрам и организаторам
фестиваля Insomnia.

Пользователь выбирает тип скидки через inline-кнопки, бот проверяет права доступа
и лимиты, выдаёт свободный промокод.

## История

Этот бот — форк и полная переработка оригинального
[promocode_bot](https://github.com/Insomnia-IT/promocode_bot/tree/dev)
(Python / Docker / PostgreSQL).
Новая версия написана на TypeScript и развёрнута на Cloudflare Workers.

### Принципиальные отличия от оригинала

| | Оригинал | Версия CW |
|---|---|---|
| Платформа | Python / Docker / VPS | TypeScript / CF Workers |
| База данных | PostgreSQL | D1 (SQLite) |
| Режим работы | Polling | Webhook |
| Аутентификация | Agreemod XOR hardcoded | Agreemod → fallback hardcoded только при ошибке сети |
| Роли в хардкоде | org, hr | org, hr, volunteer |
| Типы скидок | PERCENTAGE, FIRST_WAVE_PRICE, MINIMAL_PRICE | те же |
| Лимиты | Один общий (userlimits = 5) | Полностью из конфига (общий + на тип, для каждой роли) |
| Файлы промокодов | Только XLSX | CSV + XLSX |
| Ошибки в файле | Пропускаются молча | Сообщаются админу в ответе |
| `/stat` | Две секции одной таблицей | + топ-7 лидеров по каждому типу |
| `sql:` | Есть | Убрана |
| `log_user_activity` | Создана, не используется | Реализована (аудит всех сообщений) |
| `log_code_usage` | Нет FK к code | С FK к code (известно какой именно промокод выдан) |
| Тексты | Разбросаны по коду | `texts.ts` — единый файл |
| Ролевая модель | `isOrg` + `isVolunteer` (булевы) | Единое поле `role` (org/hr/volunteer) |
| Метрики | Нет | Cloudflare Analytics Engine + SPA дашборд |
| Деплой | SSH + docker-compose | `wrangler deploy` |

## Команды бота

| Команда | Доступ | Описание |
|---|---|---|
| `/start` | Все авторизованные | Приветствие |
| `/help` | Все авторизованные | Инструкция |
| `/claim` | org / hr / volunteer | Выбор типа скидки → выдача промокода |
| `/stat` | Админы | Статистика: детализация, сводка, топ-7 лидеров |
| `/metrics` | Админы | Бизнес-метрики: claims за 24ч, топ-5 лидеров |
| Загрузка CSV/XLSX | Админы | Загрузка новых промокодов |

## Роли и лимиты

| Роль | Источник аутентификации | Лимиты |
|---|---|---|
| `org` (организатор) | Agreemod `role=организатор` / `hardcoded_org.txt` | Конфиг в `app.config.ts` |
| `hr` (HR-волонтёр) | Agreemod волонтёр с направлением HR / `hardcoded_hr.txt` | Конфиг в `app.config.ts` |
| `volunteer` (волонтёр) | Agreemod `role=волонтёр` / `hardcoded_volunteer.txt` | Конфиг в `app.config.ts` |
| `admin` (админ) | Указан в секрете `ADMINS` | Всегда безлимит (не зависит от конфига) |

Приоритет при дублировании в hardcoded-списках: org > hr > volunteer.

### Конфигурация доступа

Какие типы скидок доступны каждой роли и в каком количестве — определяется
в файле `app.config.ts` (секция `limits`). Тексты кнопок — в секции `discountButtons`.

```typescript
// app.config.ts (фрагмент)
limits: {
  org:       { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
  hr:        { total: -1, percentage: -1, first_wave_price: 0,  minimal_price: 0 },
  volunteer: { total: 5,  percentage: 5,  first_wave_price: 0,  minimal_price: 0 },
},
```

- **`-1`** — безлимит
- **`0`** — нет доступа (кнопка в `/claim` не показывается)
- **положительное число** — лимит на количество промокодов этого типа

`total` — общий лимит на все типы. `percentage`, `first_wave_price`, `minimal_price` —
лимиты на конкретный тип. Проверка лимитов: сначала общий, потом на тип.

Файл `app.config.ts` коммитится в git и общий для всех окружений (staging / production).
При изменении лимитов нужно задеплоить бота.

### Типы промокодов

| Тип в файле | Значение `value` | Смысл | Кто может получить |
|---|---|---|---|
| `percentage` | Число процентов (20) или доля (0.2 → 20%) | Процентная скидка | org, hr, volunteer |
| `first_wave_price` | Сумма в рублях (800) | Фиксированная цена «первой волны» | Только org |
| `minimal_price` | Сумма в рублях (500) | Фиксированная «минимальная цена» | Только org |

`first_wave_price` и `minimal_price` — промокоды с **фиксированной ценой** (fixed).
Имеют разный экономический смысл, но технически устроены одинаково: `value` — сумма в рублях.

При загрузке нового файла промокодов все неиспользованные **fixed-промокоды
архивируются** (становятся недействительными) — **но только если в загружаемом файле
присутствует хотя бы один код этого fixed-типа**. PERCENTAGE не архивируется никогда —
процентные скидки можно дозагружать без потери ранее загруженных.

## Формат файла промокодов

### CSV
Формат: `code,value,type`. Парсится через SheetJS (поддержка quoted fields, BOM).
```
code,value,type
HKFWGUFXX,800,first_wave_price
SLKFGHXXX,20,percentage
HSODAHOAH,500,minimal_price
```

### XLSX
Три колонки: `code` | `value` | `type` (первая строка — заголовок или пустая).
Образец файла: `tests/sample.xlsx`.

Значения `type`: `percentage`, `first_wave_price`, `minimal_price`.

## Бизнес-метрики

Проект собирает бизнес-метрики в **Cloudflare Analytics Engine** (dataset `promocode_bot_metrics`):

| Тип события | Точки сбора |
|---|---|
| `claim` | success, limit_exceeded, no_codes |
| `auth` | success (agreemod/hardcoded/admin), denied, not_found, no_username |
| `file_upload` | success/fail + loaded count |
| `command` | любая команда + роль |
| `spam` | антиспам сработал |

**Просмотр метрик:**
1. **В Telegram:** `/metrics` (только админы) — claims за 24ч, уникальные пользователи, топ-5 лидеров
2. **В дашборде:** Cloudflare Pages (`dashboard/`) — Chart.js SPA с графиками по дням, топ-10
3. **В Cloudflare Dashboard:** Analytics → Analytics Engine → `promocode_bot_metrics`

Данные для дашборда запрашиваются через API-эндпоинты того же Worker:
`/api/metrics/summary`, `/api/metrics/timeseries`, `/api/metrics/users`, `/api/metrics/health`.

## Рабочий процесс администратора

1. **Подготовить** файл CSV или XLSX с промокодами (колонки: `code`, `value`, `type`).
2. **Отправить** файл боту в Telegram (админ — пользователь из секрета `ADMINS`).
3. **Проверить** загрузку: бот ответит «Данные успешно загружены».
4. Пользователи получают промокоды через `/claim`.
5. **Мониторинг** через `/stat` (в Telegram) или `/metrics` (бизнес-метрики) или дашборд.
6. **Прямые запросы к D1:**
   ```bash
   npx wrangler d1 execute promocode-bot-db-staging --remote \
     --command "SELECT ct.title, SUM(CASE WHEN used_dt IS NULL THEN 1 ELSE 0 END) as free FROM code c JOIN code_type ct ON ct.id = c.type WHERE c.type != -1 GROUP BY c.type"
   ```
7. При загрузке файла, содержащего fixed-промокоды, старые неиспользованные
   fixed-коды этого типа автоматически архивируются (см. [Обновление промокодов](docs/deployment.md#обновление-промокодов)).
   Если файл содержит только PERCENTAGE — архивации не происходит.

## Быстрый старт

### Требования

- Node.js 22+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)
- Аккаунт Cloudflare с включёнными Workers, D1 и Analytics Engine
- Telegram бот, созданный через [@BotFather](https://t.me/BotFather)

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
Pre-deploy скрипт `scripts/inject-db-id.mjs` подставит его в `wrangler.jsonc` при деплое.
**Поле `"binding": "DB"` не менять** (код обращается через `env.DB`).

### 3. Настроить секреты

```bash
cp .stage.vars.example .stage.vars
vim .stage.vars   # заполнить BOT_TOKEN, ADMINS
```

| Секрет | Обязательный? | Описание |
|---|---|---|
| `BOT_TOKEN` | ✅ Да | Токен бота из @BotFather |
| `ADMINS` | ✅ Да | Никнеймы админов через запятую |
| `D1_DATABASE_ID` | ✅ Да (для деплоя) | ID базы D1 (создаётся через `npx wrangler d1 create`) |
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook (`openssl rand -hex 32`) |
| `AGREEMOD_URL` | Нет | URL Agreemod API (без него — hardcoded-списки) |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod |
| `CF_ACCOUNT_ID` | Нет (без метрик) | Cloudflare Account ID |
| `CF_ANALYTICS_TOKEN` | Нет (без метрик) | API-токен с правом Analytics Read |

### 4. Создать hardcoded-списки

```bash
cp hardcoded/hardcoded_org.txt.template hardcoded/hardcoded_org.txt
cp hardcoded/hardcoded_hr.txt.template hardcoded/hardcoded_hr.txt
cp hardcoded/hardcoded_volunteer.txt.template hardcoded/hardcoded_volunteer.txt
```

Отредактировать `.txt` файлы — добавить никнеймы (по одному на строку, с @ или без).
Файлы находятся в `.gitignore` и не коммитятся.

> Если пропустить этот шаг, скрипт `scripts/ensure-txt.mjs` создаст пустые `.txt`
> файлы автоматически при деплое, но их всё равно нужно заполнить никнеймами
> перед использованием.

### 5. Деплой

```bash
npm run deploy:staging
```

### 6. Установить webhook

```bash
curl "https://api.telegram.org/bot{BOT_TOKEN}/setWebhook?url=https://promocode-bot-staging.{subdomain}.workers.dev&secret_token={WEBHOOK_SECRET}"
```

## Разработка

См. [docs/developer.md](docs/developer.md).

## Архитектура

См. [docs/architecture.md](docs/architecture.md).

## Развёртывание

См. [docs/deployment.md](docs/deployment.md).

## Интеграционные тесты с Agreemod API

Проект содержит интеграционные тесты (`tests/integration/agreemod.test.ts`),
которые проверяют контракт Agreemod API и полный pipeline `authenticateUser`.
Тесты по умолчанию пропущены.

### Требования для запуска

1. **Фикстура** `tests/fixtures/test-users.json` — скопировать и заполнить из `test-users.example.json`.
2. **Креды Agreemod API** — из `.stage.vars` или напрямую.

### Запуск

```bash
export $(grep -E '^(AGREEMOD_URL|AGREEMOD_LOGIN|AGREEMOD_PASSWORD)=' .stage.vars) && npm test
```

Или напрямую:

```bash
AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass npm test
```

Три группы тестов:
- **Структура ответа (7)** — проверяют контракт ответа API (всегда pass)
- **authenticateUser pipeline** — для каждого пользователя из фикстуры тестируется полный цикл аутентификации (Agreemod → roleFromAgreemod → hardcoded HR fallback)
- **volunteer/organize entries (3)** — проверяют формат полей, canary-тест на UUID

Без кредов или фикстуры тесты пропускаются.
