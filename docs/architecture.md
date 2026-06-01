# Архитектура Promocode Bot (C4-модель)

## Уровень 1: Контекст (System Context)

```
┌────────────────────────────────────────────────────────────────┐
│                        Promocode Bot                           │
│                   (Cloudflare Worker)                          │
│                                                                │
│  ┌──────────────┐   ┌──────────────┐    ┌──────────────────┐   │
│  │ Telegram API │   │  Agreemod    │    │  Cloudflare D1   │   │
│  │  (webhook)   │   │  API (REST)  │    │  (SQLite)        │   │
│  └──────┬───────┘   └──────┬───────┘    └────────┬─────────┘   │
│         │                  │                     │             │
│  ┌──────┴──────────────────┴─────────────────────┴──────────┐  │
│  │                    Worker (TypeScript)                   │  │
│  │                                                          │  │
│  │  index.ts ─► handlers.ts ─► logic.ts ─► db.ts (D1)       │  │
│  │                  │              │         agreemod.ts    │  │
│  │                  │              │                        │  │
│  │              texts.ts      config.ts                     │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │         Hardcoded-списки (env vars / bundle)             │  │
│  │   hardcoded_org.txt  hardcoded_hr.txt  hardcoded_volunteer.txt │  │
│  └──────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────┘
```

**Внешние системы:**

- **Telegram API** — получение обновлений через webhook, отправка сообщений
- **Agreemod API** — поиск пользователя по Telegram username (опционально, fallback на hardcoded)
- **Cloudflare D1** — SQLite-совместимая база данных

**Пользователи:**

- Волонтёры / HR-волонтёры / Организаторы — получают промокоды
- Администраторы — загружают промокоды, смотрят статистику

---

## Уровень 2: Контейнер (Container)

Единственный контейнер — Cloudflare Worker. Внутренняя структура:

```
src/
├── index.ts          # Точка входа: webhook, инициализация, сборка
├── handlers.ts       # grammY-обработчики (команды, callback, файлы)
├── logic.ts          # Бизнес-логика
├── db.ts             # D1-запросы (CRUD + инициализация схемы)
├── agreemod.ts       # HTTP-клиент Agreemod API
├── config.ts         # Загрузка и валидация wrangler vars
├── texts.ts          # Каталог всех пользовательских текстов
├── types.ts          # Типы и интерфейсы
└── global.d.ts       # Декларация типов для импорта .txt

app.config.ts         # Публичная конфигурация (лимиты, кнопки)

scripts/
├── ensure-txt.mjs    # Проверка hardcoded-списков
├── inject-db-id.mjs  # Подстановка database_id при деплое
└── restore-db-id.mjs # Восстановление wrangler.jsonc
```

### Поток запроса (пример: /claim)

```
1. Telegram → webhook → index.ts
2. grammY middleware: антиспам (in-memory Map)
3. grammY middleware: аутентификация
   ├── admin → always pass
   ├── agreemod.ts.getPerson(username)
   │   ├── успех → logic.roleFromAgreemod()
   │   │   ├── 'организатор' → org
   │   │   ├── 'волонтёр':
   │   │   │   ├── hrDirectionUuid в vol/org → hr
   │   │   │   ├── hardcoded HR → hr (fallback на время бага API)
   │   │   │   └── иначе → volunteer
   │   │   └── role null → отказ (Agreemod авторитетен)
   │   ├── not found → отказ
   │   └── ошибка сети / 500 → logic.roleFromHardcoded()
   └── Результат → Person { userId, username, name, role }
4. db.upsertUser() + db.logActivity()
5. handlers.ts: /claim command
6. logic.getAvailableDiscountTypes() → кнопки
7. Callback: выбор типа → logic.canClaim() → logic.issueCode()
8. db.claimAndGetCode() → ответ пользователю
```

### Поток загрузки файла (трёхшаговый диалог)

```
1. Админ отправляет CSV/XLSX (формат ticketscloud)
2. handlers.ts: парсинг через parseTicketscloud(), сохранение в upload_state D1
3. Кнопки выбора типа из discountTypes[] (те же что в /claim)
4. callback: статистика getTypeStats() + сводка
5. Если fixed-тип с неиспользованными кодами → предложение архивировать
6. Подтверждение → archiveUnusedCodes() (если нужно) + loadPromocodes()
7. Ответ
```

### Поток /stat

```
1. Админ → /stat
2. handlers.ts: проверка роли админа
3. logic.buildStatText() →
   ├── db.getClaimStats()
   ├── db.getTypeStats()
   └── db.getTopUsers() × 3
4. Форматирование текста → ответ (MarkdownV2)
```

---

## Модель данных (D1)

```
code ─────────────────┐
  id (PK)              │
  code (UNIQUE)        │
  amount               │
  type TEXT            │
  created_by (FK) ─────┤
  create_dt            │
  used_by (FK) ────────┤
  used_dt              │
                     │
user ────────────────┤
  user_id (PK)       │
  username           │
  name               │
  created_dt         │
  updated_dt         │
                     │
log_code_usage ──────┤
  id (PK)            │
  user_id            │
  code_id (FK→code)  │
  code_type TEXT     │
  claimed_dt         │
                     │
log_user_activity ───┤
  id (PK)            │
  user_id (FK→user)  │
  message            │
  dt                 │

upload_state ─────────┘
  user_id (PK)
  step
  codes
  mime
  type_id
  created_dt
```

---

## Безопасность

- Webhook защищён `X-Telegram-Bot-Api-Secret-Token` (проверяется в index.ts)
- Agreemod API — HTTP Basic Auth
- Админские команды (/stat, загрузка файлов) доступны только пользователям из `ADMINS` конфига
- Hardcoded-списки не содержат чувствительных данных (только никнеймы)
- Типы биндингов генерируются автоматически через `npm run gen:types` перед typecheck
