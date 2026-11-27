import type { AppConfig } from './config';

/**
 * REST API для дашборда бизнес-метрик.
 *
 * Все данные из D1 (log_code_usage + log_event + code + user).
 * Analytics Engine полностью удалён.
 *
 * Эндпоинты (GET):
 *   /api/metrics/summary?period=7d               — сводка
 *   /api/metrics/timeseries?period=7d             — claims по дням/типам
 *   /api/metrics/users?limit=5&period=7d&type=    — топ пользователей
 *   /api/metrics/health                           — systemErrors, spamTriggers за 24ч
 *   /api/metrics/errors?grouped=1&period=7d       — сводка ошибок (группы + total)
 *   /api/metrics/errors?type=auth&result=error&limit=200&period=7d — лог с фильтром
 */
const ERROR_CONDITIONS = `(
  (event_type = 'auth' AND result IN ('error', 'not_found', 'denied', 'no_username'))
  OR (event_type = 'claim' AND result IN ('no_codes', 'limit_exceeded'))
  OR (event_type = 'system_error' AND result = 'error')
)`;

export class MetricsApi {
  private config: AppConfig;
  private db: D1Database;

  constructor(config: AppConfig, db: D1Database) {
    this.config = config;
    this.db = db;
  }

  /**
   * Обрабатывает входящий HTTP-запрос к API дашборда.
   */
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/api/metrics/summary') {
        return await this.summary(url.searchParams.get('period') ?? '7d');
      }
      if (path === '/api/metrics/timeseries') {
        return await this.timeseries(url.searchParams.get('period') ?? '7d');
      }
      if (path === '/api/metrics/users') {
        const limit = Number(url.searchParams.get('limit')) || 5;
        const type = url.searchParams.get('type') ?? '';
        return await this.users(limit, url.searchParams.get('period') ?? '7d', type);
      }
      if (path === '/api/metrics/health') {
        return await this.health();
      }
      if (path === '/api/metrics/errors') {
        const period = url.searchParams.get('period') ?? '7d';
        if (url.searchParams.get('grouped') === '1') {
          return await this.errorsGrouped(period);
        }
        const limit = Number(url.searchParams.get('limit')) || 50;
        const type = url.searchParams.get('type') ?? '';
        const result = url.searchParams.get('result') ?? '';
        const detail = url.searchParams.get('detail') ?? '';
        return await this.errorsFlat(limit, period, type, result, detail);
      }
      return this.json(404, { error: 'Not found' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return this.json(500, { error: msg });
    }
  }

  private async queryD1(sql: string, ...bindings: unknown[]): Promise<Record<string, unknown>[]> {
    try {
      // bind() возвращает НОВЫЙ statement, а не мутирует текущий —
      // результат обязательно нужно присвоить, иначе параметры не свяжутся.
      const stmt =
        bindings.length > 0 ? this.db.prepare(sql).bind(...bindings) : this.db.prepare(sql);
      const result = await stmt.all();
      return (result.results ?? []) as Record<string, unknown>[];
    } catch (e) {
      const truncated = sql.length > 200 ? `${sql.slice(0, 200)}...` : sql;
      console.error(
        JSON.stringify({
          event: 'd1_query_error',
          sql: truncated,
          error: e instanceof Error ? e.message : String(e),
        })
      );
      return [];
    }
  }

  private timeLowerBound(period: string): string {
    switch (period) {
      case '24h':
        return "datetime('now', '-24 hours')";
      case '7d':
        return "datetime('now', '-7 days')";
      case '30d':
        return "datetime('now', '-30 days')";
      case 'all':
        return "datetime('now', '-1000 years')";
      default:
        return "datetime('now', '-7 days')";
    }
  }

  private async summary(period: string): Promise<Response> {
    const lower = this.timeLowerBound(period);

    const [
      periodRows,
      allTimeRows,
      periodRoleRows,
      allTimeRoleRows,
      codesRows,
      codesTotalRows,
      archivedRows,
      uniquePeriodRows,
      uniqueAllTimeRows,
    ] = await Promise.all([
      this.queryD1(
        `SELECT code_type AS type, COUNT(*) AS cnt,
                COUNT(DISTINCT user_id) AS unique_users
         FROM log_code_usage
         WHERE claimed_dt >= ${lower}
         GROUP BY code_type`
      ),
      this.queryD1(
        `SELECT code_type AS type, COUNT(*) AS cnt,
                COUNT(DISTINCT user_id) AS unique_users
         FROM log_code_usage
         GROUP BY code_type`
      ),
      this.queryD1(
        `SELECT u.role, COUNT(DISTINCT lcu.user_id) AS cnt
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         WHERE lcu.claimed_dt >= ${lower}
           AND u.role IS NOT NULL AND u.role != ''
         GROUP BY u.role`
      ),
      this.queryD1(
        `SELECT u.role, COUNT(DISTINCT lcu.user_id) AS cnt
         FROM log_code_usage lcu
         JOIN "user" u ON u.user_id = lcu.user_id
         WHERE u.role IS NOT NULL AND u.role != ''
         GROUP BY u.role`
      ),
      this.queryD1(
        `SELECT c.type AS key, COUNT(*) AS cnt
         FROM code c
         WHERE c.used_dt IS NULL AND c.type != 'archived'
         GROUP BY c.type`
      ),
      this.queryD1(
        `SELECT c.type AS key, COUNT(*) AS cnt
         FROM code c
         WHERE c.type != 'archived'
         GROUP BY c.type`
      ),
      this.queryD1(
        `SELECT COALESCE(original_type, 'unknown') AS key, COUNT(*) AS cnt
         FROM code WHERE type = 'archived'
         GROUP BY key`
      ),
      this.queryD1(
        `SELECT COUNT(DISTINCT user_id) AS cnt
         FROM log_code_usage
         WHERE claimed_dt >= ${lower}`
      ),
      this.queryD1(
        `SELECT COUNT(DISTINCT user_id) AS cnt
         FROM log_code_usage`
      ),
    ]);

    let totalClaims = 0;
    const claimsByType: Record<string, number> = {};
    const typeSet = new Set<string>();
    for (const r of periodRows) {
      const t = String(r.type ?? '');
      const cnt = Number(r.cnt ?? 0);
      claimsByType[t] = cnt;
      totalClaims += cnt;
      typeSet.add(t);
    }

    let totalClaimsAllTime = 0;
    const claimsByTypeAllTime: Record<string, number> = {};
    for (const r of allTimeRows) {
      const t = String(r.type ?? '');
      const cnt = Number(r.cnt ?? 0);
      claimsByTypeAllTime[t] = cnt;
      totalClaimsAllTime += cnt;
      typeSet.add(t);
    }

    const uniqueUsersByRole: Record<string, number> = {};
    for (const r of periodRoleRows) {
      uniqueUsersByRole[String(r.role ?? '')] = Number(r.cnt ?? 0);
    }
    const uniqueUsersByRoleAllTime: Record<string, number> = {};
    for (const r of allTimeRoleRows) {
      uniqueUsersByRoleAllTime[String(r.role ?? '')] = Number(r.cnt ?? 0);
    }

    let codesRemainingTotal = 0;
    const codesRemainingByType: Record<string, number> = {};
    for (const r of codesRows) {
      const key = String(r.key ?? '');
      const cnt = Number(r.cnt ?? 0);
      codesRemainingByType[key] = cnt;
      codesRemainingTotal += cnt;
      typeSet.add(key);
    }

    let codesTotalAll = 0;
    const codesTotalByType: Record<string, number> = {};
    for (const r of codesTotalRows) {
      const key = String(r.key ?? '');
      const cnt = Number(r.cnt ?? 0);
      codesTotalByType[key] = cnt;
      codesTotalAll += cnt;
    }

    let archived = 0;
    const archivedByType: Record<string, number> = {};
    for (const r of archivedRows) {
      const key = String(r.key ?? 'unknown');
      const cnt = Number(r.cnt ?? 0);
      archivedByType[key] = cnt;
      archived += cnt;
    }

    const availableTypes = this.config.discountTypes
      .map((dt) => dt.id)
      .filter((id) => typeSet.has(id));

    const typeLabels: Record<string, string> = {};
    for (const dt of this.config.discountTypes) {
      typeLabels[dt.id] = dt.discountName;
    }

    const uniqueUsers = Number(
      (uniquePeriodRows[0] as Record<string, number> | undefined)?.cnt ?? 0
    );
    const uniqueUsersAllTime = Number(
      (uniqueAllTimeRows[0] as Record<string, number> | undefined)?.cnt ?? 0
    );

    const fixedTypes = this.config.discountTypes
      .filter((dt) => dt.category === 'fixed')
      .map((dt) => dt.id);

    return this.json(200, {
      period,
      totalClaims,
      uniqueUsers,
      claimsByType,
      totalClaimsAllTime,
      uniqueUsersAllTime,
      claimsByTypeAllTime,
      uniqueUsersByRole,
      uniqueUsersByRoleAllTime,
      codesRemaining: { total: codesRemainingTotal, byType: codesRemainingByType },
      codesTotal: { total: codesTotalAll, byType: codesTotalByType },
      archived,
      archived_by_type: archivedByType,
      availableTypes,
      typeLabels,
      fixedTypes,
    });
  }

  private async timeseries(period: string): Promise<Response> {
    const lower = this.timeLowerBound(period);
    const granularity = period === '24h' ? 'hour' : 'day';
    const dateExpr =
      granularity === 'hour'
        ? "strftime('%Y-%m-%d %H:00:00', claimed_dt)"
        : "strftime('%Y-%m-%d', claimed_dt)";

    const rows = await this.queryD1(
      `SELECT ${dateExpr} AS day, code_type AS discount_type, COUNT(*) AS cnt
       FROM log_code_usage
       WHERE claimed_dt >= ${lower}
       GROUP BY day, discount_type
       ORDER BY day ASC`
    );

    const allTypes = new Set<string>();
    for (const row of rows) {
      const type = String(row.discount_type ?? '');
      if (type) allTypes.add(type);
    }
    const types = this.config.discountTypes.map((dt) => dt.id).filter((id) => allTypes.has(id));

    const bySlot = new Map<string, Record<string, number>>();
    const slotLabels = new Map<string, string>();
    for (const row of rows) {
      const raw = String(row.day ?? '');
      if (!raw) continue;

      let key: string;
      let label: string;
      if (granularity === 'hour') {
        key = raw.substring(0, 13);
        label = raw.substring(11, 16);
      } else {
        key = raw.substring(0, 10);
        label = key;
      }

      if (!bySlot.has(key)) {
        bySlot.set(key, {});
      }
      const entry = bySlot.get(key) as Record<string, number>;
      const type = String(row.discount_type ?? '');
      const cnt = Number(row.cnt ?? 0);
      entry[type] = (entry[type] ?? 0) + cnt;
      slotLabels.set(key, label);
    }

    const points = Array.from(bySlot.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, values]) => ({
        date,
        label: slotLabels.get(date) ?? date,
        ...values,
      }));

    return this.json(200, { types, points, granularity });
  }

  private async users(limit: number, period: string, typeFilter: string): Promise<Response> {
    const lower = this.timeLowerBound(period);
    const safeLimit = Math.min(limit, 50);
    const typeNames = this.config.discountTypes.map((dt) => dt.id);

    // Один запрос на всё: user_id, username, code_type, count
    const allRows = await this.queryD1(
      `SELECT lcu.user_id, u.username, lcu.code_type, COUNT(*) AS cnt
       FROM log_code_usage lcu
       LEFT JOIN "user" u ON u.user_id = lcu.user_id
       WHERE lcu.claimed_dt >= ${lower}
       GROUP BY lcu.user_id, lcu.code_type`
    );

    const allTimeRows = await this.queryD1(
      `SELECT lcu.user_id, lcu.code_type, COUNT(*) AS cnt
       FROM log_code_usage lcu
       GROUP BY lcu.user_id, lcu.code_type`
    );

    // Собираем по user_id: общие claims и по типам
    const userTotals = new Map<number, number>();
    const userByType = new Map<number, Map<string, number>>();
    const userNames = new Map<number, string>();

    for (const r of allRows) {
      const uid = Number(r.user_id ?? 0);
      if (!uid) continue;
      const type = String(r.code_type ?? '');
      const cnt = Number(r.cnt ?? 0);
      userTotals.set(uid, (userTotals.get(uid) ?? 0) + cnt);
      if (!userByType.has(uid)) userByType.set(uid, new Map());
      (userByType.get(uid) as Map<string, number>).set(type, cnt);
      if (!userNames.has(uid)) {
        userNames.set(uid, String(r.username ?? uid));
      }
    }

    const uniqueUsers = userTotals.size;

    // All-time totals per type per user
    const allTimeUserType = new Map<string, number>();
    for (const r of allTimeRows) {
      const uid = Number(r.user_id ?? 0);
      if (!uid) continue;
      const key = `${uid}:${String(r.code_type ?? '')}`;
      allTimeUserType.set(key, Number(r.cnt ?? 0));
    }

    // Сортируем и берём топ
    let topEntries = Array.from(userTotals.entries());
    if (typeFilter) {
      topEntries = topEntries.filter(([uid]) => userByType.get(uid)?.has(typeFilter));
    }
    topEntries = topEntries.sort((a, b) => b[1] - a[1]).slice(0, safeLimit);

    const top = topEntries.map(([uid, claims], idx) => {
      const typeMap = userByType.get(uid);
      let topType = '';
      let topVal = 0;
      if (typeMap) {
        for (const [t, c] of typeMap) {
          if (typeFilter && t !== typeFilter) continue;
          if (c > topVal) {
            topVal = c;
            topType = t;
          }
        }
      }
      return {
        user_id: uid,
        username: userNames.get(uid) ?? String(uid),
        claims,
        topType,
        rank: idx + 1,
        claimsAllTime: 0, // вычисляется ниже
      };
    });

    // Добавляем all-time claims
    for (const entry of top) {
      let allTime = 0;
      const typeMap = userByType.get(entry.user_id);
      if (typeMap) {
        for (const t of typeMap.keys()) {
          allTime += allTimeUserType.get(`${entry.user_id}:${t}`) ?? 0;
        }
      }
      entry.claimsAllTime = allTime;
    }

    // By-type breakdown
    const byType: Record<
      string,
      { userId: number; username: string; claims: number; claimsAllTime: number }[]
    > = {};
    for (const tn of typeNames) {
      const leaders: { userId: number; username: string; claims: number; claimsAllTime: number }[] =
        [];
      for (const [uid, typeMap] of userByType) {
        if (typeMap.has(tn)) {
          leaders.push({
            userId: uid,
            username: userNames.get(uid) ?? String(uid),
            claims: typeMap.get(tn) ?? 0,
            claimsAllTime: allTimeUserType.get(`${uid}:${tn}`) ?? 0,
          });
        }
      }
      byType[tn] = leaders.sort((a, b) => b.claims - a.claims).slice(0, 10);
    }

    return this.json(200, {
      period,
      total_users: uniqueUsers,
      top,
      by_type: byType,
    });
  }

  private errorsWhereClause(period: string): string {
    const lower = this.timeLowerBound(period);
    return `${ERROR_CONDITIONS}
    AND created_dt >= ${lower}`;
  }

  private async errorsGrouped(period: string): Promise<Response> {
    const rows = await this.queryD1(
      `SELECT
         event_type,
         detail,
         result,
         COUNT(*) AS cnt,
         MAX(created_dt) AS last_seen,
         MIN(created_dt) AS first_seen
       FROM log_event
       WHERE ${this.errorsWhereClause(period)}
       GROUP BY event_type, detail, result
       ORDER BY last_seen DESC`
    );

    const groups = rows.map((r) => ({
      event_type: r.event_type,
      detail: r.detail,
      result: r.result,
      count: Number(r.cnt ?? 0),
      last_seen: r.last_seen,
      first_seen: r.first_seen,
    }));
    const total = groups.reduce((s, g) => s + g.count, 0);
    return this.json(200, { groups, total });
  }

  private async errorsFlat(
    limit: number,
    period: string,
    type: string,
    result: string,
    detail: string
  ): Promise<Response> {
    const safeLimit = Math.min(limit, 200);

    const conditions: string[] = [ERROR_CONDITIONS];
    conditions.push(`created_dt >= ${this.timeLowerBound(period)}`);
    const bindings: unknown[] = [];

    if (type) {
      conditions.push('event_type = ?');
      bindings.push(type);
    }
    if (result) {
      conditions.push('result = ?');
      bindings.push(result);
    }
    if (detail) {
      conditions.push('detail = ?');
      bindings.push(detail);
    }

    const sql = `SELECT created_dt AS timestamp, event_type, role, detail, result,
      user_id, username
      FROM log_event
      WHERE ${conditions.join(' AND ')}
      ORDER BY created_dt DESC
      LIMIT ?`;
    bindings.push(safeLimit);

    const rows = await this.queryD1(sql, ...bindings);

    const errors = rows.map((r) => ({
      timestamp: r.timestamp,
      event_type: r.event_type,
      role: r.role,
      detail: r.detail,
      result: r.result,
      username: r.username ?? '',
      user_id: r.user_id ?? 0,
    }));

    return this.json(200, { errors });
  }

  private async health(): Promise<Response> {
    const [errors, spam] = await Promise.all([
      this.queryD1(
        `SELECT COUNT(*) AS cnt
         FROM log_event
         WHERE result = 'error'
           AND created_dt >= datetime('now', '-24 hours')`
      ),
      this.queryD1(
        `SELECT COUNT(*) AS cnt
         FROM log_event
         WHERE event_type = 'spam'
           AND created_dt >= datetime('now', '-24 hours')`
      ),
    ]);

    return this.json(200, {
      systemErrors: Number((errors[0] as Record<string, number> | undefined)?.cnt ?? 0),
      spamTriggers: Number((spam[0] as Record<string, number> | undefined)?.cnt ?? 0),
    });
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
