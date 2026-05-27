-- Схема базы данных D1 для Promocode Bot.
-- Используется для ручных миграций:
-- npx wrangler d1 execute promocode-bot-db --file=./schema.sql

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
  type       TEXT    NOT NULL,   -- 'percentage' | 'first_wave_price' | 'minimal_price'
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

CREATE TABLE IF NOT EXISTS log_user_activity (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id BIGINT NOT NULL REFERENCES "user"(user_id),
  message TEXT   NOT NULL,
  dt      TEXT   NOT NULL
);

CREATE TABLE IF NOT EXISTS upload_state (
  user_id    BIGINT PRIMARY KEY,
  step       TEXT    NOT NULL,   -- 'choose_type' | 'confirm_execute'
  codes      TEXT   NOT NULL,     -- JSON: [{code, amount}, ...]
  mime       TEXT    NOT NULL,
  type_id    TEXT,               -- NULL на шаге choose_type, заполнен на confirm_execute
  created_dt TEXT   NOT NULL
);
