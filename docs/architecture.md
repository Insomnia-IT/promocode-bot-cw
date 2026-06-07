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
 │  │      metrics.ts ──► Analytics Engine (write)                      │
 │  │      api.ts ◄── Analytics Engine (read)                           │   │
│  └───────────────────────────────────────────────────────────────────┘   │
│                              │                                           │
│                              ▼                                           │
│                    ┌──────────────────┐                                 │
│                    │ Cloudflare Pages │ ←── dashboard/ (Chart.js SPA)   │
│                    │ (Dashboard SPA)  │                                 │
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
- **Cloudflare Analytics Engine** — хранение временных рядов бизнес-метрик (записывается через `ANALYTICS` binding)
- **Cloudflare Pages** — хостинг статического дашборда (dashboard/), который запрашивает API метрик через `/api/metrics/*`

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
├── db.ts             # D1-запросы (CRUD + инициализация схемы)
├── agreemod.ts       # HTTP-клиент Agreemod API
├── config.ts         # Загрузка и валидация wrangler vars
├── texts.ts          # Каталог всех пользовательских текстов
├── types.ts          # Типы и интерфейсы
├── metrics.ts        # Сервис метрик (fire-and-forget запись в Analytics Engine)
├── api.ts            # REST API для дашборда (прокси к Analytics Engine SQL API)
├── file-processor.ts # Durable Object для CPU-тяжёлого парсинга (30s CPU budget)
└── global.d.ts       # Декларация типов для импорта .txt

app.config.ts         # Публичная конфигурация (лимиты, названия скидок)

dashboard/
├── index.html        # Chart.js SPA с тёмной темой
├── app.js            # Логика дашборда: графики, топ-5, period switcher
└── _worker.js        # Pages Functions прокси

scripts/
├── ensure-txt.mjs    # Проверка hardcoded-списков
├── inject-db-id.mjs  # Подстановка database_id и ANALYTICS_DATASET при деплое
└── restore-db-id.mjs # Восстановление wrangler.jsonc

docs/
├── architecture.md           # C4-модель + описание архитектуры
├── developer.md              # Инструкция разработчика
├── deployment.md             # Инструкция по развёртыванию
├── admin.md                  # Администрирование (команды, дашборд, бэкапы)
└── ARCHITECTURE_DECISIONS.md # ADR
```

### Маршрутизация (index.ts)

Worker обрабатывает три типа запросов:

1. **`/api/*`** — передаются в `MetricsApi.handle()` (5 эндпоинтов для дашборда)
2. **`scheduled()` (cron)** — keep-warm: `SELECT 1` к D1 каждую минуту (`*/1 * * * *`), предотвращает холодный старт Worker на бесплатном тарифе (10ms CPU лимит, grammY init часто превышает)
3. **Всё остальное** — webhook от Telegram, обрабатывается grammY

API-эндпоинты проксируют SQL-запросы к Analytics Engine через `api.cloudflare.com/client/v4/accounts/{id}/analytics_engine/sql`.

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
      │   │   │   └── есть участия → проверка ролей:
      │   │   │       ├── роль в config.orgStatuses → org
      │   │   │       ├── роль в config.volunteerStatuses:
      │   │   │       │   ├── direction_uuid === hrDirectionUuid → hr
      │   │   │       │   └── иначе → volunteer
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

### Поток /stat

```
 1. Админ → /stat
 2. handlers.ts: проверка роли админа
 3. logic.buildStatText() →
    ├── db.getClaimStats()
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

### Метрики (Analytics Engine)

**Dataset:** задаётся через env-переменную `ANALYTICS_DATASET` (из `.vars`). Fallback: `promocode_bot_metrics`. Для staging/production используются отдельные датасеты (`promocode_bot_staging_metrics`, `promocode_bot_production_metrics`).

**Схема data point:**
| Поле | Тип | Описание |
|---|---|---|
| `index1` | string | `user_id` (ключ семплирования) |
| `blob1` | string | `event_type`: `claim`, `auth`, `file_upload`, `command`, `spam`, `timing`, `system_error` |
| `blob2` | string | `role`: `org`, `hr`, `volunteer`, `admin` |
| `blob3` | string | `detail`: discount_type / auth_source / command / file_type |
| `blob4` | string | `result`: `success`, `denied`, `not_found`, `error`, `no_username`, `limit_exceeded`, `no_codes` |
| `blob5` | string | `username`: Telegram username (для отображения в дашборде) |
| `double1` | number | `count` (всегда 1) |
| `double2` | number | `value` (loaded_count, processing_ms) |

**API дашборда** (прокси к Analytics Engine SQL API):
- `GET /api/metrics/summary?period=7d` — сводка (period, totalClaims, uniqueUsers, claimsByType, totalClaimsAllTime, uniqueUsersAllTime, claimsByTypeAllTime, uniqueUsersByRole, uniqueUsersByRoleAllTime, codesRemaining, codesTotal, archived, archived_by_type, availableTypes, typeLabels, fixedTypes)
- `GET /api/metrics/timeseries?period=7d` — claims по дням (24h — по часам) и типам
- `GET /api/metrics/users?limit=5&period=7d&type=` — топ пользователей
- `GET /api/metrics/health` — systemErrors, spamTriggers за 24ч
- `GET /api/metrics/errors?limit=50&period=7d` — лог ошибок (auth, claim, system_error) с username, ролью, типом

**Dashboard SPA** (Cloudflare Pages): статика в `dashboard/`, запрашивает API через относительные URL.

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
- Админские команды (/stat, /metrics, загрузка файлов) доступны только пользователям из `ADMINS` конфига
- API метрик (`/api/metrics/*`) защищён токеном `CF_ANALYTICS_TOKEN` (сервер-сервер, не публичный)
- Hardcoded-списки не содержат чувствительных данных (только никнеймы)
- **FileProcessor DO** имеет доступ к D1 через `env.DB`, но не имеет прямого доступа в интернет — общается только через D1 и `ctx.waitUntil()` к внутренним сервисам
- Типы биндингов генерируются автоматически через `npm run gen:types` перед typecheck
