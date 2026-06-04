import type { AppConfig } from './config';
import type { MetricsService } from './metrics';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * REST API для дашборда бизнес-метрик.
 *
 * Эндпоинты (GET):
 *   /api/metrics/summary?period=7d   — сводка
 *   /api/metrics/timeseries?period=7d — claims по дням/типам
 *   /api/metrics/users?limit=15&period=7d&type=  — топ пользователей
 *   /api/metrics/health               — ошибки, спам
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
   *   /api/metrics/users?limit=15&period=7d&type=
   *     — топ пользователей по claims; per-type breakdown
   *     @query limit — макс. количество (default 15, max 50)
   *     @query period — '24h' | '7d' (default) | '30d' | 'all'
   *     @query type — фильтр по типу (percent20 | first_wave_price | minimal_price)
   *
   *   /api/metrics/health
   *     — ошибки Agreemod, spam-срабатывания, ошибки аутентификации за 24ч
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
        const limit = Number(url.searchParams.get('limit')) || 15;
        const type = url.searchParams.get('type') ?? '';
        return await this.users(limit, url.searchParams.get('period') ?? '7d', type);
      }
      if (path === '/api/metrics/health') {
        return await this.health();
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

  private intervalClause(period: string): string {
    switch (period) {
      case '24h':
        return "INTERVAL '24' HOUR";
      case '7d':
        return "INTERVAL '7' DAY";
      case '30d':
        return "INTERVAL '30' DAY";
      case 'all':
        return "INTERVAL '1000' YEAR";
      default:
        return "INTERVAL '7' DAY";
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
    const interval = this.intervalClause(period);

    const [claimsResult, usersResult, typeResult, claimsAllResult, usersAllResult, typeAllResult] =
      await Promise.all([
        this.queryAnalytics(`
        SELECT
          SUM(_sample_interval) AS total,
          SUM(_sample_interval * double1) AS total_claims
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= NOW() - ${interval}
      `),
        this.queryAnalytics(`
        SELECT COUNT(DISTINCT index1) AS unique_users
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim'
          AND timestamp >= NOW() - ${interval}
      `),
        this.queryAnalytics(`
        SELECT blob3 AS type, SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
          AND timestamp >= NOW() - ${interval}
        GROUP BY type
      `),
        // All-time (без фильтра по времени — за весь срок)
        this.queryAnalytics(`
        SELECT
          SUM(_sample_interval) AS total,
          SUM(_sample_interval * double1) AS total_claims
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
      `),
        this.queryAnalytics(`
        SELECT COUNT(DISTINCT index1) AS unique_users
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim'
      `),
        this.queryAnalytics(`
        SELECT blob3 AS type, SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim'
          AND blob4 = 'success'
        GROUP BY type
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

    // Коды remaining из D1 — без JOIN code_type
    const [codesRows, archivedRows] = await Promise.all([
      this.queryD1(
        `SELECT c.type AS key, COUNT(*) AS cnt
         FROM code c
         WHERE c.used_dt IS NULL AND c.type != 'archived'
         GROUP BY c.type`
      ),
      this.queryD1("SELECT COUNT(*) AS cnt FROM code WHERE type = 'archived'"),
    ]);
    let codesTotal = 0;
    const codesByType: Record<string, number> = {};
    for (const r of codesRows) {
      const key = String(r.key ?? '');
      const cnt = Number(r.cnt ?? 0);
      codesByType[key] = cnt;
      codesTotal += cnt;
      typeSet.add(key);
    }

    const archived = Math.round(
      Number((archivedRows[0] as Record<string, number> | undefined)?.cnt ?? 0)
    );

    const availableTypes = Array.from(typeSet).sort();

    const typeLabels: Record<string, string> = {};
    for (const dt of this.config.discountTypes) {
      typeLabels[dt.id] = dt.discountName;
    }

    return this.json(200, {
      period,
      totalClaims: Math.round(total),
      uniqueUsers: Math.round(uniqueUsers),
      claimsByType,
      totalClaimsAllTime: totalAllTime,
      uniqueUsersAllTime,
      claimsByTypeAllTime,
      codesRemaining: { total: codesTotal, byType: codesByType },
      archived,
      availableTypes,
      typeLabels,
      errors: 0,
    });
  }

  private async timeseries(period: string): Promise<Response> {
    const interval = this.intervalClause(period);
    const stepInterval = this.timeseriesStepInterval(period);
    const granularity = period === '24h' ? 'hour' : 'day';

    const rows = await this.queryAnalytics(`
      SELECT
        toStartOfInterval(timestamp, ${stepInterval}) AS day,
        blob3 AS discount_type,
        SUM(_sample_interval * double1) AS cnt
      FROM promocode_bot_metrics
      WHERE blob1 = 'claim'
        AND blob4 = 'success'
        AND timestamp >= NOW() - ${interval}
      GROUP BY day, discount_type
      ORDER BY day ASC
    `);

    // Собираем все типы, встречающиеся в данных
    const allTypes = new Set<string>();
    for (const row of rows as Record<string, unknown>[]) {
      const type = String(row.discount_type ?? '');
      if (type) allTypes.add(type);
    }
    const types = Array.from(allTypes).sort();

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
    const interval = this.intervalClause(period);
    const safeType = this.allowedTypeIds.has(typeFilter) ? typeFilter : '';
    const typeWhere = safeType ? `AND blob3 = '${safeType}'` : '';

    const totalResult = await this.queryAnalytics(`
      SELECT COUNT(DISTINCT index1) AS cnt
      FROM promocode_bot_metrics
      WHERE blob1 = 'claim'
        AND blob4 = 'success'
        AND timestamp >= NOW() - ${interval}
        ${typeWhere}
    `);

    const totalUsers = Math.round((totalResult[0] as Record<string, number> | undefined)?.cnt ?? 0);

    const topRows = await this.queryAnalytics(`
      SELECT
        index1 AS uid,
        blob5 AS username,
        SUM(_sample_interval * double1) AS cnt
      FROM promocode_bot_metrics
      WHERE blob1 = 'claim'
        AND blob4 = 'success'
        AND timestamp >= NOW() - ${interval}
        ${typeWhere}
      GROUP BY uid, username
      ORDER BY cnt DESC
      LIMIT ${Math.min(limit, 50)}
    `);

    // Типы из config.discountTypes, а не из D1 code_type
    const typeNames: string[] = this.config.discountTypes.map((dt) => dt.id);

    const byTypeResults = await Promise.all(
      typeNames.map((tn) => {
        const safeTn = this.allowedTypeIds.has(tn) ? tn : '';
        return this.queryAnalytics(`
          SELECT
            index1 AS uid,
            blob5 AS username,
            SUM(_sample_interval * double1) AS cnt
          FROM promocode_bot_metrics
          WHERE blob1 = 'claim'
            AND blob4 = 'success'
            AND blob3 = '${safeTn}'
            AND timestamp >= NOW() - ${interval}
          GROUP BY uid, username
          ORDER BY cnt DESC
          LIMIT 10
        `);
      })
    );

    const byType: Record<string, { userId: number; username: string; claims: number }[]> = {};
    for (let i = 0; i < typeNames.length; i++) {
      const tn = typeNames[i] as string;
      const typeMap = new Map<number, { username: string; claims: number }>();
      for (const r of byTypeResults[i] as Record<string, unknown>[]) {
        const id = Number(r.uid ?? 0);
        const username = String(r.username ?? '');
        const claims = Math.round(Number(r.cnt ?? 0));
        const existing = typeMap.get(id);
        if (existing) {
          existing.claims += claims;
          if (username && !existing.username) existing.username = username;
        } else {
          typeMap.set(id, { username: username || String(id), claims });
        }
      }
      byType[tn] = Array.from(typeMap.entries())
        .map(([userId, data]) => ({ userId, ...data }))
        .sort((a, b) => b.claims - a.claims);
    }

    // Вычисляем topType для каждого пользователя (любимый тип — с макс. claims)
    const uidTopType = new Map<number, string>();
    for (const [tn, leaders] of Object.entries(byType)) {
      for (const l of leaders) {
        const curMax = uidTopType.get(l.userId) ?? '';
        const curClaims = byType[curMax]?.find((x) => x.userId === l.userId)?.claims ?? 0;
        if (l.claims > curClaims) {
          uidTopType.set(l.userId, tn);
        }
      }
    }

    const uidMap = new Map<number, { username: string; claims: number; topType: string }>();
    for (const r of topRows as Record<string, unknown>[]) {
      const id = Number(r.uid ?? 0);
      const uname = String(r.username ?? String(id));
      const username = uname;
      const claims = Math.round(Number(r.cnt ?? 0));
      const existing = uidMap.get(id);
      if (existing) {
        existing.claims += claims;
      } else {
        uidMap.set(id, { username, claims, topType: uidTopType.get(id) ?? '' });
      }
    }
    const top = Array.from(uidMap.entries())
      .sort((a, b) => b[1].claims - a[1].claims)
      .map(([uid, data], idx) => ({
        user_id: uid,
        username: data.username,
        claims: data.claims,
        topType: data.topType,
        rank: idx + 1,
      }));

    // All-time: общее число выдач на пользователя и по типам (для скобок "всего N")
    const [allTimeTotalRows, allTimeByTypeRows] = await Promise.all([
      this.queryAnalytics(`
        SELECT index1 AS uid, SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim' AND blob4 = 'success'
        GROUP BY uid
      `),
      this.queryAnalytics(`
        SELECT index1 AS uid, blob3 AS type, SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'claim' AND blob4 = 'success'
        GROUP BY uid, type
      `),
    ]);

    const claimsAllTimeByUid = new Map<number, number>();
    for (const r of allTimeTotalRows as Record<string, unknown>[]) {
      claimsAllTimeByUid.set(Number(r.uid ?? 0), Math.round(Number(r.cnt ?? 0)));
    }

    const claimsAllTimeByUidType = new Map<string, number>();
    for (const r of allTimeByTypeRows as Record<string, unknown>[]) {
      const key = `${Number(r.uid ?? 0)}:${String(r.type ?? '')}`;
      claimsAllTimeByUidType.set(key, Math.round(Number(r.cnt ?? 0)));
    }

    return this.json(200, {
      period,
      total_users: totalUsers,
      top: top.map((u) => ({
        ...u,
        claimsAllTime: claimsAllTimeByUid.get(u.user_id) ?? 0,
      })),
      by_type: Object.fromEntries(
        Object.entries(byType).map(([tn, leaders]) => [
          tn,
          leaders.map((l) => ({
            ...l,
            claimsAllTime: claimsAllTimeByUidType.get(`${l.userId}:${tn}`) ?? 0,
          })),
        ])
      ),
    });
  }

  private async health(): Promise<Response> {
    const interval = "INTERVAL '24' HOUR";

    const [errorsResult, spamResult, authFailResult] = await Promise.all([
      this.queryAnalytics(`
        SELECT SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'auth'
          AND blob4 = 'error'
          AND timestamp >= NOW() - ${interval}
      `),
      this.queryAnalytics(`
        SELECT SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'spam'
          AND timestamp >= NOW() - ${interval}
      `),
      this.queryAnalytics(`
        SELECT SUM(_sample_interval * double1) AS cnt
        FROM promocode_bot_metrics
        WHERE blob1 = 'auth'
          AND blob4 IN ('not_found', 'denied', 'no_username')
          AND timestamp >= NOW() - ${interval}
      `),
    ]);

    return this.json(200, {
      agreemodErrors: Math.round((errorsResult[0] as Record<string, number> | undefined)?.cnt ?? 0),
      spamTriggers: Math.round((spamResult[0] as Record<string, number> | undefined)?.cnt ?? 0),
      authFailures: Math.round((authFailResult[0] as Record<string, number> | undefined)?.cnt ?? 0),
    });
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
