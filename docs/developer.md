# Инструкция разработчика

## Настройка окружения

### Требования

- Node.js 20+
- npm 9+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) (`npm install -g wrangler`)
- Аккаунт Cloudflare с включёнными Workers и D1

### Установка

```bash
git clone <repo-url>
cd promocode_bot_cw
npm install
```

### Конфигурация

1. Скопировать `wrangler.toml.example` → `wrangler.toml` и заполнить:
   - `BOT_TOKEN` — токен из @BotFather
   - `WEBHOOK_SECRET` — случайная строка (например, `openssl rand -hex 32`)
   - `ADMINS` — JSON-массив никнеймов: `["@admin1"]`
   - `AGREEMOD_LOGIN`, `AGREEMOD_PASSWORD` — креды от Agreemod API
   - `HR_ROLE_NAMES` — названия ролей HR-волонтёра через запятую (для Agreemod v2)
   - `HR_DIRECTION_UUID` — UUID направления (для Agreemod v1, опционально)
   - Hardcoded-списки никнеймов — в `hardcoded/*.txt` файлах (скопировать из `.txt.template`,
     заполнить никнеймами; вшиваются в бандл при деплое)

2. Создать базу D1 для разработки:
   ```bash
   npx wrangler d1 create promocode-bot-db-staging
   ```
   Вставить полученный `database_id` в `wrangler.toml` → `[[env.staging.d1_databases]].database_id`.

### Локальный запуск

```bash
npm run dev
```

Для тестирования webhook локально — использовать ngrok или `wrangler dev --remote`.

---

## Структура проекта

```
src/
  index.ts        # Точка входа Worker
  handlers.ts     # grammY-обработчики команд и сообщений
  logic.ts        # Бизнес-логика (auth, лимиты, выдача, парсинг)
  db.ts           # D1-запросы и инициализация схемы
  agreemod.ts     # HTTP-клиент Agreemod API
  config.ts       # Загрузка и валидация конфигурации
  texts.ts        # Единый каталог всех пользовательских текстов
  types.ts        # Типы и enum'ы

tests/
  unit/           # Юнит-тесты (мок agreemod)
  integration/    # Интеграционные тесты (реальный agreemod-dev)

docs/
  architecture.md # C4-модель + описание архитектуры
  developer.md    # Эта инструкция
  deployment.md   # Инструкция по развёртыванию

hardcoded/        # Шаблоны hardcoded-списков
```

## Запуск тестов

```bash
# Все тесты
npm test

# В режиме watch
npm run test:watch

# С покрытием
npm run test:coverage

# Проверка типов
npm run typecheck
```

## Мутационное тестирование

```bash
npm run test:mutation
```

StrykerJS вносит мутации в код и проверяет, убивают ли их тесты.
Результаты открываются в `reports/mutation/html/index.html`.

### Требования к тестам для мутационного тестирования

При написании тестов учитывайте, что StrykerJS будет:
1. Менять `>` на `>=`, `&&` на `||`, `===` на `!==`
2. Удалять вызовы функций
3. Инвертировать условия в `if`
4. Заменять константы (0 на 1, true на false)

**Чтобы тесты убивали мутантов:**
- Для каждого `if` — тест на обе ветки (true и false)
- Для `>=` — тест на `===` (граничное значение) и `<`
- Проверять не только возвращаемое значение, но и side effects (запись в БД, исключения)
- Моки должны быть строгими: если ожидается вызов с конкретными аргументами, мок должен падать при других аргументах

### Целевое покрытие

- **Statements:** ≥ 80%
- **Branches:** ≥ 80%
- **Functions:** ≥ 80%
- **Lines:** ≥ 80%
- **Mutation score (Stryker):** ≥ 60%

---

## Стиль кода

### JSDoc

Все экспортируемые функции, классы, типы и интерфейсы должны иметь JSDoc-комментарии на русском языке.

```typescript
/**
 * Определяет роль пользователя из данных Agreemod API.
 * @param contact — контакт из Agreemod
 * @returns роль ('org', 'hr', 'volunteer') или null если роль не определена
 */
export function roleFromAgreemod(contact: AgreemodContact): Role | null {
```

### Тексты

Все строки, которые видит пользователь, находятся в `src/texts.ts`.
Никакой другой файл не должен содержать пользовательских текстов.

### Типы

Избегать `any`. Все функции имеют явную сигнатуру.

### Лаконичность

Код должен быть простым для чтения человеком.
Избегать избыточных абстракций (никаких DI-контейнеров, фабрик фабрик).
Проект небольшой — 8 файлов в `src/`, каждый с одной чёткой ответственностью.

---

## Логирование

Используется `console.log` и `console.error`.
В production логи доступны через Cloudflare Dashboard → Workers → Logs.
