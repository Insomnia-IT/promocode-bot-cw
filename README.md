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
| Файлы промокодов | Только XLSX | ticketscloud-формат (CSV/XLSX) |
| Загрузка промокодов | Автоматическая архивация | Трёхшаговый диалог + `/archive` |
| Ошибки в файле | Пропускаются молча | Сообщаются админу в ответе |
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
| `/archive` | Админы | Архивация неиспользованных промокодов |
| Загрузка CSV/XLSX | Админы | Загрузка промокодов через диалог (выбор типа → подтверждение) |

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
в файле `app.config.ts` (секция `discountTypes` и `limits`).

```typescript
// app.config.ts (фрагмент)
discountTypes: [
  { id: 'percentage',       buttonText: '20%',                category: 'percentage' },
  { id: 'first_wave_price', buttonText: 'Цена первой волны',  category: 'fixed' },
  { id: 'minimal_price',    buttonText: 'Минимальная цена',   category: 'fixed' },
],
limits: {
  org:       { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
  hr:        { total: -1, percentage: -1, first_wave_price: 0,  minimal_price: 0 },
  volunteer: { total: 5,  percentage: 5,  first_wave_price: 0,  minimal_price: 0 },
},
```

- **`category: 'percentage'`** — процентная скидка, не архивируется
- **`category: 'fixed'`** — фиксированная цена, архивируется по запросу
- **`-1`** — безлимит, **`0`** — нет доступа, **положительное число** — лимит

`total` — общий лимит на все типы. Остальные ключи — лимиты на конкретный тип.
Проверка лимитов: сначала общий, потом на тип.

Файл `app.config.ts` коммитится в git и общий для всех окружений (staging / production).
При изменении настроек нужно задеплоить бота.

### Типы промокодов

| Тип (id) | Категория | Смысл | Кто может получить |
|---|---|---|---|
| `percentage` | percentage | Процентная скидка (20%) | org, hr, volunteer |
| `first_wave_price` | fixed | Фиксированная цена «первой волны» | Только org |
| `minimal_price` | fixed | Фиксированная «минимальная цена» | Только org |

Промокоды с **фиксированной ценой** (fixed) архивируются по запросу администратора.
Процентные (percentage) — не архивируются.

## Формат файла промокодов (ticketscloud)

Файлы от ticketscloud — CSV или XLSX с колонками `Код` и `Скидка`.
Первая строка — заголовок (пропускается). Пустые строки игнорируются.

Пример:
```
Код,Скидка,...
abyrvalg,10200,...
abracadabra,10200,...
```

Образцы файлов: `tests/promocodes-fixed.xlsx` (фиксированная цена),
`tests/promocodes-percent.xlsx` (процентная скидка).

Максимальное количество кодов в одном файле: 20000 (защита от мусорных файлов).
Настраивается в `app.config.ts` → `maxUploadCodes`.

## Рабочий процесс администратора

1. **Получить** файл от ticketscloud (CSV или XLSX)
2. **Отправить** файл боту в Telegram (админ — пользователь из секрета `ADMINS`)
3. Бот покажет **кнопки выбора типа билетов** (те же что в `/claim`)
4. **Выбрать** тип → бот покажет таблицу статистики и сводку по загрузке
5. Если выбран fixed-тип с неиспользованными кодами — бот предложит их **архивировать**
6. **Подтвердить** → загрузка + архивация
7. Пользователи получают промокоды через `/claim`
8. **Мониторинг** через `/stat`
9. При необходимости — **архивация** старых кодов через команду `/archive`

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
