# Инструкция разработчика

## Настройка окружения

### Требования

- Node.js 22+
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

1. **Локальная разработка:** `cp .dev.vars.example .dev.vars` → заполнить BOT_TOKEN, ADMINS.
   При необходимости добавить `D1_DATABASE_ID` (ID вашей D1-базы), если нужен `wrangler dev --remote`.

2. **Деплой:** секреты загружаются из `.stage.vars` / `.prod.vars` через `--secrets-file`
   (см. `docs/deployment.md`). Шаблоны: `.stage.vars.example`, `.prod.vars.example`.

3. Публичная конфигурация — `app.config.ts` (лимиты, кнопки, настройки). Редактируется
   как обычный TypeScript-файл с JSDoc-комментариями.

4. Hardcoded-списки — в `hardcoded/*.txt` файлах (скопировать из `.txt.template`,
   заполнить никнеймами; вшиваются в бандл при деплое).

5. **database_id** не хранится напрямую в `wrangler.jsonc` (чтобы каждый разработчик мог
   использовать свою D1-базу). В `wrangler.jsonc` используется плейсхолдер
   (`__D1_DATABASE_ID_STAGING__` / `__D1_DATABASE_ID_PRODUCTION__`), который заменяется
   на реальный ID pre-deploy скриптом `scripts/inject-db-id.mjs` при деплое.

6. Типы биндингов генерируются через `npx wrangler types` → `worker-configuration.d.ts`.
   Запускать после изменения `wrangler.jsonc`.

7. Флаг `nodejs_compat` включен в `wrangler.jsonc` — обязателен для совместимости с `xlsx`.

### Локальный запуск

```bash
npm run dev
```

Для тестирования webhook локально — использовать ngrok или `wrangler dev --env staging --remote`.

> **Примечание:** `npm run dev` запускает `wrangler dev --env staging`. Конфигурация D1
> берётся из `env.staging` в `wrangler.jsonc`. Для локальной разработки D1 эмулируется
> встроенным miniflare, поэтому реальный database_id не требуется.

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
  global.d.ts     # Декларация типов для импорта .txt-файлов

app.config.ts     # Публичная конфигурация (лимиты, кнопки)

scripts/
  ensure-txt.mjs  # Проверка hardcoded-списков перед деплоем
  inject-db-id.mjs # Подстановка database_id из .vars в wrangler.jsonc
  restore-db-id.mjs # Восстановление wrangler.jsonc после деплоя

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

# Линтинг + форматирование
npm run lint
```

## Мутационное тестирование (не настроено)

StrykerJS в проекте не установлен. Тесты должны писаться с учётом будущего мутационного
тестирования (см. AGENTS.md, раздел 8.2).

Целевые пороги покрытия заданы в `vitest.config.ts` (statements: 65%, branches: 80%,
functions: 75%, lines: 65%).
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
Проект небольшой — 9 файлов в `src/` (включая `global.d.ts` для декларации типов импортов `.txt`), каждый с одной чёткой ответственностью.

---

## Логирование

Используется структурированное JSON-логирование (Workers best practice):
```typescript
console.log(JSON.stringify({ event: 'name', key: value }));
console.error(JSON.stringify({ event: 'error_name', error: message }));
```

Это делает логи searchable и filterable в Cloudflare Dashboard → Workers → Logs.
Неструктурированные строки (`console.log('text')`) не допускаются.
