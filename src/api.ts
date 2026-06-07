import type { AppConfig } from './config';
import type { MetricsService } from './metrics';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * REST API для дашборда бизнес-метрик.
 *
 * Эндпоинты (GET):
 *   /api/metrics/summary?period=7d               — сводка
 *   /api/metrics/timeseries?period=7d             — claims по дням/типам
 *   /api/metrics/users?limit=5&period=7d&type=    — топ пользователей
 *   /api/metrics/health                           — systemErrors, spamTriggers за 24ч
 *   /api/metrics/errors?grouped=1&period=7d       — сводка ошибок (группы + total)
 *   /api/metrics/errors?type=auth&result=error&limit=200&period=7d — лог с фильтром
 *
 * Число типов промокодов не хардкожено — summary и users подстраиваются
 * динамически под то, что есть в config.discountTypes, AE и D1.
 */
export class MetricsApi {
  private config: AppConfig;
  private metrics: MetricsService;
  private db: D1Database;
  private allowedTypeIds: Set<string>;

  constructor(config: AppConfig, metrics: MetricsService, db: D1Database) {
    this.config = config;
    this.metrics = metrics;
    this.db = db;
    this.allowedTypeIds = new Set(config.discountTypes.map((dt) => dt.id));
  }

  /**
   * Обрабатывает входящий HTTP-запрос к API дашборда.
   *
   * Эндпоинты (GET):
   *   /api/metrics/summary?period=7d
   *     — сводка: totalClaims, uniqueUsers, claimsByType, codesRemaining, archived
   *     @query period — '24h' | '7d' (default) | '30d' | 'all'
   *
   *   /api/metrics/timeseries?period=7d
   *     — claims по дням (24h — по часам) и типам скидок
   *     @query period — '24h' | '7d' (default) | '30d' | 'all'
   *     @returns { types, points[], granularity: 'day'|'hour' }
   *
   *   /api/metrics/users?limit=5&period=7d&type=
   *     — топ пользователей по claims; per-type breakdown
   *     @query limit — макс. количество (default 5, max 50)
   *     @query period — '24h' | '7d' (default) | '30d' | 'all'
   *     @query type — фильтр по типу (percent20 | first_wave_price | minimal_price)
   *
   *   /api/metrics/health
   *     — systemErrors, spamTriggers за 24ч
   *
   * @param request — входящий HTTP-запрос
   * @returns Response с JSON-телом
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

  private async queryAnalytics(sql: string): Promise<unknown[]> {
    const { cfAccountId, cfAnalyticsToken } = this.config;
    if (!cfAccountId || !cfAnalyticsToken) {
      return [];
    }

    const url = `${CF_API_BASE}/accounts/${cfAccountId}/analytics_engine/sql`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfAnalyticsToken}`,
        'Content-Type': 'text/plain',
      },
      body: sql,
    });

    if (!res.ok) {
      console.error(JSON.stringify({ event: 'analytics_query_error', status: res.status }));
      return [];
    }

    const data = (await res.json()) as { data: unknown[] };
    return data.data ?? [];
  }

  private async queryD1(sql: string): Promise<Record<string, unknown>[]> {
    try {
      const stmt = this.db.prepare(sql);
      const result = await stmt.all();
      return (result.results ?? []) as Record<string, unknown>[];
    } catch {
      return [];
    }
  }

  private timeLowerBound(period: string): string {
    switch (period) {
      case '24h':
        return "NOW() - INTERVAL '24' HOUR";
      case '7d':
        return "NOW() - INTERVAL '7' DAY";
      case '30d':
        return "NOW() - INTERVAL '30' DAY";
      case 'all':
        return "NOW() - INTERVAL '1000' YEAR";
      default:
        return "NOW() - INTERVAL '7' DAY";
    }
  }

  private timeseriesStepInterval(period: string): string {
    switch (period) {
      case '24h':
        return "INTERVAL '1' HOUR";
      default:
        return "INTERVAL '1' DAY";
    }
  }

  private async summary(period: string): Promise<Response> {
    const lower = this.timeLowerBound(period);

    const [
      claimsResult,
      usersResult,
      typeResult,
      roleResult,
      claimsAllResult,
      usersAllResult,
      typeAllResult,
      roleAllResult,
    ] = await Promise.all([
      this.queryAnalytics(`
        SELECT
          SUM(_sample_interval) AS total,
          SUM(_sample_interval * double1) AS total_claims
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= ${lower}
      `),
      this.queryAnalytics(`
        SELECT COUNT(DISTINCT index1) AS unique_users
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND timestamp >= ${lower}
      `),
      this.queryAnalytics(`
        SELECT blob3 AS type, SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= ${lower}
        GROUP BY type
      `),
      this.queryAnalytics(`
        SELECT blob2 AS role, COUNT(DISTINCT index1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= ${lower}
        GROUP BY blob2
      `),
      // All-time (без фильтра по времени — вся история)
      this.queryAnalytics(`
        SELECT
          SUM(_sample_interval) AS total,
          SUM(_sample_interval * double1) AS total_claims
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
      `),
      this.queryAnalytics(`
        SELECT COUNT(DISTINCT index1) AS unique_users
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
      `),
      this.queryAnalytics(`
        SELECT blob3 AS type, SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
        GROUP BY type
      `),
      this.queryAnalytics(`
        SELECT blob2 AS role, COUNT(DISTINCT index1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
        GROUP BY blob2
      `),
    ]);

    const total = (claimsResult[0] as Record<string, number> | undefined)?.total_claims ?? 0;
    const uniqueUsers = (usersResult[0] as Record<string, number> | undefined)?.unique_users ?? 0;

    const totalAllTime = Math.round(
      (claimsAllResult[0] as Record<string, number> | undefined)?.total_claims ?? 0
    );
    const uniqueUsersAllTime = Math.round(
      (usersAllResult[0] as Record<string, number> | undefined)?.unique_users ?? 0
    );

    const claimsByType: Record<string, number> = {};
    const claimsByTypeAllTime: Record<string, number> = {};
    const typeSet = new Set<string>();
    for (const r of typeResult as Record<string, unknown>[]) {
      const t = String(r.type ?? '');
      const cnt = Math.round(Number(r.cnt ?? 0));
      claimsByType[t] = cnt;
      typeSet.add(t);
    }
    for (const r of typeAllResult as Record<string, unknown>[]) {
      const t = String(r.type ?? '');
      const cnt = Math.round(Number(r.cnt ?? 0));
      claimsByTypeAllTime[t] = cnt;
      typeSet.add(t);
    }

    const uniqueUsersByRole: Record<string, number> = {};
    for (const r of roleResult as Record<string, unknown>[]) {
      uniqueUsersByRole[String(r.role ?? '')] = Math.round(Number(r.cnt ?? 0));
    }
    const uniqueUsersByRoleAllTime: Record<string, number> = {};
    for (const r of roleAllResult as Record<string, unknown>[]) {
      uniqueUsersByRoleAllTime[String(r.role ?? '')] = Math.round(Number(r.cnt ?? 0));
    }

    // Коды remaining из D1
    const [codesRows, codesTotalRows, archivedRows] = await Promise.all([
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
    ]);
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

    const fixedTypes = this.config.discountTypes
      .filter((dt) => dt.category === 'fixed')
      .map((dt) => dt.id);

    return this.json(200, {
      period,
      totalClaims: Math.round(total),
      uniqueUsers: Math.round(uniqueUsers),
      claimsByType,
      totalClaimsAllTime: totalAllTime,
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
    const stepInterval = this.timeseriesStepInterval(period);
    const granularity = period === '24h' ? 'hour' : 'day';

    const rows = await this.queryAnalytics(`
      SELECT
        toStartOfInterval(timestamp, ${stepInterval}) AS day,
        blob3 AS discount_type,
        SUM(_sample_interval * double1) AS cnt
      FROM ${this.config.analyticsDataset}
      WHERE blob1 = 'claim'
        AND blob4 = 'success'
        AND timestamp >= ${lower}
      GROUP BY day, discount_type
      ORDER BY day ASC
    `);

    // Собираем все типы, встречающиеся в данных
    const allTypes = new Set<string>();
    for (const row of rows as Record<string, unknown>[]) {
      const type = String(row.discount_type ?? '');
      if (type) allTypes.add(type);
    }
    const types = this.config.discountTypes.map((dt) => dt.id).filter((id) => allTypes.has(id));

    // Группируем по временным слотам (час / день)
    const bySlot = new Map<string, Record<string, number>>();
    const slotLabels = new Map<string, string>();
    for (const row of rows as Record<string, unknown>[]) {
      const raw = String(row.day ?? '');
      if (!raw) continue;

      let key: string;
      let label: string;
      if (granularity === 'hour') {
        key = raw.substring(0, 13); // "2026-06-04 10"
        label = raw.substring(11, 16); // "10:00" — только часы
      } else {
        key = raw.substring(0, 10); // "2026-06-04"
        label = key;
      }

      if (!bySlot.has(key)) {
        bySlot.set(key, {});
      }
      const entry = bySlot.get(key) as Record<string, number>;
      const type = String(row.discount_type ?? '');
      const cnt = Math.round(Number(row.cnt ?? 0));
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
    const safeType = this.allowedTypeIds.has(typeFilter) ? typeFilter : '';
    const lower = this.timeLowerBound(period);
    const typeNames = this.config.discountTypes.map((dt) => dt.id);

    const [uniqueResult, topResult, typeResult, topAllResult, typeAllResult, usernameRows] =
      await Promise.all([
        this.queryAnalytics(`
        SELECT COUNT(DISTINCT index1) AS unique_users
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND timestamp >= ${lower}
      `),
        this.queryAnalytics(`
        SELECT index1 AS f1, blob5 AS f2, SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= ${lower}
        GROUP BY f1, f2
        ORDER BY cnt DESC
      `),
        this.queryAnalytics(`
        SELECT index1 AS f1, blob5 AS f2, blob3 AS type,
          SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= ${lower}
        GROUP BY f1, f2, type
      `),
        this.queryAnalytics(`
        SELECT index1 AS f1, blob5 AS f2, SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
        GROUP BY f1, f2
        ORDER BY cnt DESC
      `),
        this.queryAnalytics(`
        SELECT index1 AS f1, blob5 AS f2, blob3 AS type,
          SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
        GROUP BY f1, f2, type
      `),
        this.queryD1(`SELECT user_id, username FROM "user"`),
      ]);

    const usernames = new Map<number, string>();
    for (const r of usernameRows) {
      const uid = Number(r.user_id ?? 0);
      const un = String(r.username ?? '');
      if (uid) usernames.set(uid, un || String(uid));
    }

    /**
     * TODO: Temporary — remove after broken-period AE records (index1 ↔ blob5 swap, 2026-06-07) are gone.
     * After cleanup, revert to `SELECT index1 AS user_id` and drop this helper.
     */
    function uid(f1: unknown, f2: unknown): number {
      const a = Number(f1);
      const b = Number(f2);
      return isNaN(a) ? b : isNaN(b) ? a : a;
    }

    const uidClaims = new Map<number, number>();
    for (const r of topResult as Record<string, unknown>[]) {
      const id = uid(r.f1, r.f2);
      if (isNaN(id)) continue;
      const cnt = Math.round(Number(r.cnt ?? 0));
      uidClaims.set(id, (uidClaims.get(id) ?? 0) + cnt);
    }

    const uidTypeClaims = new Map<number, Map<string, number>>();
    for (const r of typeResult as Record<string, unknown>[]) {
      const id = uid(r.f1, r.f2);
      if (isNaN(id)) continue;
      const type = String(r.type ?? '');
      const cnt = Math.round(Number(r.cnt ?? 0));
      if (!uidTypeClaims.has(id)) uidTypeClaims.set(id, new Map());
      const tm = uidTypeClaims.get(id) as Map<string, number>;
      tm.set(type, (tm.get(type) ?? 0) + cnt);
    }

    const uidClaimsAll = new Map<number, number>();
    for (const r of topAllResult as Record<string, unknown>[]) {
      const id = uid(r.f1, r.f2);
      if (isNaN(id)) continue;
      const cnt = Math.round(Number(r.cnt ?? 0));
      uidClaimsAll.set(id, (uidClaimsAll.get(id) ?? 0) + cnt);
    }

    const uidTypeAll = new Map<string, number>();
    for (const r of typeAllResult as Record<string, unknown>[]) {
      const id = uid(r.f1, r.f2);
      if (isNaN(id)) continue;
      const key = `${id}:${String(r.type ?? '')}`;
      uidTypeAll.set(key, (uidTypeAll.get(key) ?? 0) + Math.round(Number(r.cnt ?? 0)));
    }

    let topEntries = Array.from(uidClaims.entries());
    if (safeType) {
      topEntries = topEntries.filter(([uid]) => uidTypeClaims.get(uid)?.has(safeType));
    }
    topEntries = topEntries.slice(0, Math.min(limit, 50));

    const top = topEntries.map(([uid, claims], idx) => {
      const typeMap = uidTypeClaims.get(uid);
      let topType = '';
      let topVal = 0;
      if (typeMap) {
        for (const [t, c] of typeMap) {
          if (safeType && t !== safeType) continue;
          if (c > topVal) {
            topVal = c;
            topType = t;
          }
        }
      }
      return {
        user_id: uid,
        username: usernames.get(uid) ?? String(uid),
        claims,
        topType,
        rank: idx + 1,
        claimsAllTime: uidClaimsAll.get(uid) ?? 0,
      };
    });

    const byType: Record<
      string,
      { userId: number; username: string; claims: number; claimsAllTime: number }[]
    > = {};
    for (const tn of typeNames) {
      const leaders: { userId: number; username: string; claims: number; claimsAllTime: number }[] =
        [];
      for (const [uid, typeMap] of uidTypeClaims) {
        if (typeMap.has(tn)) {
          leaders.push({
            userId: uid,
            username: usernames.get(uid) ?? String(uid),
            claims: typeMap.get(tn) ?? 0,
            claimsAllTime: uidTypeAll.get(`${uid}:${tn}`) ?? 0,
          });
        }
      }
      byType[tn] = leaders.sort((a, b) => b.claims - a.claims).slice(0, 10);
    }

    return this.json(200, {
      period,
      total_users: Math.round(
        Number((uniqueResult[0] as Record<string, number> | undefined)?.unique_users ?? 0)
      ),
      top,
      by_type: byType,
    });
  }

  /**
   * WHERE-условие для выборки ошибок (auth, claim, system_error).
   * Используется в errorsGrouped и errorsFlat.
   */
  private errorsWhereClause(period: string): string {
    const lower = this.timeLowerBound(period);
    return `(
      (blob1 = 'auth' AND blob4 IN ('error', 'not_found', 'denied', 'no_username'))
      OR (blob1 = 'claim' AND blob4 IN ('no_codes', 'limit_exceeded'))
      OR (blob1 = 'system_error' AND blob4 = 'error')
    )
    AND timestamp >= ${lower}`;
  }

  /**
   * Группировка ошибок по (event_type, detail, result) — сводка.
   *
   * Возвращает groups — массив с count, first_seen, last_seen,
   * и total — сумма всех count.
   * Без LIMIT: максимум ~10 групп.
   *
   * @param period — '24h' | '7d' | '30d' | 'all'
   */
  private async errorsGrouped(period: string): Promise<Response> {
    const rows = await this.queryAnalytics(`
      SELECT
        blob1 AS event_type,
        blob3 AS detail,
        blob4 AS result,
        SUM(_sample_interval) AS cnt,
        MAX(timestamp) AS last_seen,
        MIN(timestamp) AS first_seen
      FROM ${this.config.analyticsDataset}
      WHERE ${this.errorsWhereClause(period)}
      GROUP BY event_type, detail, result
      ORDER BY last_seen DESC
    `);

    const groups = (rows as Record<string, unknown>[]).map((r) => ({
      event_type: r.event_type,
      detail: r.detail,
      result: r.result,
      count: Math.round(Number(r.cnt ?? 0)),
      last_seen: r.last_seen,
      first_seen: r.first_seen,
    }));
    const total = groups.reduce((s, g) => s + g.count, 0);
    return this.json(200, { groups, total });
  }

  /**
   * Плоский лог ошибок с опциональными фильтрами по type, result, detail.
   *
   * @param limit — макс. строк (max 200)
   * @param period — '24h' | '7d' | '30d' | 'all'
   * @param type — фильтр по event_type (auth / claim / system_error)
   * @param result — фильтр по result (error / denied / not_found / …)
   * @param detail — фильтр по detail (agreemod / hardcoded / …)
   */
  private async errorsFlat(
    limit: number,
    period: string,
    type: string,
    result: string,
    detail: string
  ): Promise<Response> {
    const safeLimit = Math.min(limit, 200);

    const filterClauses: string[] = [];
    if (type && this.allowedTypeIds.has(type)) {
      filterClauses.push(`blob1 = '${type}'`);
    }
    if (result) filterClauses.push(`blob4 = '${result}'`);
    if (detail) filterClauses.push(`blob3 = '${detail}'`);
    const extra = filterClauses.length > 0 ? ` AND ${filterClauses.join(' AND ')}` : '';

    const rows = await this.queryAnalytics(`
      SELECT
        timestamp,
        blob1 AS event_type,
        blob2 AS role,
        blob3 AS detail,
        blob4 AS result,
        index1 AS f1,
        blob5 AS f2,
        _sample_interval
      FROM ${this.config.analyticsDataset}
      WHERE ${this.errorsWhereClause(period)}${extra}
      ORDER BY timestamp DESC
      LIMIT ${safeLimit}
    `);

    // TODO: Temporary — remove after broken-period AE records (index1 ↔ blob5 swap, 2026-06-07) are gone.
    // After cleanup, revert SQL to `blob5 AS username, index1 AS user_id` and drop this mapping.
    const errors = (rows as Record<string, unknown>[]).map((r) => {
      const uid1 = Number(r.f1);
      const uid2 = Number(r.f2);
      return {
        timestamp: r.timestamp,
        event_type: r.event_type,
        role: r.role,
        detail: r.detail,
        result: r.result,
        username: isNaN(uid1) ? r.f1 : isNaN(uid2) ? r.f2 : r.f2,
        user_id: isNaN(uid1) ? uid2 : uid1,
        _sample_interval: r._sample_interval,
      };
    });

    return this.json(200, { errors });
  }

  private async health(): Promise<Response> {
    const interval = "INTERVAL '24' HOUR";

    const [errorsResult, spamResult] = await Promise.all([
      this.queryAnalytics(`
        SELECT SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob4 = 'error'
          AND timestamp >= NOW() - ${interval}
      `),
      this.queryAnalytics(`
        SELECT SUM(_sample_interval * double1) AS cnt
        FROM ${this.config.analyticsDataset}
        WHERE blob1 = 'spam'
          AND timestamp >= NOW() - ${interval}
      `),
    ]);

    return this.json(200, {
      systemErrors: Math.round((errorsResult[0] as Record<string, number> | undefined)?.cnt ?? 0),
      spamTriggers: Math.round((spamResult[0] as Record<string, number> | undefined)?.cnt ?? 0),
    });
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
