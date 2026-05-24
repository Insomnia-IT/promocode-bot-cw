# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers одной командой.
Конфигурация разделена на две части:

- **`wrangler.jsonc`** — коммитится в git. Содержит инфраструктурную конфигурацию
  (D1 binding, `database_id`). Секреты хранятся в Cloudflare через
  `wrangler secret put` и НЕ попадают в этот файл.
- **`app.config.json`** — коммитится в git. Вся публичная бизнес-конфигурация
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

Вставить полученные `database_id` в `wrangler.jsonc`:
- `"env" → "staging" → "d1_databases" → "database_id"`
- `"env" → "production" → "d1_databases" → "database_id"`

> **Важно:** `wranger d1 create` предлагает binding-имя (например, `promocode_bot_db_staging`).
> **Игнорируйте его.** В `wrangler.jsonc` binding должен быть строго `"DB"` — именно так
> к нему обращается код (`env.DB`). Поле `"binding": "DB"` не менять.

### 3. Загрузить секреты в Cloudflare

Секреты хранятся зашифрованными в Cloudflare и загружаются ОДИН раз на окружение.
При обновлении секрета — повторная команда, передеплой не нужен.

**Обязательные секреты:**

```bash
npx wrangler secret put --env staging BOT_TOKEN
npx wrangler secret put --env staging ADMINS
```

**Опциональные секреты** (рекомендуются для продакшена):

```bash
npx wrangler secret put --env staging WEBHOOK_SECRET
npx wrangler secret put --env staging AGREEMOD_URL
npx wrangler secret put --env staging AGREEMOD_LOGIN
npx wrangler secret put --env staging AGREEMOD_PASSWORD
```

| Секрет | Обязательный? | Описание | Как получить |
|---|---|---|---|
| `BOT_TOKEN` | ✅ Да | Токен бота | `@BotFather` → `/mybots` → API Token |
| `ADMINS` | ✅ Да | Никнеймы админов через запятую | Telegram-никнеймы пользователей с правами админа |
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook | `openssl rand -hex 32` |
| `AGREEMOD_URL` | Нет | URL Agreemod API | Если не задан — бот работает только через hardcoded-списки |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod | Без него — fallback на hardcoded |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod | Без него — fallback на hardcoded |

> **`.dev.vars` нужен только для локальной разработки (`wrangler dev`).**
> Если вы только деплоите и не запускаете бота локально — пропустите этот шаг.
> Шаблон: `.dev.vars.example`.

### Миграция с vars на secrets (при обновлении со старой версии)

Если при попытке `wrangler secret put` возникает ошибка **«Binding name already in use»** — это значит, что предыдущий деплой создал переменную `BOT_TOKEN` как обычную `vars`, и секрет с тем же именем создать нельзя.

```bash
# 1. Удалить staging-воркер (сбросит старые vars)
npx wrangler delete promocode-bot-staging --env staging

# 2. Загрузить секреты на чистый Worker
npx wrangler secret put --env staging BOT_TOKEN

# 3. Задеплоить (создаст Worker заново с новой конфигурацией)
npm run deploy:staging
```

> При удалении Worker теряется только конфигурация vars. База данных D1, секреты
> и другие ресурсы НЕ затрагиваются.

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

Файл `app.config.json` содержит лимиты, тексты кнопок и бизнес-настройки.
При необходимости отредактировать значения — они коммитятся и общие для всех окружений.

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

## Деплой (production)

```bash
# Загрузить секреты для production
npx wrangler secret put --env production BOT_TOKEN
npx wrangler secret put --env production WEBHOOK_SECRET
npx wrangler secret put --env production AGREEMOD_URL
npx wrangler secret put --env production AGREEMOD_LOGIN
npx wrangler secret put --env production AGREEMOD_PASSWORD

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
npx wrangler secret put --env staging BOT_TOKEN
# Передеплой не нужен — секреты применяются мгновенно
```

## Настройка HR-волонтёров в Agreemod API

Настраивается в `app.config.json`:
- `hrRoleNames` — названия ролей через запятую (для Agreemod v2)
- `hrDirectionUuid` — UUID направления (для Agreemod v1, значение из оригинального бота: `25cbe86e-2a0f-4685-b0b1-b8d496d96923`)

Достаточно заполнить одно из полей. Оба опциональны — без них HR-волонтёры не распознаются через API.

## Переключение между staging и production ботами

Staging и production — это **разные боты** с разными токенами (или один бот, но webhook указывает только на один Worker одновременно).

Рекомендуемый подход:
- Создать два бота через @BotFather (promocode_staging_bot и promocode_bot)
- Разные `BOT_TOKEN` загрузить как секреты для staging и production
- Тестировать на staging-боте, production-бот обслуживает реальных пользователей
