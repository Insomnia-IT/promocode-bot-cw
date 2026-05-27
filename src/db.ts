import type { D1Database } from '@cloudflare/workers-types';
import type { DiscountRow, SummaryStatRow, UploadState, UserStatRow } from './types';

/**
 * Все запросы к базе данных D1.
 *
 * Инициализация схемы происходит при первом запросе к Worker
 * (создание таблиц, если ещё не созданы).
 */

/** SQL для создания схемы. */
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "user" (user_id BIGINT PRIMARY KEY, username TEXT, name TEXT, created_dt TEXT NOT NULL, updated_dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS code (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, type TEXT NOT NULL, created_by BIGINT REFERENCES "user"(user_id), create_dt TEXT NOT NULL, used_by BIGINT REFERENCES "user"(user_id), used_dt TEXT)`,
  `CREATE TABLE IF NOT EXISTS log_code_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT NOT NULL, code_id INTEGER NOT NULL REFERENCES code(id), code_type TEXT NOT NULL, claimed_dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS log_user_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT NOT NULL REFERENCES "user"(user_id), message TEXT NOT NULL, dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS upload_state (user_id BIGINT PRIMARY KEY, step TEXT NOT NULL, codes TEXT NOT NULL, mime TEXT NOT NULL, type_id TEXT, created_dt TEXT NOT NULL)`,
];

/** Оборачивает все операции с D1. */
export class Database {
  private db: D1Database;

  constructor(binding: D1Database) {
    this.db = binding;
  }

  /**
   * Инициализация схемы.
   * Безопасна для многократного вызова (IF NOT EXISTS).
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
  async upsertUser(userId: number, username: string, name: string): Promise<void> {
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
   * Получает общее количество промокодов, полученных пользователем.
   */
  async getTotalClaimed(userId: number): Promise<number> {
    const result = await this.db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM log_code_usage
         WHERE user_id = ?1`
      )
      .bind(userId)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }

  /**
   * Получает количество промокодов конкретного типа, полученных пользователем.
   */
  async getClaimedByType(userId: number, typeId: string): Promise<number> {
    const result = await this.db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM log_code_usage
         WHERE user_id = ?1 AND code_type = ?2`
      )
      .bind(userId, typeId)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }

  /**
   * Атомарно помечает свободный промокод как использованный и возвращает его.
   * Использует UPDATE ... WHERE id = (SELECT ... LIMIT 1) RETURNING —
   * один SQL-запрос вместо SELECT + UPDATE, исключает race condition.
   *
   * @returns code и id выданного промокода, или null если свободных нет
   */
  async claimAndGetCode(
    typeId: string,
    userId: number
  ): Promise<{ code: string; id: number } | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .prepare(
        `UPDATE code SET used_by = ?1, used_dt = ?2
         WHERE id = (SELECT id FROM code WHERE type = ?3 AND used_dt IS NULL LIMIT 1)
         RETURNING code, id`
      )
      .bind(userId, now, typeId)
      .first<{ code: string; id: number }>();

    if (!result) return null;

    // Логируем выдачу (не в той же транзакции — допускаем eventual consistency для лога)
    await this.db
      .prepare(
        `INSERT INTO log_code_usage (user_id, code_id, code_type, claimed_dt)
         VALUES (?1, ?2, ?3, ?4)`
      )
      .bind(userId, result.id, typeId, now)
      .run();

    return { code: result.code, id: result.id };
  }

  /**
   * Архивация ВСЕХ неиспользованных промокодов указанного типа.
   */
  async archiveUnusedCodes(typeId: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE code SET type = ?1
         WHERE used_dt IS NULL AND type = ?2`
      )
      .bind('archived', typeId)
      .run();
  }

  /**
   * Массовая загрузка промокодов с upsert по полю code.
   */
  async loadPromocodes(rows: DiscountRow[], userId: number, typeId: string): Promise<void> {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO code (code, amount, type, created_by, create_dt)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(code) DO UPDATE SET
         amount = excluded.amount,
         type = excluded.type`
    );

    const batch = rows.map((row) => stmt.bind(row.code, row.amount, typeId, userId, now));

    await this.db.batch(batch);
  }

  /**
   * Статистика по пользователям: кто сколько промокодов каждого типа получил.
   */
  async getClaimStats(): Promise<UserStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT u.username, u.user_id, COUNT(*) as claim_count, lcu.code_type
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         GROUP BY u.user_id, lcu.code_type
         ORDER BY claim_count DESC`
      )
      .all<UserStatRow>();

    return result.results ?? [];
  }

  /**
   * Сводная статистика: всего / свободно / использовано по каждому типу.
   * Сортировка соответствует порядку в discountTypes конфига.
   */
  async getTypeStats(discountTypeIds: string[]): Promise<SummaryStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT
           c.type as type_id,
           COUNT(*) as total,
           SUM(CASE WHEN c.used_dt IS NULL THEN 1 ELSE 0 END) as free,
           SUM(CASE WHEN c.used_dt IS NOT NULL THEN 1 ELSE 0 END) as used
         FROM code c
         GROUP BY c.type`
      )
      .all<{ type_id: string; total: number; free: number; used: number }>();

    // Сортировка в порядке конфига, добавляем buttonText
    const rows = result.results ?? [];
    return discountTypeIds.map((id) => {
      const row = rows.find((r) => r.type_id === id);
      return {
        type_id: id,
        buttonText: id, // buttonText добавляется в logic.ts/buildStatText
        total: row?.total ?? 0,
        free: row?.free ?? 0,
        used: row?.used ?? 0,
      };
    });
  }

  /**
   * Топ-N пользователей по количеству полученных промокодов указанного типа.
   */
  async getTopUsers(
    typeId: string,
    limit: number
  ): Promise<{ username: string; count: number }[]> {
    const result = await this.db
      .prepare(
        `SELECT u.username, COUNT(*) as count
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         WHERE lcu.code_type = ?1
         GROUP BY u.user_id
         ORDER BY count DESC
         LIMIT ?2`
      )
      .bind(typeId, limit)
      .all<{ username: string; count: number }>();

    return result.results ?? [];
  }

  // ─── Диалог загрузки (upload_state) ───

  /**
   * Сохраняет или обновляет состояние диалога загрузки.
   */
  async setUploadState(
    userId: number,
    state: { step: string; codes: string; mime: string; type_id: string | null }
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO upload_state (user_id, step, codes, mime, type_id, created_dt)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(user_id) DO UPDATE SET
           step = ?2, codes = ?3, mime = ?4, type_id = ?5`
      )
      .bind(userId, state.step, state.codes, state.mime, state.type_id, now)
      .run();
  }

  /**
   * Получает состояние диалога загрузки.
   */
  async getUploadState(userId: number): Promise<UploadState | null> {
    const result = await this.db
      .prepare(`SELECT * FROM upload_state WHERE user_id = ?1`)
      .bind(userId)
      .first<UploadState>();

    return result ?? null;
  }

  /**
   * Удаляет состояние диалога загрузки.
   */
  async deleteUploadState(userId: number): Promise<void> {
    await this.db
      .prepare(`DELETE FROM upload_state WHERE user_id = ?1`)
      .bind(userId)
      .run();
  }
}
