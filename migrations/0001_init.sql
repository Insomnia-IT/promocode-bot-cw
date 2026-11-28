-- 0001_init.sql — базовая схема Promocode Bot (baseline).
--
-- Применяется через: wrangler d1 migrations apply <db> --env <env> --remote
-- Учёт применённых миграций ведётся в служебной таблице d1_migrations.
--
-- Идемпотентна (IF NOT EXISTS): безопасна на уже существующих БД
-- (prod/staging/dev) — не дублирует объекты, лишь помечает миграцию применённой.
-- Все изменения структуры БД далее — новыми файлами 0002_*.sql и т.д.

CREATE TABLE IF NOT EXISTS "user" (
  user_id    BIGINT PRIMARY KEY,
  username   TEXT,
  name       TEXT,
  role       TEXT DEFAULT '',
  created_dt TEXT NOT NULL,
  updated_dt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS code (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT    NOT NULL UNIQUE,
  amount        INTEGER NOT NULL,
  type          TEXT    NOT NULL,
  original_type TEXT    DEFAULT '',
  created_by    BIGINT  REFERENCES "user"(user_id),
  create_dt     TEXT    NOT NULL,
  used_by       BIGINT  REFERENCES "user"(user_id),
  used_dt       TEXT
);

CREATE TABLE IF NOT EXISTS log_code_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    BIGINT NOT NULL,
  code_id    INTEGER NOT NULL REFERENCES code(id),
  code_type  TEXT   NOT NULL,
  claimed_dt TEXT   NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_code (
  code          TEXT    PRIMARY KEY,
  amount        INTEGER NOT NULL,
  raw_value     TEXT    NOT NULL,
  is_percentage INTEGER NOT NULL DEFAULT 0,
  created_dt    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS log_event (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    BIGINT,
  event_type TEXT NOT NULL,
  role       TEXT DEFAULT '',
  detail     TEXT DEFAULT '',
  result     TEXT DEFAULT '',
  username   TEXT DEFAULT '',
  created_dt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_log_user_type ON log_code_usage(user_id, code_type);
CREATE INDEX IF NOT EXISTS idx_log_claimed_dt ON log_code_usage(claimed_dt);
CREATE INDEX IF NOT EXISTS idx_log_event_created_dt ON log_event(created_dt);
CREATE INDEX IF NOT EXISTS idx_log_event_type_result ON log_event(event_type, result);