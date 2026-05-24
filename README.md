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
| Год | Отсутствует | Отсутствует |
| Архивация | Только fixed-типы | Только fixed-типы, при наличии в файле |
| Файлы промокодов | Только XLSX | CSV + XLSX |
| `/stat` | Две секции одной таблицей | + топ-7 лидеров по каждому типу |
| `sql:` | Есть | Убрана |
| `log_user_activity` | Создана, не используется | Реализована (аудит всех сообщений) |
| `log_code_usage` | Нет FK к code | С FK к code (известно какой именно промокод выдан) |
| Тексты | Разбросаны по коду | `texts.ts` — единый файл |
| Ролевая модель | `isOrg` + `isVolunteer` (булевы) | Единое поле `role` (org/hr/volunteer) |
| Деплой | SSH + docker-compose | Cloudflare Dashboard |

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
| `org` (организатор) | Agreemod `role=организатор` / `hardcoded_org.txt` | Конфиг `LIMITS_ORG` |
| `hr` (HR-волонтёр) | Agreemod волонтёр с HR_SERVICE / `hardcoded_hr.txt` | Конфиг `LIMITS_HR` |
| `volunteer` (волонтёр) | Agreemod `role=волонтёр` / `hardcoded_volunteer.txt` | Конфиг `LIMITS_VOLUNTEER` |
| `admin` (админ) | Указан в `ADMINS` конфига | Всегда безлимит (не зависит от конфига) |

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

Значения `type`: `percentage`, `first_wave_price`, `minimal_price`.

## Быстрый старт

### Требования

- Node.js 20+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)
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

Скопировать полученные `database_id` в `wrangler.toml`.
**Поле `binding = "DB"` не менять** (код обращается через `env.DB`).

### 3. Настроить wrangler.toml

```bash
cp wrangler.toml.example wrangler.toml
```

Заполнить `wrangler.toml` реальными значениями (секция `[vars]`):

```toml
BOT_TOKEN = "123456:ABC-DEF..."          # токен из @BotFather
WEBHOOK_SECRET = "random-secret-string"   # случайная строка
ADMINS = '["@admin1", "@admin2"]'
AGREEMOD_LOGIN = "login"
AGREEMOD_PASSWORD = "password"
HR_ROLE_NAMES = "HR-волонтёр,hr_volunteer"   # (опционально)
```

> **Внимание:** `wrangler.toml` содержит секреты и находится в `.gitignore`.
> В репозитории публикуется только шаблон `wrangler.toml.example`.

### 4. Деплой (staging)

```bash
npx wrangler deploy --env staging
```

### 5. Установить webhook

```bash
curl "https://api.telegram.org/bot{TOKEN}/setWebhook?url=https://promocode-bot-staging.{your-subdomain}.workers.dev&secret_token={WEBHOOK_SECRET}"
```

## Разработка

См. [docs/developer.md](docs/developer.md).

## Архитектура

См. [docs/architecture.md](docs/architecture.md).

## Развёртывание

См. [docs/deployment.md](docs/deployment.md).
