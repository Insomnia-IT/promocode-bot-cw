import type { PendingRow, SummaryStatRow, TopClaimer, UserStatRow } from './types';

/**
 * Все запросы к базе данных D1.
 *
 * Инициализация схемы происходит при первом запросе к Worker
 * (создание таблиц, если ещё не созданы).
 */

/** SQL для создания схемы. code имеет type TEXT, log_code_usage.code_type TEXT. */
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "user" (user_id BIGINT PRIMARY KEY, username TEXT, name TEXT, created_dt TEXT NOT NULL, updated_dt TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS code (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, type TEXT NOT NULL, original_type TEXT DEFAULT '', created_by BIGINT REFERENCES "user"(user_id), create_dt TEXT NOT NULL, used_by BIGINT REFERENCES "user"(user_id), used_dt TEXT)`,
  'CREATE TABLE IF NOT EXISTS log_code_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT NOT NULL, code_id INTEGER NOT NULL REFERENCES code(id), code_type TEXT NOT NULL, claimed_dt TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_log_user_type ON log_code_usage(user_id, code_type)',
  `CREATE TABLE IF NOT EXISTS pending_code (code TEXT PRIMARY KEY, amount INTEGER NOT NULL, raw_value TEXT NOT NULL, is_percentage INTEGER NOT NULL DEFAULT 0, created_dt TEXT NOT NULL DEFAULT (datetime('now')))`,
  // ВАЖНО: D1Database.exec() разбивает запрос по переводам строк, поэтому
  // каждый стейтмент — в одну строку, иначе SQLite падает с "incomplete input".
  `CREATE TABLE IF NOT EXISTS log_event (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT, event_type TEXT NOT NULL, role TEXT DEFAULT '', detail TEXT DEFAULT '', result TEXT DEFAULT '', username TEXT DEFAULT '', created_dt TEXT NOT NULL)`,
];

/** SQL для дополнительных индексов (выполняются после таблиц, безопасны для повторения). */
const EXTRA_INDEX_STATEMENTS = [
  'CREATE INDEX IF NOT EXISTS idx_log_claimed_dt ON log_code_usage(claimed_dt)',
  'CREATE INDEX IF NOT EXISTS idx_log_event_created_dt ON log_event(created_dt)',
  'CREATE INDEX IF NOT EXISTS idx_log_event_type_result ON log_event(event_type, result)',
];

/** Оборачивает все операции с D1. */
export class Database {
  private db: D1Database;

  constructor(binding: D1Database) {
    this.db = binding;
  }

  /**
   * Инициализация схемы и начальных данных.
   * Безопасна для многократного вызова (IF NOT EXISTS).
   * Каждый стейтмент выполняется отдельно для совместимости с D1.
   */
  async init(): Promise<void> {
    for (const sql of SCHEMA_STATEMENTS) {
      await this.db.exec(sql);
    }
    for (const sql of EXTRA_INDEX_STATEMENTS) {
      await this.db.exec(sql);
    }
    try {
      await this.db.exec(`ALTER TABLE "user" ADD COLUMN role TEXT DEFAULT ''`);
    } catch {
      // колонка уже существует — игнорируем
    }
  }

  /**
   * Сохраняет или обновляет пользователя.
   *
   * @param role — опциональная роль. Если передана — сохраняется в БД.
   *   При конфликте новая роль заменяет старую (COALESCE защищает от перезаписи
   *   пустой строкой, если backfill уже установил реальную роль).
   */
  async upsertUser(userId: number, username: string, name: string, role?: string): Promise<void> {
    const now = new Date().toISOString();
    if (role !== undefined) {
      await this.db
        .prepare(
          `INSERT INTO "user" (user_id, username, name, role, created_dt, updated_dt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?5)
           ON CONFLICT(user_id) DO UPDATE SET
             username = ?2,
             name = ?3,
             role = COALESCE(NULLIF(?4, ''), role),
             updated_dt = ?5`
        )
        .bind(userId, username, name, role, now)
        .run();
    } else {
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
  }

  /**
   * Возвращает время последнего обработанного апдейта (MAX(created_dt) из
   * log_event) или null, если событий нет / таблица ещё не создана.
   * Используется в /health/telegram: успех новее last_error_date ⇒ доставка
   * восстановилась (факт, а не привязка ко времени).
   */
  async getLastEventDate(): Promise<string | null> {
    try {
      const result = await this.db
        .prepare('SELECT MAX(created_dt) AS last FROM log_event')
        .first<{ last: string | null }>();
      return result?.last ?? null;
    } catch {
      // Таблицы может ещё не быть (холодный изолят до db.init()).
      return null;
    }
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
   * Помечает свободный промокод как использованный и возвращает его.
   *
   * UPDATE с подзапросом WHERE (включая лимиты) выполняется атомарно — один
   * SQL-запрос вместо SELECT + UPDATE. INSERT в log_code_usage выполняется
   * отдельно (допускается eventual consistency для лога).
   *
   * Лимиты (totalLimit, typeLimit) встраиваются в подзапрос WHERE.
   * Если параметр undefined/null — соответствующая проверка пропускается.
   *
   * @param typeId — идентификатор типа скидки
   * @param userId — идентификатор пользователя
   * @param totalLimit — общий лимит пользователя (undefined = безлимит)
   * @param typeLimit — лимит на тип (undefined = безлимит)
   * @returns code и id выданного промокода, или null если свободных нет
   */
  async claimAndGetCode(
    typeId: string,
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
      .bind(userId, now, typeId, totalLimit ?? null, typeLimit ?? null)
      .first<{ code: string; id: number; amount: number; type: string }>();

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
   * Архивирует все неиспользованные промокоды указанных типов.
   * Используется командой /archive.
   *
   * @returns количество архивированных промокодов
   */
  async archiveFixedTypes(typeIds: string[]): Promise<number> {
    if (typeIds.length === 0) return 0;

    let total = 0;
    for (const typeId of typeIds) {
      const result = await this.db
        .prepare(
          `UPDATE code SET type = 'archived', original_type = type
           WHERE used_dt IS NULL AND type = ?1`
        )
        .bind(typeId)
        .run();
      total += result.meta.changes ?? 0;
    }

    return total;
  }

  // ============================================================================
  // Pending-загрузка (ticketscloud)
  // ============================================================================

  /**
   * Удаляет все записи из pending_code.
   */
  async clearPendingCodes(): Promise<void> {
    await this.db.exec('DELETE FROM pending_code');
  }

  /**
   * Вставляет массив PendingRow в pending_code батчами по 99.
   * Конфликты (duplicate code) игнорируются (INSERT OR IGNORE).
   */
  async insertPendingCodes(rows: PendingRow[]): Promise<void> {
    if (rows.length === 0) return;

    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO pending_code (code, amount, raw_value, is_percentage)
       VALUES (?1, ?2, ?3, ?4)`
    );

    const CHUNK_SIZE = 99;
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const batch = chunk.map((r) =>
        stmt.bind(r.code, r.amount, r.rawValue, r.isPercentage ? 1 : 0)
      );
      const results = await this.db.batch(batch);
      if (results.some((r) => !r.success)) {
        throw new Error('Batch insert failed — см. логи Cloudflare');
      }
    }
  }

  /**
   * Возвращает все записи из pending_code.
   */
  async getPendingCodes(): Promise<PendingRow[]> {
    const result = await this.db
      .prepare('SELECT code, amount, raw_value, is_percentage FROM pending_code')
      .all<{ code: string; amount: number; raw_value: string; is_percentage: number }>();

    return (result.results ?? []).map((r) => ({
      code: r.code,
      amount: r.amount,
      rawValue: r.raw_value,
      isPercentage: r.is_percentage === 1,
    }));
  }

  /**
   * Возвращает количество записей в pending_code.
   */
  async getPendingCount(): Promise<number> {
    const result = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM pending_code')
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Возвращает агрегированную информацию о pending-загрузке.
   *
   * @returns PendingMetadata или null если pending_code пуст
   */
  async getPendingMetadata(): Promise<import('./types').PendingMetadata | null> {
    const row = await this.db
      .prepare(
        `SELECT
           COUNT(*) as cnt,
           MIN(raw_value) as rvMin,
           MAX(raw_value) as rvMax,
           MIN(is_percentage) as minPct,
           MAX(is_percentage) as maxPct
         FROM pending_code`
      )
      .first<{
        cnt: number;
        rvMin: string | null;
        rvMax: string | null;
        minPct: number | null;
        maxPct: number | null;
      }>();

    if (!row || row.cnt === 0) return null;

    let rawValue: string | null = null;
    if (row.rvMin !== null && row.rvMin === row.rvMax) {
      rawValue = row.rvMin;
    }

    let category: 'percentage' | 'fixed' | null = null;
    if (row.minPct !== null && row.maxPct !== null) {
      if (row.minPct === 1 && row.maxPct === 1) category = 'percentage';
      else if (row.minPct === 0 && row.maxPct === 0) category = 'fixed';
    }

    return { count: row.cnt, rawValue, category };
  }

  /**
   * Подтверждает тип скидки для pending-набора:
   * 1. Копирует все записи из pending_code в code (с указанным typeId)
   * 2. Если isFixed — архивирует неиспользованные промокоды этого типа
   * 3. Удаляет все записи из pending_code
   *
   * @returns количество добавленных и архивированных промокодов
   */
  async confirmPendingCodes(
    typeId: string,
    userId: number,
    isFixed: boolean
  ): Promise<{ added: number; archived: number }> {
    const now = new Date().toISOString();
    const all: D1PreparedStatement[] = [];

    // 1. Обновляем amount и type у существующих кодов
    all.push(
      this.db
        .prepare(
          `UPDATE code SET amount = (SELECT amount FROM pending_code WHERE pending_code.code = code.code), type = ?1
           WHERE code IN (SELECT code FROM pending_code)`
        )
        .bind(typeId)
    );

    // 2. Вставляем новые коды (которых ещё нет в code)
    all.push(
      this.db
        .prepare(
          `INSERT INTO code (code, amount, type, created_by, create_dt)
           SELECT p.code, p.amount, ?1, ?2, ?3 FROM pending_code p
           WHERE NOT EXISTS (SELECT 1 FROM code c WHERE c.code = p.code)`
        )
        .bind(typeId, userId, now)
    );

    // 3. Архивация unused fixed-типов (если нужно)
    if (isFixed) {
      all.push(
        this.db
          .prepare(
            `UPDATE code SET type = 'archived', original_type = type
             WHERE used_dt IS NULL AND type = ?1
             AND code NOT IN (SELECT code FROM pending_code)`
          )
          .bind(typeId)
      );
    }

    // 4. Очистка pending
    all.push(this.db.prepare('DELETE FROM pending_code'));

    const results = await this.db.batch(all);
    if (results.some((r) => !r.success)) {
      throw new Error('confirmPendingCodes batch failed — см. логи Cloudflare');
    }

    const updated = results[0]?.meta?.changes ?? 0;
    const inserted = results[1]?.meta?.changes ?? 0;
    const added = updated + inserted;
    const archived = isFixed ? (results[2]?.meta?.changes ?? 0) : 0;

    return { added, archived };
  }

  /**
   * Статистика по пользователям: кто сколько промокодов каждого типа получил.
   * Используется в /stat.
   *
   * @returns массив строк с username, user_id, claim_count, code_type
   */
  async getClaimStats(): Promise<UserStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT u.username, u.user_id, COUNT(*) as claim_count, lcu.code_type as code_type
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         GROUP BY u.user_id, lcu.code_type
         ORDER BY claim_count DESC`
      )
      .all<UserStatRow>();

    return result.results ?? [];
  }

  /**
   * Сводная статистика: использовано / свободно по каждому типу (кроме archived).
   * Используется в /stat и /metrics.
   *
   * @returns массив строк с title, used, free
   */
  async getSummaryStats(): Promise<SummaryStatRow[]> {
    const result = await this.db
      .prepare(
        `SELECT
           c.type as title,
           SUM(CASE WHEN c.used_dt IS NOT NULL THEN 1 ELSE 0 END) as used,
           SUM(CASE WHEN c.used_dt IS NULL THEN 1 ELSE 0 END) as free
         FROM code c
         WHERE c.type != 'archived'
         GROUP BY c.type`
      )
      .all<SummaryStatRow>();

    return result.results ?? [];
  }

  /**
   * Топ-N пользователей по количеству полученных промокодов указанного типа.
   * Используется в /stat.
   *
   * @param typeId — идентификатор типа скидки
   * @param limit — максимальное количество записей
   * @returns массив { username, count }
   */
  async getTopUsers(typeId: string, limit: number): Promise<{ username: string; count: number }[]> {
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

  /**
   * Топ пользователей по общему количеству полученных промокодов.
   * Используется для /metrics в Telegram.
   */
  async getTopClaimers(limit = 5, typeId?: string): Promise<TopClaimer[]> {
    const typeWhere = typeId !== undefined ? 'AND lcu.code_type = ?2' : '';
    const bindings: (number | string)[] = [limit];
    if (typeId !== undefined) bindings.push(typeId);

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
   * Возвращает список typeId, по которым есть записи в log_code_usage (кроме archived).
   * Используется для определения активных типов скидок.
   *
   * @returns массив строк typeId
   */
  async getUsedTypeIds(): Promise<string[]> {
    const result = await this.db
      .prepare("SELECT DISTINCT code_type FROM log_code_usage WHERE code_type != 'archived'")
      .all<{ code_type: string }>();
    return (result.results ?? []).map((r) => r.code_type);
  }

  /**
   * Количество архивированных промокодов (type = 'archived').
   * Используется в /metrics.
   *
   * @returns количество архивированных промокодов
   */
  async getArchivedCount(): Promise<number> {
    const result = await this.db
      .prepare("SELECT COUNT(*) as cnt FROM code WHERE type = 'archived'")
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Общее количество успешных выдач за всё время.
   * Используется в /metrics.
   *
   * @returns общее количество записей в log_code_usage
   */
  async getTotalClaims(): Promise<number> {
    const result = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM log_code_usage')
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Количество уникальных пользователей, получавших промокоды за всё время.
   * Используется в /metrics.
   *
   * @returns количество уникальных user_id в log_code_usage
   */
  async getTotalUniqueUsers(): Promise<number> {
    const result = await this.db
      .prepare('SELECT COUNT(DISTINCT user_id) as cnt FROM log_code_usage')
      .first<{ cnt: number }>();
    return result?.cnt ?? 0;
  }

  /**
   * Общее количество успешных выдач за последние N часов.
   * Используется в /metrics.
   *
   * @param hours — количество часов (по умолчанию 24)
   * @returns количество выдач за указанный период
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

  /**
   * Записывает событие в лог (log_event).
   *
   * Неблокирующий вызов — предназначен для использования через ctx.waitUntil(),
   * не влияет на latency ответа пользователя.
   *
   * @param userId — Telegram user_id (null если неизвестен)
   * @param eventType — категория события (claim, auth, spam, system_error, file_upload, command)
   * @param role — роль пользователя (или пустая строка)
   * @param detail — специфика события (discount_type / auth_source / command / file_type)
   * @param result — исход (success / error / denied / not_found / limit_exceeded / no_codes)
   * @param username — Telegram username (для отображения в дашборде)
   * @param createdDt — явная дата (для миграции исторических данных из AE)
   */
  async insertEvent(
    userId: number | null,
    eventType: string,
    role: string,
    detail: string,
    result: string,
    username: string,
    createdDt?: string
  ): Promise<void> {
    const dt = createdDt ?? new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO log_event (user_id, event_type, role, detail, result, username, created_dt)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
      )
      .bind(userId ?? null, eventType, role, detail, result, username, dt)
      .run();
  }
}
