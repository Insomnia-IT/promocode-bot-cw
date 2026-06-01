import type { AppConfig } from './config';
import type { MetricsService } from './metrics';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

/**
 * REST API для дашборда бизнес-метрик.
 *
 * Эндпоинты (GET):
 *   /api/metrics/summary?period=7d   — сводка
 *   /api/metrics/timeseries?period=7d — claims по дням/типам
 *   /api/metrics/users?limit=10&period=7d&type=  — топ пользователей
 *   /api/metrics/health               — ошибки, спам
 *
 * Каждый эндпоинт делает SQL-запрос к Analytics Engine.
 */
export class MetricsApi {
  private config: AppConfig;
  private metrics: MetricsService;

  constructor(config: AppConfig, metrics: MetricsService) {
    this.config = config;
    this.metrics = metrics;
  }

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
        const limit = Number(url.searchParams.get('limit')) || 10;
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

  private intervalClause(period: string): string {
    switch (period) {
      case '24h':
        return "INTERVAL '24' HOUR";
      case '7d':
        return "INTERVAL '7' DAY";
      case '30d':
        return "INTERVAL '30' DAY";
      default:
        return "INTERVAL '7' DAY";
    }
  }

  private async summary(period: string): Promise<Response> {
    const interval = this.intervalClause(period);

    const [claimsResult, usersResult] = await Promise.all([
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
    ]);

    const total = (claimsResult[0] as Record<string, number> | undefined)?.total_claims ?? 0;
    const uniqueUsers = (usersResult[0] as Record<string, number> | undefined)?.unique_users ?? 0;

    return this.json(200, {
      period,
      totalClaims: Math.round(total),
      uniqueUsers: Math.round(uniqueUsers),
      errors: 0,
    });
  }

  private async timeseries(period: string): Promise<Response> {
    const interval = this.intervalClause(period);

    const rows = await this.queryAnalytics(`
      SELECT
        toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day,
        blob3 AS discount_type,
        SUM(_sample_interval * double1) AS cnt
      FROM promocode_bot_metrics
      WHERE blob1 = 'claim'
        AND blob4 = 'success'
        AND timestamp >= NOW() - ${interval}
      GROUP BY day, discount_type
      ORDER BY day ASC
    `);

    const byDate = new Map<
      string,
      { percentage: number; first_wave_price: number; minimal_price: number }
    >();

    for (const row of rows as Record<string, unknown>[]) {
      const day = String(row.day ?? '').substring(0, 10);
      if (!day) continue;
      if (!byDate.has(day)) {
        byDate.set(day, { percentage: 0, first_wave_price: 0, minimal_price: 0 });
      }
      const entry = byDate.get(day) as {
        percentage: number;
        first_wave_price: number;
        minimal_price: number;
      };
      const type = String(row.discount_type ?? '');
      const cnt = Math.round(Number(row.cnt ?? 0));
      if (type === 'percentage') entry.percentage += cnt;
      else if (type === 'first_wave_price') entry.first_wave_price += cnt;
      else if (type === 'minimal_price') entry.minimal_price += cnt;
    }

    const points = Array.from(byDate.entries()).map(([date, values]) => ({
      date,
      ...values,
    }));

    return this.json(200, points);
  }

  private async users(limit: number, period: string, typeFilter: string): Promise<Response> {
    const interval = this.intervalClause(period);
    const typeWhere = typeFilter ? `AND blob3 = '${typeFilter}'` : '';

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

    // Топ по каждому типу
    const typeNames = ['percentage', 'first_wave_price', 'minimal_price'];
    const byTypeResults = await Promise.all(
      typeNames.map((tn) =>
        this.queryAnalytics(`
          SELECT
            index1 AS uid,
            blob5 AS username,
            SUM(_sample_interval * double1) AS cnt
          FROM promocode_bot_metrics
          WHERE blob1 = 'claim'
            AND blob4 = 'success'
            AND blob3 = '${tn}'
            AND timestamp >= NOW() - ${interval}
          GROUP BY uid, username
          ORDER BY cnt DESC
          LIMIT 5
        `)
      )
    );

    const byType: Record<string, { username: string; claims: number }[]> = {};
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
      byType[tn] = Array.from(typeMap.values()).sort((a, b) => b.claims - a.claims);
    }

    const uidMap = new Map<number, { username: string; claims: number }>();
    for (const r of topRows as Record<string, unknown>[]) {
      const id = Number(r.uid ?? 0);
      const username = String(r.username ?? '');
      const claims = Math.round(Number(r.cnt ?? 0));
      const existing = uidMap.get(id);
      if (existing) {
        existing.claims += claims;
        if (username && !existing.username) existing.username = username;
      } else {
        uidMap.set(id, { username: username || String(id), claims });
      }
    }
    const top = Array.from(uidMap.entries())
      .sort((a, b) => b[1].claims - a[1].claims)
      .map(([uid, data], idx) => ({
        user_id: uid,
        username: data.username,
        claims: data.claims,
        rank: idx + 1,
      }));

    return this.json(200, { period, total_users: totalUsers, top, by_type: byType });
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
