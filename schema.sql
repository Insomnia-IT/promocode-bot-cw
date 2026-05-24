-- Схема базы данных D1 для Promocode Bot.
-- Используется для ручных миграций:
-- npx wrangler d1 execute promocode-bot-db --file=./schema.sql

CREATE TABLE IF NOT EXISTS code_type (
  id    INTEGER PRIMARY KEY,
  title TEXT    NOT NULL
);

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
  type       INTEGER NOT NULL REFERENCES code_type(id),
  year       INTEGER NOT NULL DEFAULT 2026,
  created_by BIGINT  REFERENCES "user"(user_id),
  create_dt  TEXT    NOT NULL,
  used_by    BIGINT  REFERENCES "user"(user_id),
  used_dt    TEXT
);

CREATE TABLE IF NOT EXISTS log_code_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    BIGINT  NOT NULL,
  code_id    INTEGER NOT NULL REFERENCES code(id),
  code_type  INTEGER NOT NULL,
  year       INTEGER NOT NULL DEFAULT 2026,
  claimed_dt TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS log_user_activity (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id BIGINT NOT NULL REFERENCES "user"(user_id),
  message TEXT   NOT NULL,
  dt      TEXT   NOT NULL
);

INSERT OR IGNORE INTO code_type (id, title) VALUES
  (-1, 'ARCHIVED'),
  (0,  'PERCENTAGE'),
  (1,  'FIRST_WAVE_PRICE'),
  (2,  'MINIMAL_PRICE');
