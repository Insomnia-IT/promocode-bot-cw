# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers одной командой.
Hardcoded-списки никнеймов хранятся в `.txt` файлах (вшиваются в бандл при деплое).

Два окружения:
- **staging** — `promocode-bot-staging` (авто-деплой из ветки `dev`)
- **production** — `promocode-bot-production` (ручной деплой из ветки `main`)

---

## Первичная настройка

### 1. Создать базы данных D1

```bash
npx wrangler d1 create promocode-bot-db-staging
npx wrangler d1 create promocode-bot-db-production
```

Сохранить оба `database_id`.

> **Важно:** при выводе `wrangler d1 create` предлагает binding-имя
> (например, `promocode_bot_db_staging`). **Игнорируйте его.**
> В `wrangler.toml` binding должен быть строго `"DB"` — именно так
> к нему обращается код (`env.DB`).

### 2. Настроить wrangler.toml

```bash
cp wrangler.toml.example wrangler.toml
```

Вставить полученные `database_id` в `[[env.staging.d1_databases]].database_id`
и `[[env.production.d1_databases]].database_id`. **Поле `binding` не менять —
оставить `"DB"`.**

Заполнить секреты в `[env.staging.vars]`:
- `BOT_TOKEN` — токен staging-бота из @BotFather
- `WEBHOOK_SECRET` — случайная строка
- `ADMINS` — JSON-массив никнеймов
- `AGREEMOD_LOGIN`, `AGREEMOD_PASSWORD`
- `HR_ROLE_NAMES` / `HR_DIRECTION_UUID`

Аналогично для `[env.production.vars]` (отдельный бот, отдельная база D1, production URL Agreemod).

### 3. Создать hardcoded-списки

```bash
cp hardcoded/hardcoded_org.txt.template hardcoded/hardcoded_org.txt
cp hardcoded/hardcoded_hr.txt.template hardcoded/hardcoded_hr.txt
cp hardcoded/hardcoded_volunteer.txt.template hardcoded/hardcoded_volunteer.txt
```

Отредактировать `.txt` файлы — добавить никнеймы (по одному на строку, с @ или без).
Файлы `.txt` находятся в `.gitignore` (чувствительные данные) и не коммитятся.

### 4. Деплой

```bash
npm run deploy:staging
```

Скрипт автоматически проверит существование `.txt` файлов (создаст пустые если отсутствуют)
и выполнит `wrangler deploy --env staging`.

**В отличие от старого бота:** hardcoded-списки хранятся в `.txt` файлах (а не в `wrangler.toml`).
Файлы вшиваются в JS-бандл при сборке wrangler/esbuild.
Размер списка ограничен размером бандла Worker (1 МБ free / 10 МБ paid).

### 5. Установить webhook

```bash
curl "https://api.telegram.org/bot{BOT_TOKEN}/setWebhook?url=https://promocode-bot-staging.{WORKERS_SUBDOMAIN}.workers.dev&secret_token={WEBHOOK_SECRET}"
```

### 6. Проверить работу

Отправить `/start` боту в Telegram.

---

## Деплой

Деплой выполняется вручную одной командой из локального окружения:

```bash
# Staging
npm run deploy:staging

# Production
npm run deploy:production
```

Скрипт автоматически проверит существование `.txt` файлов (создаст пустые если отсутствуют)
и выполнит `wrangler deploy`.

При необходимости можно настроить авто-деплой через Cloudflare Dashboard (GitHub integration),
но на данный момент используется ручной деплой.

### Проверка перед production-деплоем

1. `npm test` — все тесты зелёные
2. `npm run test:coverage` — покрытие ≥ 80%
3. `npm run typecheck && npm run lint` — статический анализ чист
4. Проверить, что `hardcoded/*.txt` заполнены реальными никнеймами

---

## Обновление hardcoded-списков

Списки хранятся в `hardcoded/*.txt` файлах. Формат — см. шаблоны `hardcoded/*.txt.template`.

Для обновления:
1. Отредактировать нужные `.txt` файлы
2. Выполнить `npm run deploy:staging` (или `npm run deploy:production`)

Списки вшиваются в JS-бандл при сборке wrangler. Одна команда — сборка + деплой.
Точно как в старом боте: поправил `.txt` → деплой → готово.

## Настройка HR-волонтёров в Agreemod API

Для идентификации HR-волонтёров через Agreemod API используйте переменные в `wrangler.toml`:
- `HR_ROLE_NAMES` — названия ролей через запятую (для Agreemod v2)
- `HR_DIRECTION_UUID` — UUID направления (для Agreemod v1, значение из оригинального бота: `25cbe86e-2a0f-4685-b0b1-b8d496d96923`)

Достаточно заполнить одну из них. Обе опциональны — без них HR-волонтёры не распознаются через API.

---

## Установка webhook для production

```bash
curl "https://api.telegram.org/bot{BOT_TOKEN}/setWebhook?url=https://promocode-bot-production.{WORKERS_SUBDOMAIN}.workers.dev&secret_token={WEBHOOK_SECRET}"
```

## Переключение между staging и production ботами

Staging и production — это **разные боты** с разными токенами (или один бот, но webhook указывает только на один Worker одновременно).

Рекомендуемый подход:
- Создать два бота через @BotFather (promocode_staging_bot и promocode_bot)
- Разные `BOT_TOKEN` в staging и production переменных окружения
- Тестировать на staging-боте, production-бот обслуживает реальных пользователей
