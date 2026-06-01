# Инструкция администратора

## Часть 1. Краткое руководство

### Как пользователи получают промокоды

1. Пользователь пишет любое сообщение боту — бот проверяет его права доступа
   (через Agreemod API или hardcoded-списки)
2. Если прав нет — бот сообщает `Прости, не узнаю тебя`
3. Если всё в порядке — пользователь может отправить команду `/claim`
4. Бот показывает inline-кнопки с доступными типами скидок
5. Пользователь выбирает тип, бот выдаёт промокод или сообщает что лимит исчерпан

### Рабочий процесс администратора

1. **Подготовить файл** с промокодами (CSV или XLSX, колонки: `code, value, type`)
2. **Отправить файл** боту в Telegram
3. **Пользователи получают** промокоды через `/claim`
4. **Мониторинг**:
   - `/stat` — детальная статистика по пользователям и типам
   - `/metrics` — бизнес-метрики за 24 часа
   - Дашборд — графики по дням, тренды
5. **Новая партия fixed-кодов** (first_wave_price / minimal_price) — просто отправьте
   новый файл. Старые неиспользованные коды этого типа архивируются автоматически.
   `percentage`-коды никогда не архивируются.
6. **Периодически** — делайте бэкап D1 базы

### Где смотреть метрики

| Инструмент | Что показывает |
|------------|---------------|
| `/stat` (в Telegram) | Детализация по пользователям (пагинация по 20 строк), сводка использовано/свободно по каждому типу, топ-7 лидеров по каждому типу |
| `/metrics` (в Telegram) | Бизнес-метрики за 24ч: количество выдач, уникальных пользователей, свободных и архивированных промокодов, топ-5 лидеров общий и по типам |
| Дашборд (веб) | Карточки (Claims, Users, Codes Remaining, Errors), графики выдач по дням и по типам, топ-15 пользователей, период 24ч/7д/30д, автообновление 10 минут |

---

## Часть 2. Подробная документация

### Аутентификация пользователей

При любом сообщении бот автоматически проверяет пользователя:

1. **Админ** (username в секрете `ADMINS`) — всегда проходит, получает роль `org`
2. **Agreemod API** (если настроен) — поиск по Telegram-username:
   - `организатор` → роль `org`
   - `волонтёр` → проверка на HR-направление (по UUID), fallback на hardcoded-список
   - не найден / роль null → отказ
   - ошибка сети → fallback на hardcoded-списки
3. **Hardcoded-списки** (если API не настроен или упал) — `org` → `hr` → `volunteer`
4. Не найден нигде → `Прости, не узнаю тебя`

Приоритет hardcoded-списков при дублировании: org > hr > volunteer.

### Лимиты для пользователей

Настраиваются в `app.config.ts` (секция `limits`):

| Роль | percentage | first_wave_price | minimal_price |
|------|-----------|-----------------|---------------|
| `org` | безлимит | безлимит | безлимит |
| `hr` | безлимит | нет доступа | нет доступа |
| `volunteer` | 5 | нет доступа | нет доступа |

Семантика значений:
- `-1` — безлимит
- `0` — нет доступа (кнопка в `/claim` не показывается)
- положительное число — лимит на количество промокодов этого типа

`total` — общий лимит на все типы. Проверка: сначала общий, потом на тип.
Админ всегда безлимитен (не зависит от конфига).

### Команды пользователей

| Команда | Роль | Что делает |
|---------|------|-----------|
| `/start` | Любая | Приветствие с именем |
| `/help` | Любая | Инструкция |
| `/claim` | org/hr/volunteer | Показывает inline-кнопки доступных типов скидок |
| Выбор типа | — | Бот проверяет лимиты (общий + на тип), выдаёт промокод |
| — | — | Если лимит исчерпан: `Вы исчерпали лимит промокодов данного типа` |
| — | — | Если коды кончились: `Промокоды выбранного типа закончились` |

### Команды администратора

Доступны только пользователям, чьи username указаны в секрете `ADMINS`.

#### `/stat` — детальная статистика

Бот отправляет несколько сообщений:

1. **Детализация по пользователям** — username / user_id / кол-во полученных кодов / тип:
   ```
   username          | user_id        | claim_count | code_type
   ------------------|----------------|-------------|------------------
   alice             | 12345          | 5           | PERCENTAGE
   bob               | 67890          | 3           | PERCENTAGE
   ```
   Пагинация по 20 строк. Если не помещается в одно сообщение — разбивается на несколько.

2. **Сводка использовано / свободно** по каждому типу (включая ARCHIVED):
   ```
   code_type         | claim_count | free_left
   PERCENTAGE        | 10          | 50
   FIRST_WAVE_PRICE  | 5           | 15
   ARCHIVED          | 0           | 30
   ```

3. **Топ-7 лидеров** по каждому типу:
   ```
   Лидеры PERCENTAGE: @alice (5), @bob (3), …
   ```

#### `/metrics` — бизнес-метрики

Текстовая сводка за последние 24 часа:

```
📊 Business Metrics
━━━━━━━━━━━━━━━━━━━
Claims (24h):  25
Users (24h):   12
Codes remaining: 140
Archived codes:  30
━━━━━━━━━━━━━━━━━━━
🏆 Top Claimers (overall)
  @alice: 5
  @bob: 3
  @charlie: 2

🏆 By Type
  percentage:      @alice 5, @bob 3
  first_wave:     @dave 2
  minimal_price:  —
━━━━━━━━━━━━━━━━━━━
Use /stat for detailed breakdown
```

Строка `Archived codes` показывается только если есть архивированные промокоды.

Данные берутся из D1 (таблица `log_code_usage`), не из Analytics Engine.
Глубина: ровно 24 часа от момента запроса.

### Загрузка промокодов

Отправьте боту CSV или XLSX файл. Бот автоматически определит формат по MIME-типу и расширению.

#### Формат CSV

Три колонки через запятую: `code,value,type`. Первая строка может быть заголовком или данными.

```
code,value,type
HKFWGUFXX,800,first_wave_price
SLKFGHXXX,20,percentage
HSODAHOAH,500,minimal_price
```

#### Формат XLSX

Три колонки: `code` | `value` | `type` (первая строка — заголовок или пустая).

Допустимые значения `type`: `percentage`, `first_wave_price`, `minimal_price`.

#### Обработка значений

- **Процент:** если число ≤ 1 (например `0.2`) — умножается на 100 → `20`
- **Фиксированная цена:** число больше 1 — округляется до целого
- Разделитель дробной части: запятая или точка
- Если значение не парсится — бот пытается извлечь цифры

#### Авто-архивация при загрузке

- Если в файле есть промокоды типа `first_wave_price` — все неиспользованные коды этого типа архивируются **до** загрузки новых
- Если в файле есть `minimal_price` — то же самое для этого типа
- `percentage` **никогда** не архивируется — процентные скидки можно дозагружать без потери ранее загруженных
- Архивные коды остаются в базе (помечены как `ARCHIVED`), не удаляются

#### Дубликаты

Если код с таким же именем уже существует в базе — обновляются `amount` и `type`.
История выдачи (`used_by`, `used_dt`) сохраняется.

#### Ответ бота

```
Данные успешно загружены. Загружено: 150.
```

При ошибках в отдельных строках:
```
Данные успешно загружены. Загружено: 148. Пропущено: 2.
SLKFGHXXX: неизвестный тип "super"
HSODAHOAH: невалидное значение "abc"
```

При полной ошибке:
```
Ошибка! Данные не загружены!
```

---

### Дашборд (Cloudflare Pages)

Бот поставляется с SPA-дашбордом на Chart.js, который показывает бизнес-метрики
из Analytics Engine.

#### URL дашборда

Дашборд доступен по адресу Cloudflare Pages после деплоя:
```
https://{project-name}.pages.dev
```

#### Что показывает дашборд

- **Карточки:** Claims, Users, Codes Remaining, Errors
- **Графики:** выдачи по дням (stacked bar), по типам скидок (doughnut)
- **Топ пользователей:** таблица (username, кол-во выдач, любимый тип)
- **Лидеры по типам:** топ-3 по каждому типу скидок
- **Period switcher:** 24ч / 7д / 30д
- **Auto-refresh:** каждые 10 минут

#### Как работает

`dashboard/_worker.js` — Pages Functions прокси:
- Запросы `/api/metrics/*` перенаправляет на Worker с метриками (URL из `API_BASE`)
- Статику (`index.html`, `app.js`) отдаёт через `env.ASSETS`

URL Worker задаётся через переменную окружения `API_BASE` в Cloudflare Pages.

#### API эндпоинты дашборда

| Эндпоинт | Параметры | Возвращает |
|----------|-----------|-----------|
| `GET /api/metrics/summary` | `period=7d` | totalClaims, uniqueUsers, claimsByType, codesRemaining, archived |
| `GET /api/metrics/timeseries` | `period=7d` | claims по дням с разбивкой по типам |
| `GET /api/metrics/users` | `limit=15&period=7d&type=` | топ пользователей (userId, username, claims, topType, rank) |
| `GET /api/metrics/health` | — | agreemodErrors, spamTriggers, authFailures за 24ч |

#### Просмотр метрик без дашборда

1. **В Telegram:** `/metrics` (админ) — текстовая сводка за 24ч
2. **В Cloudflare Dashboard:** Analytics → Analytics Engine → `promocode_bot_metrics`

---

### Мониторинг вручную (через wrangler D1)

```bash
# Сколько промокодов каждого типа
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT ct.title, COUNT(*) FROM code c JOIN code_type ct ON ct.id = c.type GROUP BY c.type"

# Свободные промокоды
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT code, amount, ct.title FROM code c JOIN code_type ct ON ct.id = c.type WHERE used_dt IS NULL AND c.type != -1"

# Детализация по пользователям
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT u.username, u.user_id, COUNT(lcu.id) as cnt, lcu.code_type FROM user u JOIN log_code_usage lcu ON u.user_id = lcu.user_id GROUP BY u.user_id ORDER BY cnt DESC"

# Кто получил конкретный промокод
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT c.code, c.amount, ct.title, u.username, c.used_dt FROM code c JOIN code_type ct ON ct.id = c.type LEFT JOIN user u ON u.user_id = c.used_by WHERE c.used_dt IS NOT NULL ORDER BY c.used_dt DESC"

# Количество архивированных промокодов
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT COUNT(*) AS archived FROM code WHERE type = -1"
```

### Бэкап D1

```bash
# Экспорт всей базы в SQL-файл
npx wrangler d1 export promocode-bot-db-staging --remote --output backup.sql

# Экспорт всех данных одной таблицы (JSON)
npx wrangler d1 execute promocode-bot-db-staging --remote \
  --command "SELECT * FROM code" --json > codes.json

# Импорт в новую базу
npx wrangler d1 execute new-database --file=backup.sql
```

Рекомендуется делать бэкап:
- Перед каждой загрузкой нового файла с промокодами
- Перед обновлением конфигурации с изменением схемы
- Раз в неделю для production

### Типичный цикл работы администратора

```
1. Подготовить CSV/XLSX файл с промокодами
   (колонки: code, value, type; type = percentage / first_wave_price / minimal_price)
2. Отправить файл боту в Telegram
3. Проверить загрузку: бот ответит «Данные успешно загружены. Загружено: N.»
4. Пользователи получают промокоды через /claim
5. Мониторинг:
   - /stat — детальная статистика и топ-7 лидеров
   - /metrics — бизнес-метрики за 24ч
   - Дашборд — графики по дням, топ-15, period switcher
6. Новая партия fixed-промокодов:
   - Отправить файл боту
   - Старые неиспользованные fixed-коды архивируются автоматически
   - PERCENTAGE-коды сохраняются
7. Периодически — бэкап D1
```

### Важно

- Hardcoded-списки (`hardcoded_*.txt`) пусты по умолчанию. Без API и без hardcoded никто кроме админов не получит промокод.
- Agreemod API на production может не содержать Telegram-handle пользователей — пока команда не заполнит, аутентификация работает только через hardcoded.
- Direction-based HR-детекция (по UUID направлений) пока не работает — API возвращает названия ролей вместо UUID. Используется fallback на hardcoded-список HR.
- `app.config.ts` коммитится в git. При изменении лимитов нужно задеплоить бота.
- Для работы метрик и дашборда нужны `CF_ACCOUNT_ID` и `CF_ANALYTICS_TOKEN`. Без них метрики не записываются, основной функционал бота работает.
