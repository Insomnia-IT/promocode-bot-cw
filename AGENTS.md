# AGENTS.md — инструкция для LLM-разработки

## 0. Правила безопасности (КРИТИЧНО)

**НИКОГДА без явного подтверждения пользователя:**

- Удалять файлы вне кодовой базы (docker volumes, локальные файлы)
- Удалять пользовательские файлы, не входящие в git-репозиторий
- Читать или коммитить файлы с секретами (.env, credentials.json, private keys)

**Если нужно освободить место на диске:** сообщи пользователю, жди разрешения. Не удаляй ничего сам.

**Чек-лист перед удалением любых файлов:**
1. Файл в `.gitignore`? → СТОП. Спроси пользователя.
2. Системная директория? → СТОП. Спроси пользователя.
3. Освобождаю место на диске? → СТОП. Спроси пользователя.
4. Пользователь явно просил удалить ЭТОТ конкретный файл? → Если нет, СТОП.

---

## 1. Назначение проекта

Telegram-бот для выдачи промокодов (скидочных кодов) волонтёрам и организаторам
фестиваля Insomnia. Пользователь выбирает тип скидки через inline-кнопки,
бот проверяет права доступа и лимиты, выдаёт свободный промокод.

Бот является форком и полной переработкой оригинального проекта:
https://github.com/Insomnia-IT/promocode_bot/tree/dev

Новая версия: TypeScript, Cloudflare Workers, D1 (SQLite), grammY.

---

## 2. Технологический стек

| Слой | Технология |
|------|-----------|
| Runtime | Cloudflare Workers (TypeScript) |
| Telegram API | grammY (webhook-режим, `'cloudflare-mod'`) |
| База данных | D1 (SQLite API) |
| Тесты | Vitest + @vitest/coverage-v8 |
| Линтер + форматтер | Biome |
| Проверка типов | `tsc --noEmit` (`strict: true`) |
| Типы биндингов | `npm run gen:types` (wrangler types → worker-configuration.d.ts) |
| Секреты | `wrangler secret put` (secret-store Cloudflare); `.dev.vars` только для локалки |
| Публичная конфигурация | `app.config.ts` (бандл) + `wrangler.jsonc` vars (публичные URL, database_id) |
| Парсинг XLSX | SheetJS (динамический `import('xlsx')`) |
| Деплой | Cloudflare Workers (wrangler deploy) |

---

## 3. Структура проекта

```
src/
├── index.ts        # Точка входа Worker, grammY + webhook, health-эндпоинты
├── config.ts       # Загрузка и валидация конфигурации из wrangler env vars
├── texts.ts        # ВСЕ пользовательские тексты — строго в одном файле
├── types.ts        # Типы (Person, TimeseriesPoint, PendingRow, …)
├── db.ts           # Все D1-запросы (CRUD + логирование; схема — в миграциях, не в рантайме)
├── logic.ts        # Бизнес-логика (auth, лимиты, выдача, парсинг CSV/XLSX, /stat)
├── agreemod.ts     # HTTP-клиент Agreemod API + типы ответа
├── handlers.ts     # grammY-обработчики команд и сообщений
├── metrics.ts      # Сервис метрик (D1 log_event)
├── telegram-health.ts # Чистая логика состояния webhook Telegram (ok/unknown/error/unreachable)
├── file-processor.ts # Durable Object для загрузки файлов (30s CPU)
└── global.d.ts     # Декларация типов для импорта .txt-файлов

app.config.ts       # Публичная конфигурация (лимиты, названия скидок)

migrations/         # Version-controlled SQL-миграции схемы D1 (wrangler d1 migrations apply)
                    # 0001_init.sql — baseline (идемпотентный, IF NOT EXISTS)

scripts/
├── ensure-txt.mjs   # Проверка hardcoded-списков перед деплоем
├── seed-dev.mjs     # Детерминированный генератор тестовых данных для dev-D1
├── backfill-roles.mjs   # Разовый backfill user.role (после AE→D1)
└── migrate-ae-to-d1.mjs # Разовый перенос событий из Analytics Engine в D1

tests/
├── unit/           # Юнит-тесты (мок agreemod.ts, db.ts, dashboard/worker.js, telegram-health)
└── integration/    # Интеграционные тесты с agreemod-dev.insomniafest.ru

docs/
├── architecture.md # C4-модель + описание компонентов
├── developer.md    # Инструкция разработчика
├── deployment.md   # Инструкция по развёртыванию
├── admin.md        # Администрирование (команды, дашборд, бэкапы)
└── ARCHITECTURE_DECISIONS.md # ADR

dashboard/          # Отдельный Worker со static assets: SPA дашборда метрик
  wrangler.jsonc    # Конфиг (static assets + D1, env dev/staging/production)
  worker.js         # API /api/metrics/* (прямые D1-запросы)
  public/           # index.html + app.js (Chart.js SPA)

tsconfig.json       # Конфигурация TypeScript (strict: true)

hardcoded/          # Шаблоны hardcoded-списков

AGENTS.md           # Этот файл
README.md           # Общая документация
biome.json          # Конфигурация Biome (линтер + форматтер)
app.config.ts       # Публичная конфигурация (лимиты, названия скидок)
vitest.config.ts    # Конфигурация Vitest
wrangler.jsonc      # Инфраструктура бота (коммитится, реальный database_id + публичные vars)
```

---

## 4. Правила написания кода

### 4.1 JSDoc на всех экспортируемых сущностях

Каждая экспортируемая функция, класс, тип, интерфейс и enum должны иметь
JSDoc-комментарий на русском языке.

```typescript
/**
 * Проверяет, может ли пользователь запросить промокод указанного типа.
 *
 * Единый алгоритм для всех ролей:
 * - admin всегда безлимитен (проверяется вызывающим кодом)
 * - 0 в конфиге — нет доступа к этому типу
 * - -1 в конфиге — безлимит
 * - Иначе проверка общего лимита и лимита на тип
 *
 * @param person — пользователь с ролью (org / hr / volunteer)
 * @param typeId — идентификатор типа скидки из config.discountTypes
 * @param config — конфигурация приложения (содержит лимиты)
 * @param db — экземпляр Database для запросов
 * @returns true если выдача разрешена
 */
export async function canClaim(person: Person, typeId: string, ...): Promise<boolean>
```

Комментарии внутри тела функции — только для неочевидной логики.
Очевидные операции (`const x = y + 1`) не комментировать.

### 4.2 Тексты только в texts.ts

Все строки, которые видит пользователь, находятся в `src/texts.ts`.
Никакой другой файл не должен содержать пользовательских текстов.
Исключение: названия кнопок скидок берутся из `config.discountTypes[i].discountName`.

### 4.3 Лаконичность

Код должен быть простым для чтения человеком. Никаких DI-контейнеров,
абстрактных фабрик, избыточных слоёв. Прямой импорт, плоская структура.
Проект небольшой — 11 файлов в `src/` (включая `global.d.ts`, `metrics.ts`, `file-processor.ts`), каждый с одной чёткой ответственностью.

### 4.4 Типы явные

Избегать `any`. Каждая функция имеет явную сигнатуру параметров и возвращаемого значения.
Использовать `strict: true` (включено в `tsconfig.json`).

### 4.5 Конфиг валидируется при старте

TypeScript проверка типов не даст скомпилироваться при несоответствии типам `AppPublicConfig`.
Дополнительная runtime-валидация (дублирующиеся id, отсутствующие ключи в limits для всех ролей,
некорректные категории, пустой `discountTypes`) выполняется в `loadConfig()`.

---

## 5. Статический анализ

### 5.1 Инструменты

| Инструмент | Назначение | Команда |
|------------|-----------|---------|
| Biome | Линтинг + форматирование | `npm run lint` / `npm run format` |
| tsc | Проверка типов | `npm run typecheck` |

### 5.2 Порядок запуска

Перед каждым коммитом автоматически выполняй:
```
npm run typecheck && npm run lint
```

`typecheck` автоматически запускает `gen:types` перед `tsc`, поэтому отдельный
ручной запуск `wrangler types` не требуется.

Исправляй все ошибки до коммита. Если ошибка неясна — спроси пользователя.

### 5.3 Конфигурация Biome

Файл `biome.json` в корне проекта. Включает:
- `organizeImports` — автосортировка импортов
- Рекомендованные правила линтинга
- `noUnusedVariables`, `noUnusedImports` — ошибка при неиспользуемых сущностях
- Форматирование: 2 пробела, одинарные кавычки, точка с запятой

---

## 6. Исправление ошибок и анализ первопричин

**При исправлении бага:**

1. **Найди первопричину**, а не симптом. Спроси: «Почему это произошло?» ДО «Как это исправить?»
2. **Исправь источник**, а не симптом. Не добавляй workaround в месте падения.
3. **Никогда не оставляй захардкоженные значения** как «временное решение».
   Если не можешь реализовать правильно сейчас — выброси исключение с ясным сообщением.
4. **Если не уверен** в правильном решении — опиши оба варианта
   (системный vs быстрый) с рисками и спроси пользователя.
5. **Тесты должны ловить класс ошибки**, который ты исправил.
   После исправления бага — добавь тест, который воспроизводит этот баг и проверяет фикс.

---

## 7. Git Workflow

После каждой завершённой итерации (добавление фичи, исправление бага, рефакторинг)
**автоматически**:

1. `git add .`
2. `git commit -m "тип: описание"` (Conventional Commits)

Типы коммитов: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`.

**Исключение:** если пользователь явно сказал «не коммить сейчас» или
«пока не делай коммитов» — не коммить. В этом случае сообщи пользователю,
какие изменения остались незакоммиченными.

---

## 8. Тестирование

### 8.1 Требования к покрытию

- Statements: ≥ 80%
- Branches: ≥ 80%
- Functions: ≥ 90%
- Lines: ≥ 75%

Пороги заданы в `vitest.config.ts`. При запуске `npm run test:coverage` отчёт
покажет текущий уровень покрытия.

### 8.2 Мутационно-устойчивые тесты (на будущее)

Мутационное тестирование (StrykerJS) в проекте пока не настроено и может быть
добавлено позже. Тем не менее, **тесты должны писаться так, как будто они будут
проходить мутационное тестирование**. Что это значит:

1. **Тестировать обе ветки каждого `if` / `else`.**
   Мутатор может изменить `if (x > 0)` на `if (x >= 0)`.
   Тест с `x = 0` должен падать, с `x = 1` — проходить.

2. **Проверять граничные значения.**
   Для `limits.total = 5` тестировать: `claimed = 4` (можно) и `claimed = 5` (нельзя).

3. **Проверять side effects, а не только возвращаемое значение.**
   Мутатор может удалить вызов `db.claimCode()` — тест должен проверить,
   что запись в БД действительно произошла (не только что функция вернула true).

4. **Моки должны быть строгими.**
   Если тест устанавливает `mockDb.getFreeCode.mockResolvedValue(code)`,
   мутатор, изменивший аргументы вызова, должен вызывать ошибку мока,
   а не молча получать `undefined`.

### 8.3 Test-Driven Debugging

**Перед исправлением бага:**
1. Напиши падающий тест, который воспроизводит проблему.
2. Закоммить тест с сообщением `test: add failing test for [описание бага]`.
3. Исправь код так, чтобы тест прошёл.
4. Это гарантирует, что баг не вернётся в будущем.

### 8.4 Структура тестов

- `tests/unit/` — юнит-тесты. Мокать `agreemod.ts` и `db.ts`.
  Тестировать `logic.ts`, `config.ts`, чистые функции.
- `tests/integration/` — интеграционные тесты. Реальные запросы к `agreemod-dev.insomniafest.ru`.
  Цель: мониторинг работоспособности API.

---

## 9. Бизнес-логика

### 9.1 Ролевая модель

Роль — **единственное** строковое поле:

```typescript
type Role = 'org' | 'hr' | 'volunteer';
```

Роль определяется ОДИН раз при аутентификации (в `logic.ts`) и далее везде
используется напрямую. Никаких комбинаций булевых полей.

| Роль | Признак | Источник |
|------|---------|----------|
| `org` | Организатор | Agreemod: participations с ролью из `orgStatuses`. Hardcoded: `hardcoded_org.txt` |
| `hr` | HR-волонтёр | Agreemod: волонтёр с `hrDirectionUuid` в participations direction_uuid (direction-based). Hardcoded: `hardcoded_hr.txt` |
| `volunteer` | Волонтёр | Agreemod: participations с ролью из `volunteerStatuses` без HR UUID. Hardcoded: `hardcoded_volunteer.txt` |
| `admin` | Администратор | username в массиве `ADMINS` из конфига |

**Определение роли в Agreemod:** просматриваются ВСЕ participations текущего года,
порядок участий в ответе API не важен. Приоритет: org > hr > volunteer.
HR — подтип волонтёра: пользователь получает hr, если хотя бы одно его волонтёрское
участие относится к HR-направлению. Org-участие в HR-направлении остаётся org.

**Приоритет при дублировании в hardcoded-списках:** org > hr > volunteer.

### 9.2 Аутентификация

Режим определяется `config.useAgreemod`:
- `true` — Agreemod API (по умолчанию). При ошибке — `systemError`, без fallback.
- `false` — только hardcoded-списки. При пустых списках — `systemError`.

```
1. Получить username из ctx.from
2. Если нет username → TEXTS.noUsername
3. admin → всегда org (проверяется ДО всех остальных)
4. Если useAgreemod:
   a. Agreemod API (getPerson):
      - Найден, есть participations за currentYear → roleFromAgreemod()
      - Найден, нет participations → TEXTS.noParticipation
      - Не найден → TEXTS.userNotFound
      - Ошибка сети/API → TEXTS.systemError (НЕ hardcoded fallback)
5. Если !useAgreemod (hardcoded):
   a. Все три списка пусты → TEXTS.systemError
   b. roleFromHardcoded(username) → person | userNotFound
6. Сохранение: db.upsertUser()
```

### 9.3 Лимиты — полностью из конфига

Лимиты настраиваются в `app.config.ts`:

```json
"limits": {
  "org":       { "total": -1, "percent20": -1, "first_wave_price": -1, "minimal_price": -1 },
  "hr":        { "total": -1, "percent20": -1, "first_wave_price": 0,  "minimal_price": 0 },
  "volunteer": { "total": -1, "percent20": -1, "first_wave_price": 0,  "minimal_price": 0 }
}
```

**Семантика значений:**
- `-1` — безлимит
- `0` — нет доступа (кнопка не показывается)
- положительное число — лимит на количество

**Алгоритм проверки (единый для всех ролей):**

```
function canClaim(person, typeId):
  if (isAdmin) → true

  limits = config.limits[person.role]

  if (limits[typeId] === 0) → false
  if (limits[typeId] === -1) → true

  totalClaimed = db.getTotalClaimed(userId)
  if (totalClaimed >= limits.total) → false

  typeClaimed = db.getClaimedByType(userId, typeId)
  if (typeClaimed >= limits[typeId]) → false

  return true
```

### 9.4 Типы скидок

Типы скидок настраиваются в массиве `discountTypes` в `app.config.ts`:

```typescript
discountTypes: [
  { id: 'percent20',        discountName: '20%',              category: 'percentage' as const },
  { id: 'first_wave_price', discountName: 'Цена первой волны (4095)', category: 'fixed' as const },
  { id: 'minimal_price',    discountName: 'Минимальная цена (1575)',  category: 'fixed' as const },
]
```

- `id` — уникальный строковый идентификатор (используется в лимитах, БД, callback data)
- `discountName` — название на кнопке и в статистике
- `category` — `'percentage'` (не архивируется) или `'fixed'` (архивируется при перезагрузке)

Технический тип `'archived'` существует только в БД, не показывается пользователю.

### 9.5 /claim — выбор типа скидки

Кнопки формируются динамически: для каждого `discountTypes[i]` где `limits[dt.id] !== 0`
показывается кнопка с текстом `dt.discountName`.

Callback data: `claim:${dt.id}` (например `claim:percent20`, `claim:first_wave_price`, `claim:minimal_price`).

### 9.6 Выдача промокода

1. `canClaim()` — проверка лимитов
2. `db.claimAndGetCode()` — атомарно: UPDATE ... RETURNING + INSERT log

### 9.7 Загрузка промокодов (CSV / XLSX)

Только админы. Двухколоночный формат ticketscloud: колонка A (code), колонка B (amount).
Колонка `type` отсутствует — тип скидки выбирается админом после загрузки.
Обработка по схеме quick-ack + Durable Object + pending flow.

1. **Guard в index.ts** (перехват ДО grammY, raw fetch без grammY):
   - Быстрая проверка: admin ли пользователь
   - Проверка: нет ли уже pending-загрузки (если есть — блокировка с клавиатурой)
   - Синхронный ответ Telegram: "⏳ файл обрабатывается..."
2. **waitUntil → Durable Object** (`file-processor.ts`):
   - DO запускает `import('xlsx')` (5-8ms cold start) для XLSX
   - Парсинг: CSV через `logic.parseCsv()`, XLSX через `logic.parseXlsx()`
   - Валидация: code/amount непустые, amount парсится в число
3. **D1 pending**:
   - `db.clearPendingCodes()` — очистка от предыдущих pending-записей
   - `db.insertPendingCodes()` — INSERT OR IGNORE в `pending_code`
4. **Ответ пользователю**: inline-клавиатура с типами скидок + подсказка категории
5. **Подтверждение** (`confirm_type:X`):
   - `db.confirmPendingCodes()` — UPDATE существующих + INSERT новых + опциональная архивация **старых** fixed-кодов (не из pending) + DELETE pending
   - `'percentage'`-category никогда не архивируется
   - Дубликаты (тот же `code`) перезаписывают `amount` и `type`, сохраняя историю выдачи
6. **Отмена** (`cancel_pending`): `db.clearPendingCodes()` — без сохранения

### 9.8 /stat

Только админы. Несколько сообщений, три секции:

1. **Детализация по пользователям:**
   username | user_id | claim_count | code_type.
   Сортировка: claim_count DESC. Пагинация по 20 строк на сообщение.
2. **Сводка использовано / свободно:**
   code_type | claim_count (used) | free_left.
   ARCHIVED показывается отдельной строкой если > 0. В последнем сообщении.
3. **Топ-7 лидеров по каждому типу (текстом):**
   `Лидеры 20%: @alice (5), @bob (4), …`
   В последнем сообщении.

Форматирование в `logic.buildStatText()`.

### 9.9 Антиспам

In-memory Map: `Map<number, number>` (user_id → timestamp последнего запроса).
При каждом запросе: если разница < `config.requestLimitSeconds * 1000` ms → `TEXTS.doNotSpam`.

---

## 10. База данных (D1)

```sql
user (user_id BIGINT PK, username TEXT, name TEXT, created_dt TEXT, updated_dt TEXT)

code (id INT PK AUTOINC, code TEXT UNIQUE, amount INT, type TEXT NOT NULL,
      created_by BIGINT FK→user, create_dt TEXT,
      used_by BIGINT FK→user, used_dt TEXT)

log_code_usage (id INT PK AUTOINC, user_id BIGINT, code_id INT FK→code,
                code_type TEXT, claimed_dt TEXT)

pending_code (code TEXT PK, amount INT, raw_value TEXT,
              is_percentage INT, created_dt TEXT)
```

Типы скидок — строки (`'percent20'`, `'first_wave_price'`, `'minimal_price'`, `'archived'`).
Нет отдельной таблицы `code_type` и внешних ключей по type.
`type` задаётся из `config.discountTypes[i].id`.

Схема описана в version-controlled миграциях (`migrations/*.sql`) и применяется
командой `wrangler d1 migrations apply` (учёт в `d1_migrations`), а не в рантайме.
`apply` **встроен во все деплой-скрипты** (`deploy:dev/staging/production`) и идемпотентен:
если новых миграций нет — no-op. Деплоер не отслеживает необходимость миграций вручную —
единый ритуал деплоя применяет всё новое ровно один раз (AD-016, supersede-ит AD-013).
Baseline `0001_init.sql` идемпотентен (`IF NOT EXISTS`). Новые изменения схемы — новыми
файлами `0002_*.sql`. См. ADR AD-013, AD-016.

---

## 11. Ограничения Cloudflare Workers

- Время выполнения бесплатного тарифа: 10ms CPU / 30s wall time
- Нет файловой системы: загруженные файлы обрабатываются в памяти
- Размер ответа Telegram: максимум 4096 символов (учитывать в /stat)
- Webhook должен ответить за время HTTP-таймаута (~30s)
- `require()` недоступен в ES-модулях — использовать `await import()`

### Agreemod API

**Контракт:** GET `/api/v1/contacts/search?telegram={username}`, HTTP Basic Auth, JSON-ответ.

**Текущее состояние:** API может возвращать как названия ролей (баг agreemod_v2), так и UUID направлений в полях `volunteer`/`organize` — зависит от пользователя. Direction-based HR-детекция (по UUID) работает автоматически если API возвращает UUID. Если UUID не совпадает с hrDirectionUuid или отсутствует — пользователь получает роль `volunteer` (без hardcoded fallback).

**Ответ:**
```json
{
  "uuid": "abc93518-...",
  "role": "организатор | волонтёр | null",
  "volunteer": ["названия ролей (сейчас)", "UUID направлений (после фикса)"],
  "organize": ["названия ролей (сейчас)", "UUID направлений (после фикса)"]
}
```

---

## 12. Документация

### 12.1 Актуальность

После изменения кода, которое влияет на пользователя или архитектуру, **обнови**:
- `README.md` — если изменились команды, переменные окружения, примеры
- `docs/architecture.md` — если изменились модули, потоки данных, интеграции
- `docs/developer.md` — если изменилась настройка тестов, команды, стиль кода
- `docs/deployment.md` — если изменился процесс деплоя или настройки

### 12.2 Автоматическая запись ADR

После каждого архитектурного обсуждения проанализируй историю диалога.
Если было принято архитектурное решение (выбор технологии, изменение схемы,
отказ от подхода, новый паттерн) — создай запись в `docs/ARCHITECTURE_DECISIONS.md`
(создай файл если его нет).

Формат записи:
```markdown
### AD-XXX: Краткое название

- **Дата**: YYYY-MM-DD
- **Контекст**: 1–3 предложения о ситуации, которая привела к решению
- **Решение**: чёткая формулировка выбранного подхода
- **Последствия**: что изменилось (плюсы, минусы, что нужно будет переделать)
```

Номер AD-XXX — следующий по порядку.
Если решения в диалоге не обнаружено — ничего не делай. Не спрашивай разрешения.

---

## 13. Последовательность реализации

При разработке с нуля:

1. `npm install`, настройка `wrangler.jsonc` (реальный database_id + публичные vars), `wrangler secret put` для секретов, `npm run gen:types`
2. `src/types.ts` — все типы и enum'ы
3. `src/config.ts` — загрузка и валидация конфига
4. `src/texts.ts` — каталог текстов
5. `src/db.ts` — D1: инициализация схемы + CRUD
6. `src/agreemod.ts` — HTTP-клиент
7. `src/logic.ts` — бизнес-логика (auth, лимиты, выдача, парсинг, /stat)
8. `src/handlers.ts` — grammY-обработчики (только wiring)
9. `src/index.ts` — точка входа Worker
10. `hardcoded/*.txt` — шаблоны файлов
11. `tests/unit/*` — юнит-тесты
12. `tests/integration/*` — интеграционные тесты
13. `docs/*` — документация
14. `README.md` — общая документация

---

## 14. Типы, секреты и git-гигиена

### 14.1 Типы биндингов — только wrangler types

Интерфейс `Env` генерируется из `wrangler.jsonc` командой:
```
npm run gen:types   # npx wrangler types → worker-configuration.d.ts
```

**Правила:**
- Никогда не редактировать `worker-configuration.d.ts` вручную
- Никогда не создавать `interface Env { ... }` в исходном коде
- После добавления или переименования любого binding в `wrangler.jsonc` —
  запустить `npm run gen:types`

`worker-configuration.d.ts` находится в `.gitignore` — это build artifact.
Перед `npm run typecheck` он генерируется автоматически.

### 14.2 secrets.required, vars и database_id в wrangler.jsonc

Обязательные секреты объявлены в `wrangler.jsonc` через
`"secrets": { "required": ["BOT_TOKEN", "ADMINS"] }` — wrangler проверяет их наличие
при деплое (AD-015). Опциональные секреты (AGREEMOD_LOGIN/PASSWORD, WEBHOOK_SECRET) не
включаются в required — их отсутствие обрабатывается в рантайме (при useAgreemod: true →
ошибка API → systemError, при false — не нужны).

Сами значения секретов **не в git**: загружаются один раз на каждый контур командой
`npx wrangler secret put <NAME> --env <env>` в шифрованный secret-store Cloudflare.
При деплое `--secrets-file` НЕ используется.

`database_id`, `AGREEMOD_URL` — **не секреты**:
- `database_id` — в `d1_databases` каждого `env.*` (стабильный идентификатор ресурса);
- `AGREEMOD_URL` — в `vars` каждого `env.*` (публичный адрес).
Плейсхолдеров и pre/post-deploy скриптов подстановки нет.

Собственный URL воркера (`WORKER_PUBLIC_URL`, workers.dev) **не хранится нигде** — ни в
git, ни в секретах: он содержит персональный аккаунт-поддомен, а воркер не может вывести
его в рантайме. Health webhook строится из `actualUrl` (что вернул Telegram), без сверки
с ожидаемым URL; «webhook смотрит не туда» проявляется как отсутствие свежих апдейтов
(`lastSuccess` стареет). См. AD-017.

**Важно:** top-level `secrets.required` не наследуется в `env.*` блоки.
При наличии environment-конфигов нужно дублировать `secrets` в каждый
`env.*` блок, иначе валидация не сработает для деплоя с `--env`.

### 14.3 Секреты и конфигурация — вне git

| Что | Где живёт | В git? |
|-----|-----------|--------|
| Секреты (BOT_TOKEN, ADMINS, WEBHOOK_SECRET, AGREEMOD_LOGIN/PASSWORD) | secret-store Cloudflare (`wrangler secret put --env`) | Нет |
| `.dev.vars` | Локальные секреты для `wrangler dev` (miniflare) | `.gitignore` (шаблон: `.dev.vars.example`) |
| `database_id`, `AGREEMOD_URL` | `wrangler.jsonc` (`d1_databases` / `vars`) | Да (не секреты) |
| Собственный URL воркера (workers.dev) | нигде (только `actualUrl` в рантайме) | — (AD-017) |
| Публичная бизнес-конфигурация | `app.config.ts` | Да |
| Hardcoded-списки | `hardcoded/*.txt` (бандл) | `.gitignore` |

Три контура: **dev** — разработка и ручной тест в Telegram (отдельный dev-бот,
`npm run deploy:dev`); **staging** — проверка на копии прод-данных
(`npm run deploy:staging`); **production** — реальные пользователи
(`npm run deploy:production`). Дашборд деплоится отдельно: `deploy:dashboard:{dev,staging,production}`.
Каждый контур имеет свои секреты (на Cloudflare) и свои публичные значения (в `wrangler.jsonc`).

`.stage.vars` / `.prod.vars` больше не используются (можно удалить после переноса секретов
на Cloudflare); `.dev.vars` остаётся для локальной разработки.

### 14.4 Build artifacts — вне git

| Файл | Почему | Команда генерации |
|------|--------|-------------------|
| `worker-configuration.d.ts` | Содержит все Cloudflare runtime-типы (14000+ строк) | `npm run gen:types` |

### 14.5 Чек-лист безопасности перед коммитом

Перед каждым коммитом автоматически выполняется:

1. `npm run typecheck && npm run lint` — статический анализ
2. Проверка, что ни один `.vars` файл не попал в staging area
   (должны быть в `.gitignore`)
3. Проверка, что `worker-configuration.d.ts` не попал в staging area
   (должен быть в `.gitignore`)
