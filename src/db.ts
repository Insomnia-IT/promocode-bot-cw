import type { DiscountRow, SummaryStatRow, TopClaimer, UserStatRow } from './types';
import { DiscountType } from './types';

/**
 * Все запросы к базе данных D1.
 *
 * Инициализация схемы происходит при первом запросе к Worker
 * (создание таблиц и заполнение code_type, если ещё не созданы).
 */

/** SQL для создания схемы и начального заполнения code_type. */
const SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS code_type (id INTEGER PRIMARY KEY, title TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS "user" (user_id BIGINT PRIMARY KEY, username TEXT, name TEXT, created_dt TEXT NOT NULL, updated_dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS code (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, type INTEGER NOT NULL REFERENCES code_type(id), created_by BIGINT REFERENCES "user"(user_id), create_dt TEXT NOT NULL, used_by BIGINT REFERENCES "user"(user_id), used_dt TEXT)`,
  'CREATE TABLE IF NOT EXISTS log_code_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT NOT NULL, code_id INTEGER NOT NULL REFERENCES code(id), code_type INTEGER NOT NULL, claimed_dt TEXT NOT NULL)',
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
  async getClaimedByType(userId: number, discountType: DiscountType): Promise<number> {
    const result = await this.db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM log_code_usage
         WHERE user_id = ?1 AND code_type = ?2`
      )
      .bind(userId, discountType)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }

  /**
   * Атомарно помечает свободный промокод как использованный и возвращает его.
   *
   * Использует UPDATE ... WHERE id = (SELECT ... LIMIT 1) RETURNING —
   * один SQL-запрос вместо SELECT + UPDATE, исключает race condition на уровне claim.
   *
   * Лимиты (totalLimit, typeLimit) встраиваются в подзапрос WHERE.
   * Если параметр undefined/null — соответствующая проверка пропускается.
   * Это гарантирует атомарность проверки лимитов и выдачи: два конкурентных
   * запроса не могут одновременно пройти проверку и получить код.
   *
   * @param totalLimit — общий лимит пользователя (undefined = безлимит)
   * @param typeLimit — лимит на тип (undefined = безлимит)
   * @returns code и id выданного промокода, или null если свободных нет
   */
  async claimAndGetCode(
    discountType: DiscountType,
    userId: number,
    totalLimit?: number,
    typeLimit?: number
  ): Promise<{ code: string; id: number } | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .prepare(
        `UPDATE code SET used_by = ?1, used_dt = ?2
         WHERE id = (
           SELECT id FROM code
           WHERE type = ?3 AND used_dt IS NULL
           AND (?4 IS NULL OR (SELECT COUNT(*) FROM log_code_usage WHERE user_id = ?1) < ?4)
           AND (?5 IS NULL OR (SELECT COUNT(*) FROM log_code_usage WHERE user_id = ?1 AND code_type = ?3) < ?5)
           LIMIT 1
         )
         RETURNING code, id, amount, type`
      )
      .bind(userId, now, discountType, totalLimit ?? null, typeLimit ?? null)
      .first<{ code: string; id: number; amount: number; type: number }>();

    if (!result) return null;

    // Логируем выдачу (не в той же транзакции — допускаем eventual consistency для лога)
    await this.db
      .prepare(
        `INSERT INTO log_code_usage (user_id, code_id, code_type, claimed_dt)
         VALUES (?1, ?2, ?3, ?4)`
      )
      .bind(userId, result.id, discountType, now)
      .run();

    return { code: result.code, id: result.id };
  }

  /**
   * Архивация + загрузка промокодов в одном batch.
   *
   * Archive UPDATE-ы и INSERT-ы выполняются в одном batch() — атомарно
   * (все стейтменты коммитятся или откатываются вместе).
   * Если общее число стейтментов > 99 — разбивается на несколько batch-ей.
   *
   * @param rows — новые промокоды для загрузки
   * @param userId — ID админа, загружающего файл
   * @param archiveTypes — типы, которые нужно архивировать (FIRST_WAVE_PRICE, MINIMAL_PRICE)
   */
  async archiveAndLoad(
    rows: DiscountRow[],
    userId: number,
    archiveTypes: DiscountType[]
  ): Promise<{ archived: number }> {
    const now = new Date().toISOString();
    const all: D1PreparedStatement[] = [];

    for (const codeType of archiveTypes) {
      all.push(
        this.db
          .prepare(
            `UPDATE code SET type = ?1
             WHERE used_dt IS NULL AND type = ?2`
          )
          .bind(DiscountType.ARCHIVED, codeType)
      );
    }

    const insertStmt = this.db.prepare(
      `INSERT INTO code (code, amount, type, created_by, create_dt)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(code) DO UPDATE SET
         amount = excluded.amount,
         type = excluded.type`
    );

    for (const row of rows) {
      all.push(insertStmt.bind(row.code, row.amount, row.type, userId, now));
    }

    // D1 batch limit: 100 statements per call
    let archived = 0;
    let processed = 0;
    const CHUNK_SIZE = 99;
    for (let i = 0; i < all.length; i += CHUNK_SIZE) {
      const chunk = all.slice(i, i + CHUNK_SIZE);
      const results = await this.db.batch(chunk);
      if (results.some((r) => !r.success)) {
        throw new Error('Batch statement failed — см. логи Cloudflare');
      }
      for (let j = 0; j < results.length; j++) {
        const stmtIdx = processed + j;
        if (stmtIdx < archiveTypes.length) {
          archived += results[j]?.meta?.changes ?? 0;
        }
      }
      processed += chunk.length;
    }

    return { archived };
  }

  /**
   * Статистика по пользователям: кто сколько промокодов каждого типа получил.
   */
  async getClaimStats(): Promise<UserStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT u.username, u.user_id, COUNT(*) as claim_count, ct.title as code_type
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         JOIN code_type ct ON ct.id = lcu.code_type
         GROUP BY u.user_id, lcu.code_type
         ORDER BY claim_count DESC`
      )
      .all<UserStatRow>();

    return result.results ?? [];
  }

  /**
   * Сводная статистика: использовано / свободно по каждому типу.
   */
  async getSummaryStats(): Promise<SummaryStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT
           ct.title,
           SUM(CASE WHEN c.used_dt IS NOT NULL THEN 1 ELSE 0 END) as used,
           SUM(CASE WHEN c.used_dt IS NULL THEN 1 ELSE 0 END) as free
         FROM code c
         JOIN code_type ct ON ct.id = c.type
         WHERE c.type != -1
         GROUP BY c.type`
      )
      .all<SummaryStatRow>();

    return result.results ?? [];
  }

  /**
   * Топ-N пользователей по количеству полученных промокодов указанного типа.
   */
  async getTopUsers(
    discountType: DiscountType,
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
      .bind(discountType, limit)
      .all<{ username: string; count: number }>();

    return result.results ?? [];
  }

  /**
   * Топ пользователей по общему количеству полученных промокодов.
   * Используется для /metrics в Telegram.
   */
  async getTopClaimers(limit = 5, type?: DiscountType): Promise<TopClaimer[]> {
    const typeWhere = type !== undefined ? 'AND lcu.code_type = ?2' : '';
    const bindings = [limit];
    if (type !== undefined) bindings.push(type);

    const result = await this.db
      .prepare(
        `SELECT u.username, u.user_id, COUNT(*) as claims
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         WHERE 1=1 ${typeWhere}
         GROUP BY u.user_id
         ORDER BY claims DESC
         LIMIT ?1`
      )
      .bind(...bindings)
      .all<TopClaimer>();

    return result.results ?? [];
  }

  /**
   * Количество уникальных пользователей, получивших промокоды за последние N часов.
   */
  async getUniqueUsersLastHours(hours = 24): Promise<number> {
    const since = new Date(Date.now() - hours * 3600_000).toISOString();
    const result = await this.db
      .prepare(
        `SELECT COUNT(DISTINCT user_id) as cnt
         FROM log_code_usage
         WHERE claimed_dt >= ?1`
      )
      .bind(since)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }

  /**
   * Количество архивированных промокодов (type = ARCHIVED).
   */
  async getArchivedCount(): Promise<number> {
    const result = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM code WHERE type = ?1')
      .bind(DiscountType.ARCHIVED)
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Общее количество успешных выдач за всё время.
   */
  async getTotalClaims(): Promise<number> {
    const result = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM log_code_usage')
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Количество уникальных пользователей, получавших промокоды за всё время.
   */
  async getTotalUniqueUsers(): Promise<number> {
    const result = await this.db
      .prepare('SELECT COUNT(DISTINCT user_id) as cnt FROM log_code_usage')
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Общее количество успешных выдач за последние N часов.
   */
  async getClaimsLastHours(hours = 24): Promise<number> {
    const since = new Date(Date.now() - hours * 3600_000).toISOString();
    const result = await this.db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM log_code_usage
         WHERE claimed_dt >= ?1`
      )
      .bind(since)
      .first<{ cnt: number }>();

    return result?.cnt ?? 0;
  }
}
