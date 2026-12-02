# Архитектура Promocode Bot (C4-модель)

## Уровень 1: Контекст (System Context)

```
┌──────────────────────────────────────────────────────────────────────────┐
│                         Promocode Bot                                    │
│                    (Cloudflare Worker)                                   │
│                                                                          │
│  ┌──────────────┐   ┌──────────────┐    ┌──────────────────┐            │
│  │ Telegram API │   │  Agreemod    │    │  Cloudflare D1   │            │
│  │  (webhook)   │   │  API (REST)  │    │  (SQLite)        │            │
│  └──────┬───────┘   └──────┬───────┘    └────────┬─────────┘            │
│         │                  │                     │                      │
│  ┌──────┴──────────────────┴─────────────────────┴──────────────────┐   │
│  │                     Worker (TypeScript)                          │   │
│  │                                                                   │   │
│  │  index.ts ─► handlers.ts ─► logic.ts ─► db.ts (D1)               │   │
│  │                  │              │         agreemod.ts             │   │
│  │                  │              │                                 │   │
│  │              texts.ts      config.ts                              │   │
│  │                  │              │                                 │   │
  │  │      metrics.ts ──► D1 (log_event, write)                         │
  │  │      health ◄── Telegram getWebhookInfo + config (read-only)      │   │
│  └───────────────────────────────────────────────────────────────────┘   │
│                              │                                           │
│                              ▼                                           │
│                    ┌──────────────────┐                                 │
│                    │ Workers static   │ ←── dashboard/ (Chart.js SPA)   │
│                    │ assets (dash.)   │     Worker + public/            │
│                    └──────────────────┘                                 │
│                                                                          │
│  ┌──────────────────────────────────────────────────────────────────┐   │
│  │          Hardcoded-списки (env vars / bundle)                    │   │
│  │   hardcoded_org.txt  hardcoded_hr.txt  hardcoded_volunteer.txt  │   │
│  └──────────────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────────┘
```

**Внешние системы:**

- **Telegram API** — получение обновлений через webhook, отправка сообщений
- **Agreemod API** — поиск пользователя по Telegram username (если useAgreemod: true)
- **Cloudflare D1** — SQLite-совместимая база данных
- **Cloudflare Workers static assets** — хостинг дашборда (dashboard/): отдельный Worker отдаёт статику и API метрик `/api/metrics/*` из D1

**Пользователи:**

- Волонтёры / HR-волонтёры / Организаторы — получают промокоды
- Администраторы — загружают промокоды, смотрят статистику и метрики

---

## Уровень 2: Контейнер (Container)

Единственный контейнер — Cloudflare Worker. Внутренняя структура:

```
src/
├── index.ts          # Точка входа: webhook, инициализация, сборка
├── handlers.ts       # grammY-обработчики (команды, callback)
├── logic.ts          # Бизнес-логика
├── db.ts             # D1-запросы (CRUD; схема — в миграциях migrations/*.sql)
├── agreemod.ts       # HTTP-клиент Agreemod API
├── config.ts         # Загрузка и валидация wrangler vars
├── texts.ts          # Каталог всех пользовательских текстов
├── types.ts          # Типы и интерфейсы
├── metrics.ts        # Сервис метрик (fire-and-forget запись в D1 log_event)
├── telegram-health.ts # Чистая логика состояния webhook Telegram (ok/unknown/error/unreachable)
├── file-processor.ts # Durable Object для CPU-тяжёлого парсинга (30s CPU budget)
└── global.d.ts       # Декларация типов для импорта .txt

app.config.ts         # Публичная конфигурация (лимиты, названия скидок)

migrations/           # SQL-миграции схемы D1 (0001_init.sql — baseline, идемпотентный)

dashboard/
├── wrangler.jsonc    # Конфиг Worker'а дашборда (static assets + D1, env dev/staging/production)
├── worker.js         # Обработчик /api/metrics/*: прямые D1-запросы (не прокси)
└── public/
    ├── index.html    # Chart.js SPA с тёмной темой
    └── app.js        # Логика дашборда: графики, топ-5, period switcher

scripts/
├── ensure-txt.mjs    # Проверка hardcoded-списков
├── backfill-roles.mjs# Одноразовый backfill ролей в user.role через Agreemod API
└── migrate-ae-to-d1.mjs # Одноразовая миграция исторических метрик из AE в D1

docs/
├── architecture.md           # C4-модель + описание архитектуры
├── developer.md              # Инструкция разработчика
├── deployment.md             # Инструкция по развёртыванию
├── admin.md                  # Администрирование (команды, дашборд, бэкапы)
└── ARCHITECTURE_DECISIONS.md # ADR
```

### Маршрутизация (index.ts)

Worker обрабатывает шесть типов запросов:

1. **`/health`** — всегда отвечает `{ status: 'ok', timestamp }` без зависимостей (до инициализации БД и grammY)
2. **`/health/telegram`** — состояние webhook Telegram (getWebhookInfo: `actualUrl`, pending, lastError, secretConfigured; без сверки с собственным URL — AD-017); кэш 5 мин на изоляте
3. **`/health/config`** — публичная конфигурация (режим, Agreemod URL/статус, год, размеры списков); кэш 5 мин, без секретов
4. **`/api/config`** — бизнес-конфиг для дашборда: `discountTypes` и `limits` из бота (AD-018); без кэша
5. **`scheduled()` (cron)** — keep-warm: `SELECT 1` к D1 каждую минуту (`*/1 * * * *`, только production), предотвращает холодный старт Worker на бесплатном тарифе (10ms CPU лимит, grammY init часто превышает)
6. **Всё остальное** — webhook от Telegram, обрабатывается grammY

Метрики дашборда читает отдельный Worker (`dashboard/worker.js`) напрямую из D1 — бот больше не обслуживает `/api/*`.

### Поток запроса (пример: /claim)

```
 1. Telegram → webhook → index.ts
 2. grammY middleware: антиспам (in-memory Map)
    └── metrics?.spam() при срабатывании
  3. grammY middleware: аутентификация
      ├── admin → always pass
      ├── useAgreemod: true → agreemod.ts.getPerson(username, config.currentYear)
      │   ├── успех → logic.roleFromAgreemod()
      │   │   ├── filter participations by year === currentYear
      │   │   │   ├── нет участий → отказ
      │   │   │   └── есть участия → полный проход по всем участиям (порядок не важен):
      │   │   │       ├── любая роль в config.orgStatuses → org
      │   │   │       ├── любая роль в config.volunteerStatuses:
      │   │   │       │   ├── хотя бы одно участие с direction_uuid === hrDirectionUuid → hr
      │   │   │       │   └── ни одного совпадения → volunteer
      │   │   │       └── роль не из списков → отказ
      │   ├── not found → отказ
      │   └── ошибка сети/API → systemError
      └── useAgreemod: false → roleFromHardcoded()
    ├── metrics?.auth() на каждом исходе
    └── Результат → Person { userId, username, name, role }
 4. db.upsertUser()
 5. handlers.ts: /claim command
    └── metrics?.command() при любой команде
 6. logic.getAvailableDiscountTypes() → кнопки
 7. Callback: выбор типа → logic.canClaim() → logic.issueCode()
    ├── metrics?.claim(..., 'success') при успехе
    ├── metrics?.claim(..., 'limit_exceeded') при лимите
    └── metrics?.claim(..., 'no_codes') если коды кончились
 8. db.claimCode() → ответ пользователю
```

### Поток загрузки файла (quick-ack, через DO, с pending-флоу)

Все файлы перехватываются ДО grammY (quick-ack в index.ts).
Парсинг XLSX/CSV выполняется в Durable Object — он имеет 30s CPU budget,
что даёт запас для `import('xlsx')` (5-8ms cold start) и файлов с сотнями строк
на бесплатном плане Worker (10ms CPU).

Файл принимается в двухколоночном формате ticketscloud: колонка A (code), колонка B (amount).
После парсинга в DO результат сохраняется в таблицу `pending_code`.
Админу отправляется inline-клавиатура с типами скидок для выбора (`confirm_type:X`).

При выборе типа:
1. Записи из `pending_code` копируются в `code` с указанным typeId
2. Если тип категории `fixed` — неиспользованные промокоды этого типа архивируются
3. `pending_code` очищается

При отмене (`cancel_pending`) — `pending_code` очищается без сохранения.
На время pending-загрузки все команды администратора блокируются через pending guard middleware.

### Поток /stat (CSV) и /stat_text (текст)

```
 /stat (CSV-файл):
  1. Админ → /stat
  2. handlers.ts: проверка роли админа
  3. db.getClaimStats() → logic.buildStatCsv() → replyWithDocument
     (promocode_usage-YYYY-MM-DD.csv, UTF-8 BOM + ';')

 /stat_text (текст):
  1. Админ → /stat_text
  2. handlers.ts: проверка роли админа
  3. logic.buildStatText() →
     ├── db.getClaimStats()   (username | claim_count | code_type, без user_id)
     ├── db.getSummaryStats()
     ├── db.getArchivedCount()
     └── db.getTopUsers() per type (из getUsedTypeIds)
  4. Форматирование текста → ответ (MarkdownV2)
```

### Поток /metrics

```
 1. Админ → /metrics
 2. handlers.ts: проверка роли админа
  3. logic.buildMetricsText() →
    ├── db.getClaimsLastHours(24)
    ├── db.getUniqueUsersLastHours(24)
    ├── db.getTopClaimers(5) — общий топ
    ├── for each dt in config.discountTypes: db.getTopClaimers(3, dt.id)
    ├── db.getArchivedCount()
    └── db.getSummaryStats() → total free codes
 4. Форматирование текста → ответ (MarkdownV2)
```

### Метрики (D1 log_event)

Все метрики пишутся в таблицу **`log_event`** базы D1 через `MetricsService.track()` (fire-and-forget, через `ctx.waitUntil()`).

**Схема таблицы:**
| Поле | Тип | Описание |
|---|---|---|
| `id` | INTEGER | PK, автоинкремент |
| `user_id` | BIGINT | Telegram user_id (NULL если неизвестен) |
| `event_type` | TEXT | `claim`, `auth`, `file_upload`, `command`, `spam`, `system_error` |
| `role` | TEXT | `org`, `hr`, `volunteer`, `admin` |
| `detail` | TEXT | discount_type / auth_source / command / file_type |
| `result` | TEXT | `success`, `denied`, `not_found`, `error`, `no_username`, `limit_exceeded`, `no_codes` |
| `username` | TEXT | Telegram username |
| `created_dt` | TEXT | ISO-дата события |

**API дашборда** (читает из D1 напрямую, 6 эндпоинтов):
- `GET /api/metrics/summary?period=7d` — сводка
- `GET /api/metrics/timeseries?period=7d` — claims по дням/часам
- `GET /api/metrics/users?limit=5&period=7d&type=` — топ пользователей
- `GET /api/metrics/health` — ошибки и спам за 24ч + статус Worker
- `GET /api/metrics/errors?grouped=1&period=7d` — группы ошибок
- `GET /api/metrics/errors?type=auth&result=error&limit=200&period=7d` — лог ошибок с фильтром

**Dashboard SPA** (Workers static assets): статика в `dashboard/public/`, запрашивает API через
относительные URL. `dashboard/worker.js` читает D1 напрямую (не прокси к боту); статику отдаёт
биндинг `ASSETS`, а `run_worker_first: ["/api/*"]` направляет в воркер только API-запросы. Статус бота
пинг-запросом к нему через service binding `BOT` (Worker → Worker на `workers.dev` не работает).

**Кэш и нагрузка на D1** (free tier 5 млн rows read/сутки): ответы `/api/metrics/*` кэшируются
через Cache API (`caches.default`) — summary/timeseries/users на 15 мин, health/errors на 5 мин;
кэшируется только 200, при ошибке кэша fallback на прямой запрос, `?nocache=1` обходит кэш.
`summary` консолидирован в 5 запросов (условная агрегация период/всё-время), `users` — в 1.
Автообновление SPA — раз в час + кнопка ручного обновления. Детали — AD-010.

---

## Модель данных (D1)

```
code
  id (PK)
  code (UNIQUE)
  amount
  type (TEXT)          ← 'percent20', 'first_wave_price', 'minimal_price', 'archived'
  created_by (FK)
  create_dt
  used_by (FK)
  used_dt

user
  user_id (PK)
  username
  name
  created_dt
  updated_dt

log_code_usage
  id (PK)
  user_id
  code_id (FK→code)
  code_type (TEXT)     ← строковый идентификатор типа
  claimed_dt

pending_code
  code (PK)
  amount
  raw_value (TEXT)     ← оригинальное значение из файла
  is_percentage (INT)  ← 1 если вероятный процент
  created_dt
```

Отдельной таблицы `code_type` нет. Типы задаются из `config.discountTypes[i].id`.

Таблица `pending_code` создаётся при инициализации схемы (4-й стейтмент в SCHEMA_STATEMENTS).
Используется только для временного хранения промокодов ticketscloud до подтверждения админом.

---

## Безопасность

- Webhook защищён `X-Telegram-Bot-Api-Secret-Token` (сравнение через `===` в index.ts — токен длинный случайный, plain comparison безопасен)
- Agreemod API — HTTP Basic Auth
- Админские команды (/stat, /stat_text, /metrics, загрузка файлов) доступны только пользователям из `ADMINS` конфига
- Health-эндпоинты (`/health`, `/health/telegram`, `/health/config`) публичны и не раскрывают секреты: `/health/config` отдаёт только режим, Agreemod URL/статус, год и размеры списков; `/health/telegram` — состояние webhook без токена
- **`GET /api/config`** — публичный бизнес-конфиг для дашборда: `discountTypes`, `limits`, `statuses`, `mode`, `currentYear`, `lists` (AD-018). Дашборд берёт типы скидок, лимиты и статусы ролей отсюда; после переезда конфига в KV тот же эндпоинт начнёт отдавать KV-снимок. `/health/config` остаётся health-диагностикой (Agreemod-проба); дашборд использует из него только Agreemod-статус (AD-019)
- Hardcoded-списки не содержат чувствительных данных (только никнеймы)
- **FileProcessor DO** имеет доступ к D1 через `env.DB`, но не имеет прямого доступа в интернет — общается только через D1 и `ctx.waitUntil()` к внутренним сервисам
- Типы биндингов генерируются автоматически через `npm run gen:types` перед typecheck
