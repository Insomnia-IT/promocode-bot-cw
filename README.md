# Promocode Bot (Cloudflare Workers edition)

Telegram-бот для выдачи промокодов (скидочных кодов) волонтёрам и организаторам
фестиваля Insomnia.

Пользователь выбирает тип скидки через inline-кнопки, бот проверяет права доступа
и лимиты, выдаёт свободный промокод.

## История

Этот бот — форк и полная переработка оригинального
[promocode_bot](https://github.com/Insomnia-IT/promocode_bot)
(Python / Docker / PostgreSQL).
Новая версия написана на TypeScript и развёрнута на Cloudflare Workers.

### Принципиальные отличия от оригинала

| | Оригинал | Версия CW |
|---|---|---|
| Платформа | Python / Docker / VPS | TypeScript / CF Workers |
| База данных | PostgreSQL | D1 (SQLite) |
| Режим работы | Polling | Webhook |
| Аутентификация | Agreemod XOR hardcoded | Agreemod → fallback hardcoded |
| Роли в хардкоде | org, hr | org, hr, volunteer |
| Типы скидок | PERCENTAGE, FIRST_WAVE_PRICE, MINIMAL_PRICE | те же |
| Лимиты | Один общий (userlimits = 5) | Полностью из конфига (общий + на тип, для каждой роли) |
| Архивация | Только fixed-типы, всегда | Только fixed-типы, при наличии в файле |
| Файлы промокодов | Только XLSX | CSV + XLSX |
| `/stat` | Две секции одной таблицей | + топ-7 лидеров по каждому типу |
| `sql:` | Есть | Убрана |
| `log_user_activity` | Создана, не используется | Реализована (аудит всех сообщений) |
| `log_code_usage` | Нет FK к code | С FK к code (известно какой именно промокод выдан) |
| Тексты | Разбросаны по коду | `texts.ts` — единый файл |
| Ролевая модель | `isOrg` + `isVolunteer` (булевы) | Единое поле `role` (org/hr/volunteer) |
| Деплой | SSH + docker-compose | `wrangler deploy` |

## Команды бота

| Команда | Доступ | Описание |
|---|---|---|
| `/start` | Все авторизованные | Приветствие |
| `/help` | Все авторизованные | Инструкция |
| `/claim` | org / hr / volunteer | Выбор типа скидки → выдача промокода |
| `/stat` | Админы | Статистика: детализация, сводка, топ-7 лидеров |
| Загрузка CSV/XLSX | Админы | Загрузка новых промокодов |

## Роли и лимиты

| Роль | Источник аутентификации | Лимиты |
|---|---|---|
| `org` (организатор) | Agreemod `role=организатор` / `hardcoded_org.txt` | Конфиг в `app.config.ts` |
| `hr` (HR-волонтёр) | Agreemod волонтёр с HR_SERVICE / `hardcoded_hr.txt` | Конфиг в `app.config.ts` |
| `volunteer` (волонтёр) | Agreemod `role=волонтёр` / `hardcoded_volunteer.txt` | Конфиг в `app.config.ts` |
| `admin` (админ) | Указан в секрете `ADMINS` | Всегда безлимит (не зависит от конфига) |

Приоритет при дублировании в hardcoded-списках: org > hr > volunteer.

## Формат файла промокодов

### CSV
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

## Быстрый старт

### Требования

- Node.js 22+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)
- Аккаунт Cloudflare с включёнными Workers и D1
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

Вставить полученные `database_id` в `wrangler.jsonc` → `"d1_databases" → "database_id"`.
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
| `WEBHOOK_SECRET` | Нет (рекомендуется) | Защита webhook (`openssl rand -hex 32`) |
| `AGREEMOD_URL` | Нет | URL Agreemod API (без него — hardcoded-списки) |
| `AGREEMOD_LOGIN` | Нет | Логин Agreemod |
| `AGREEMOD_PASSWORD` | Нет | Пароль Agreemod |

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
которые проверяют контракт Agreemod API. Тесты по умолчанию пропущены.

### Запуск

```bash
AGREEMOD_TEST_USER=telegram_username AGREEMOD_LOGIN=login AGREEMOD_PASSWORD=pass npm test
```

Если Agreemod API сломан — тесты красные (это мониторинг).
Когда API починят — тесты станут зелёными.

`AGREEMOD_TEST_USER` — любой Telegram-никнейм пользователя, существующего в базе Agreemod.
Без этой переменной тесты пропускаются.
