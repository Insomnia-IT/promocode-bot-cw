# Инструкция по развёртыванию

## Обзор

Promocode Bot разворачивается на Cloudflare Workers через Cloudflare Dashboard.

Два окружения:
- **staging** — `promocode-bot-staging` (авто-деплой из ветки `dev`)
- **production** — `promocode-bot-production` (ручной деплой из ветки `main`)

---

## Первичная настройка

### 1. Создать D1 базу

```bash
npx wrangler d1 create promocode-bot-db
```

Сохранить `database_id`.

### 2. Заполнить wrangler.toml

Вставить полученный `database_id` в `[[d1_databases]].database_id`.

Заполнить все переменные в `[vars]`:
- `BOT_TOKEN` — токен из @BotFather
- `WEBHOOK_SECRET` — случайная строка
- `ADMINS` — JSON-массив никнеймов
- `AGREEMOD_LOGIN`, `AGREEMOD_PASSWORD`
- `HARDCODED_ORG_LIST`, `HARDCODED_HR_LIST`, `HARDCODED_VOLUNTEER_LIST`

### 3. Деплой staging

```bash
npx wrangler deploy --env staging
```

### 4. Установить webhook для staging

```bash
curl "https://api.telegram.org/bot{BOT_TOKEN}/setWebhook?url=https://promocode-bot-staging.{WORKERS_SUBDOMAIN}.workers.dev&secret_token={WEBHOOK_SECRET}"
```

### 5. Проверить работу

Отправить `/start` боту в Telegram.

---

## Настройка Cloudflare Dashboard

### Подключение GitHub репозитория

1. Cloudflare Dashboard → Workers & Pages → promocode-bot-staging
2. Settings → Git Repository → Connect
3. Выбрать репозиторий и ветку `dev`
4. Production branch: `main` (для production Worker)

### Staging (авто-деплой)

- Ветка: `dev`
- Автоматический деплой при push
- Не требует подтверждения

### Production (ручной деплой)

- Ветка: `main`
- Автоматический деплой: **выключен**
- Деплой запускается вручную через Dashboard: Deploy → Manual Deploy

### Проверка перед production-деплоем

1. `npm test` — все тесты зелёные
2. `npm run test:coverage` — покрытие ≥ 80%
3. `npm run typecheck && npm run lint` — статический анализ чист

---

## Обновление конфигурации

### Hardcoded-списки никнеймов

Списки хранятся в `wrangler.toml` в переменных `HARDCODED_ORG_LIST`, `HARDCODED_HR_LIST`,
`HARDCODED_VOLUNTEER_LIST`. Никнеймы указываются по одному на строку, с `@` или без.

Формат списков — см. шаблоны `hardcoded/*.txt.template` в репозитории.

Для обновления списков:
1. Отредактировать нужную переменную в `wrangler.toml`
2. Закоммитить изменения
3. Выполнить `npx wrangler deploy --env staging` (или production)

Списки вшиваются в бандл Worker при деплое. **Размер списка ограничен только размером бандла (1 МБ free / 10 МБ paid).**

### Настройка HR-волонтёров в Agreemod API

Для идентификации HR-волонтёров через Agreemod API используйте переменные:
- `HR_ROLE_NAMES` — названия ролей через запятую (для Agreemod v2)
- `HR_DIRECTION_UUID` — UUID направления (для Agreemod v1, значение из оригинального бота: `25cbe86e-2a0f-4685-b0b1-b8d496d96923`)

Достаточно заполнить одну из них. Обе переменные опциональны — если не заданы,
HR-волонтёры классифицируются как обычные волонтёры.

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
