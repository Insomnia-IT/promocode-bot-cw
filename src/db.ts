import type { D1Database } from '@cloudflare/workers-types';
import type { CodeRecord, DiscountRow, SummaryStatRow, UserStatRow } from './types';
import { DiscountType } from './types';

/**
 * Все запросы к базе данных D1.
 *
 * Инициализация схемы происходит при первом запросе к Worker
 * (создание таблиц и заполнение code_type, если ещё не созданы).
 */

/** SQL для создания схемы и начального заполнения code_type. */
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS code_type (id INTEGER PRIMARY KEY, title TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS "user" (user_id BIGINT PRIMARY KEY, username TEXT, name TEXT, created_dt TEXT NOT NULL, updated_dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS code (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, type INTEGER NOT NULL REFERENCES code_type(id), year INTEGER NOT NULL DEFAULT 2026, created_by BIGINT REFERENCES "user"(user_id), create_dt TEXT NOT NULL, used_by BIGINT REFERENCES "user"(user_id), used_dt TEXT)`,
  `CREATE TABLE IF NOT EXISTS log_code_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT NOT NULL, code_id INTEGER NOT NULL REFERENCES code(id), code_type INTEGER NOT NULL, year INTEGER NOT NULL DEFAULT 2026, claimed_dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS log_user_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT NOT NULL REFERENCES "user"(user_id), message TEXT NOT NULL, dt TEXT NOT NULL)`,
  `INSERT OR IGNORE INTO code_type (id, title) VALUES (-1, 'ARCHIVED')`,
  `INSERT OR IGNORE INTO code_type (id, title) VALUES (0, 'PERCENTAGE')`,
  `INSERT OR IGNORE INTO code_type (id, title) VALUES (1, 'FIRST_WAVE_PRICE')`,
  `INSERT OR IGNORE INTO code_type (id, title) VALUES (2, 'MINIMAL_PRICE')`,
];

/** Оборачивает все операции с D1. */
export class Database {
  private db: D1Database;

  constructor(binding: D1Database) {
    this.db = binding;
  }

  /**
   * Инициализация схемы и начальных данных.
   * Безопасна для многократного вызова (IF NOT EXISTS / INSERT OR IGNORE).
   * Каждый стейтмент выполняется отдельно для совместимости с D1.
   */
  async init(): Promise<void> {
    for (const sql of SCHEMA_STATEMENTS) {
      await this.db.exec(sql);
    }
  }

  /**
   * Сохраняет или обновляет пользователя.
   */
  async upsertUser(
    userId: number,
    username: string,
    name: string
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO "user" (user_id, username, name, created_dt, updated_dt)
         VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT(user_id) DO UPDATE SET
           username = ?2,
           name = ?3,
           updated_dt = ?4`
      )
      .bind(userId, username, name, now)
      .run();
  }

  /**
   * Записывает сообщение пользователя в лог активности.
   */
  async logActivity(userId: number, messageText: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO log_user_activity (user_id, message, dt)
         VALUES (?1, ?2, ?3)`
      )
      .bind(userId, messageText, now)
      .run();
  }

  /**
   * Получает количество всех полученных пользователем промокодов за указанный год.
   */
  async getTotalClaimed(userId: number, year: number): Promise<number> {
    const result = await this.db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM log_code_usage
         WHERE user_id = ?1 AND year = ?2`
      )
      .bind(userId, year)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }

  /**
   * Получает количество промокодов конкретного типа, полученных пользователем за год.
   */
  async getClaimedByType(
    userId: number,
    discountType: DiscountType,
    year: number
  ): Promise<number> {
    const result = await this.db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM log_code_usage
         WHERE user_id = ?1 AND code_type = ?2 AND year = ?3`
      )
      .bind(userId, discountType, year)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }

  /**
   * Находит свободный промокод указанного типа за текущий год.
   */
  async getFreeCode(
    discountType: DiscountType,
    year: number
  ): Promise<CodeRecord | null> {
    return this.db
      .prepare(
        `SELECT * FROM code
         WHERE type = ?1 AND used_dt IS NULL AND year = ?2
         LIMIT 1`
      )
      .bind(discountType, year)
      .first<CodeRecord>();
  }

  /**
   * Атомарно помечает промокод как использованный и логирует выдачу.
   */
  async claimCode(
    codeId: number,
    userId: number,
    discountType: DiscountType,
    year: number
  ): Promise<void> {
    const now = new Date().toISOString();

    const statements = [
      this.db
        .prepare(`UPDATE code SET used_by = ?1, used_dt = ?2 WHERE id = ?3`)
        .bind(userId, now, codeId),
      this.db
        .prepare(
          `INSERT INTO log_code_usage (user_id, code_id, code_type, year, claimed_dt)
           VALUES (?1, ?2, ?3, ?4, ?5)`
        )
        .bind(userId, codeId, discountType, year, now),
    ];

    await this.db.batch(statements);
  }

  /**
   * Архивация ВСЕХ неиспользованных промокодов указанного типа (без фильтра по году).
   * Соответствует поведению оригинального бота.
   */
  async archiveUnusedCodes(codeType: DiscountType): Promise<void> {
    await this.db
      .prepare(
        `UPDATE code SET type = ?1
         WHERE used_dt IS NULL AND type = ?2`
      )
      .bind(DiscountType.ARCHIVED, codeType)
      .run();
  }

  /**
   * Массовая загрузка промокодов с upsert по полю code.
   */
  async loadPromocodes(rows: DiscountRow[], userId: number, year: number): Promise<void> {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO code (code, amount, type, year, created_by, create_dt)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(code) DO UPDATE SET
         amount = excluded.amount,
         type = excluded.type`
    );

    const batch = rows.map((row) =>
      stmt.bind(row.code, row.amount, row.type, year, userId, now)
    );

    await this.db.batch(batch);
  }

  /**
   * Статистика по пользователям: кто сколько промокодов каждого типа получил.
   */
  async getClaimStats(year: number): Promise<UserStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT u.username, u.user_id, COUNT(*) as claim_count, ct.title as code_type
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         JOIN code_type ct ON ct.id = lcu.code_type
         WHERE lcu.year = ?1
         GROUP BY u.user_id, lcu.code_type
         ORDER BY claim_count DESC`
      )
      .bind(year)
      .all<UserStatRow>();

    return result.results ?? [];
  }

  /**
   * Сводная статистика: использовано / свободно по каждому типу.
   */
  async getSummaryStats(year: number): Promise<SummaryStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT
           ct.title,
           SUM(CASE WHEN c.used_dt IS NOT NULL THEN 1 ELSE 0 END) as used,
           SUM(CASE WHEN c.used_dt IS NULL THEN 1 ELSE 0 END) as free
         FROM code c
         JOIN code_type ct ON ct.id = c.type
         WHERE c.year = ?1 AND c.type != -1
         GROUP BY c.type`
      )
      .bind(year)
      .all<SummaryStatRow>();

    return result.results ?? [];
  }

  /**
   * Топ-N пользователей по количеству полученных промокодов указанного типа.
   */
  async getTopUsers(
    discountType: DiscountType,
    year: number,
    limit: number
  ): Promise<{ username: string; count: number }[]> {
    const result = await this.db
      .prepare(
        `SELECT u.username, COUNT(*) as count
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         WHERE lcu.code_type = ?1 AND lcu.year = ?2
         GROUP BY u.user_id
         ORDER BY count DESC
         LIMIT ?3`
      )
      .bind(discountType, year, limit)
      .all<{ username: string; count: number }>();

    return result.results ?? [];
  }
}
