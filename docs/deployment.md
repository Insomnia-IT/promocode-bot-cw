# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers одной командой.
Конфигурация разделена на две части:

- **`wrangler.jsonc`** — коммитится в git. Содержит инфраструктурную конфигурацию
  (D1 binding, secrets declaration, observability). `database_id` — плейсхолдер,
  подставляется pre-deploy скриптом `scripts/inject-db-id.mjs`.
  Значения секретов загружаются из `.vars` файлов через `--secrets-file`.
  Типы биндингов генерируются автоматически (`npm run gen:types`).
- **`app.config.ts`** — коммитится в git. Вся публичная бизнес-конфигурация
  (лимиты, кнопки, настройки). Редактируется как обычный JSON-файл.

Два окружения:
- **staging** — `promocode-bot-staging` (ручной деплой)
- **production** — `promocode-bot-production` (ручной деплой)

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

`database_id` не хранится напрямую в `wrangler.jsonc` — вместо него используется
плейсхолдер (`__D1_DATABASE_ID_STAGING__` / `__D1_DATABASE_ID_PRODUCTION__`).
Pre-deploy скрипт `scripts/inject-db-id.mjs` подставляет реальный ID из `.vars` файла,
post-deploy скрипт `scripts/restore-db-id.mjs` возвращает плейсхолдер обратно.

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
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook | `openssl rand -hex 32` |
| `AGREEMOD_URL` | Нет | URL Agreemod API | Без него — fallback на hardcoded-списки |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod | Без него — fallback на hardcoded |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod | Без него — fallback на hardcoded |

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

<<<<<<< HEAD
- **`discountTypes`** — виды скидок: id, buttonText (кнопки в `/claim`), category (percentage/fixed)
- **`hrDirectionUuid`** — UUID направления HR_SERVICE (заработает когда API начнёт возвращать направления)
- **`limits`** — какие типы скидок и в каком количестве доступны каждой роли
- **`maxUploadCodes`** — максимальное количество кодов в одном файле (защита от мусорных файлов)
- **`requestLimitSeconds`** — интервал антиспама в секундах (по умолчанию 0.5)
=======
- **`limits`** — какие типы скидок и в каком количестве доступны каждой роли.
  `-1` = безлимит, `0` = нет доступа (кнопка не показывается),
  положительное число = лимит. Проверка: сначала общий лимит (`total`), потом на тип.
- **`discountButtons`** — тексты кнопок в `/claim`.
- **`hrDirectionUuid`** — UUID HR-направления в базе Agreemod (`5597c445-8212-4852-a73a-237fe0afb812`). Используется для direction-based HR-детекции. Пока API возвращает названия ролей вместо UUID (баг agreemod_v2) — не работает, используется fallback на hardcoded-списки.
- **`requestLimitSeconds`** — интервал антиспама в секундах (по умолчанию 0.5).
>>>>>>> main

При изменении настроек — задеплоить бота (`npm run deploy:staging`).

### 6. Деплой (staging)

```bash
npm run deploy:staging
```

### 7. Установить webhook

```bash
curl "https://api.telegram.org/bot{BOT_TOKEN}/setWebhook?url=https://promocode-bot-staging.{subdomain}.workers.dev&secret_token={WEBHOOK_SECRET}"
```

### 8. Проверить работу

Отправить `/start` боту в Telegram.

---

## Рабочий процесс администратора

### Загрузка промокодов

Загрузка происходит через трёхшаговый диалог:

1. **Отправить** файл боту (отправитель должен быть в списке `ADMINS`)
2. **Выбрать тип** билетов — бот показывает кнопки с доступными типами (те же что в `/claim`)
3. **Подтвердить** — бот показывает:
   - Таблицу статистики по всем типам (всего / свободно / использовано)
   - Сводку: сколько кодов к загрузке, сколько к архивации (для fixed-типов)
   - Кнопки [Подтвердить] [Отмена]

Формат файла: ticketscloud (CSV или XLSX), колонки «Код» и «Скидка».
Образцы: `tests/promocodes-fixed.xlsx`, `tests/promocodes-percent.xlsx`.
Максимум 20000 кодов на файл.

Если у администратора есть незавершённая загрузка — бот предложит продолжить или отменить.

### Архивирование промокодов

Команда `/archive` показывает таблицу статистики и кнопки выбора типа.
При подтверждении — все неиспользованные коды выбранного типа архивируются.

### Проверка состояния промокодов

```bash
# Сколько промокодов каждого типа
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT type, COUNT(*), SUM(CASE WHEN used_dt IS NULL THEN 1 ELSE 0 END) as free FROM code GROUP BY type"

# Свободные промокоды
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT code, type, amount FROM code WHERE used_dt IS NULL"
```

### Типичный цикл работы

```
1. Получил файл от ticketscloud → загрузил через бота (выбрал тип, подтвердил)
2. Волонтёры и орги получают промокоды через /claim
3. Просматриваешь статистику через /stat
4. При необходимости — архивируешь старые коды через /archive
5. Готовишь новую партию → повторяешь с шага 1
6. Периодически — бэкап D1 (см. раздел Бэкапы)
```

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
2. Выполнить `npm run deploy:staging` (или `npm run deploy:production`)

Списки вшиваются в JS-бандл при сборке. Одна команда — сборка + деплой.

## Обновление секретов

```bash
vim .stage.vars    # отредактировать значение
npm run deploy:staging   # задеплоить с обновлёнными секретами
```

## Настройка HR-волонтёров в Agreemod API

Настраивается в `app.config.ts`:
<<<<<<< HEAD
- `hrDirectionUuid` — UUID направления HR_SERVICE (заработает когда API начнёт возвращать направления)
- `hrDirectionUuid` — UUID направления (для Agreemod v1, значение из оригинального бота: `25cbe86e-2a0f-4685-b0b1-b8d496d96923`)
=======
- **`hrDirectionUuid`** — UUID HR-направления (`5597c445-8212-4852-a73a-237fe0afb812`).
>>>>>>> main

Direction-based HR-детекция: проверяется наличие этого UUID в массивах `volunteer`/`organize` ответа API. На текущий момент API возвращает названия ролей вместо UUID (баг agreemod_v2), поэтому HR-волонтёры определяются через hardcoded-список (`hardcoded_hr.txt`) как fallback.

## Переключение между staging и production ботами

Staging и production — это **разные боты** с разными токенами (или один бот, но webhook указывает только на один Worker одновременно).

Рекомендуемый подход:
- Создать два бота через @BotFather (promocode_staging_bot и promocode_bot)
- Разные `BOT_TOKEN` загрузить как секреты для staging и production
- Тестировать на staging-боте, production-бот обслуживает реальных пользователей

## Обновление промокодов

Загрузка нового файла с промокодами (CSV или XLSX) через бота делает следующее:

1. **Архивация:** все неиспользованные промокоды с **фиксированной ценой**
   (FIRST_WAVE_PRICE и MINIMAL_PRICE) становятся ARCHIVED (type = -1) —
   НО ТОЛЬКО если эти типы присутствуют в загружаемом файле.
   PERCENTAGE (процентная скидка) не архивируется никогда.
2. **Загрузка:** новые промокоды добавляются в базу. Если код с таким же именем уже
   существует — обновляются его `amount` и `type`, а история выдачи (`used_by`, `used_dt`)
   сохраняется.
3. Архивные коды не удаляются физически, а только помечаются как ARCHIVED.
   Механизма удаления промокодов из базы не предусмотрено.

## Бэкапы базы данных D1

```bash
# Экспорт всей базы в SQL-файл
npx wrangler d1 export promocode-bot-db-staging --remote --output backup.sql

# Импорт из бэкапа (в новую базу)
npx wrangler d1 execute new-database --file=backup.sql

# Экспорт отдельной таблицы
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT * FROM code" --json > codes.json
```

Рекомендуется делать бэкап:
- Перед каждой загрузкой нового файла с промокодами
- Перед обновлением конфигурации с изменением схемы
- Периодически (раз в неделю) для продакшен-окружения
