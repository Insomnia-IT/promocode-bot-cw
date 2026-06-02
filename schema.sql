-- Схема базы данных D1 для Promocode Bot.
-- Используется для ручных миграций:
--   npx wrangler d1 execute promocode-bot-db-{env} --remote --file=./schema.sql
--
-- Текущая схема (type TEXT, без таблицы code_type).
-- Безопасна для многократного вызова (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS "user" (
  user_id    BIGINT PRIMARY KEY,
  username   TEXT,
  name       TEXT,
  created_dt TEXT NOT NULL,
  updated_dt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS code (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT    NOT NULL UNIQUE,
  amount     INTEGER NOT NULL,
  type       TEXT    NOT NULL,
  created_by BIGINT  REFERENCES "user"(user_id),
  create_dt  TEXT    NOT NULL,
  used_by    BIGINT  REFERENCES "user"(user_id),
  used_dt    TEXT
);

CREATE TABLE IF NOT EXISTS log_code_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    BIGINT  NOT NULL,
  code_id    INTEGER NOT NULL REFERENCES code(id),
  code_type  TEXT    NOT NULL,
  claimed_dt TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_code (
  code           TEXT    PRIMARY KEY,
  amount         INTEGER NOT NULL,
  raw_value      TEXT    NOT NULL,
  is_percentage  INTEGER NOT NULL DEFAULT 0,
  created_dt     TEXT    NOT NULL DEFAULT (datetime('now'))
);
