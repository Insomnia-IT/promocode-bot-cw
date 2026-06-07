/**
 * @vitest-environment node
 * @see src/api.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MetricsApi } from '../../src/api';

function mockConfig(overrides: Record<string, unknown> = {}) {
  return {
    botToken: '',
    webhookSecret: '',
    admins: [],
    useAgreemod: true,
    requestLimitSeconds: 0.1,
    agreemodUrl: '',
    agreemodLogin: '',
    agreemodPassword: '',
    cfAccountId: 'test-account',
    cfAnalyticsToken: 'test-token',
    analyticsDataset: 'promocode_bot_metrics',
    hrDirectionUuid: '',
    discountTypes: [
      { id: 'percent20', discountName: '20%', category: 'percentage' },
      { id: 'first_wave_price', discountName: 'Цена первой волны', category: 'fixed' },
      { id: 'minimal_price', discountName: 'Минимальная цена', category: 'fixed' },
    ],
    limits: {
      org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percent20: 3, first_wave_price: 0, minimal_price: 0 },
    },
    orgList: [],
    hrList: [],
    volunteerList: [],
    ...overrides,
  };
}

function mockMetrics() {
  return {
    track: vi.fn(),
    claim: vi.fn(),
    auth: vi.fn(),
    fileUpload: vi.fn(),
    command: vi.fn(),
    spam: vi.fn(),
  };
}

function mockDb() {
  const allFn = vi.fn();
  return {
    prepare: vi.fn(() => ({ all: allFn })),
    allFn,
  };
}

describe('MetricsApi', () => {
  let api: MetricsApi;
  let qaSpy: ReturnType<typeof vi.spyOn>;
  let qdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const config = mockConfig();
    const metrics = mockMetrics();
    const { prepare } = mockDb();
    api = new MetricsApi(config, metrics as never, { prepare } as never);
    qaSpy = vi.spyOn(api as never, 'queryAnalytics').mockResolvedValue([]);
    qdSpy = vi.spyOn(api as never, 'queryD1').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('handle routing', () => {
    it('возвращает 200 для /api/metrics/summary', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      expect(res.status).toBe(200);
    });

    it('возвращает 200 для /api/metrics/timeseries', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/timeseries?period=24h')
      );
      expect(res.status).toBe(200);
    });

    it('возвращает 200 для /api/metrics/users', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      expect(res.status).toBe(200);
    });

    it('возвращает 200 для /api/metrics/health', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/health'));
      expect(res.status).toBe(200);
    });

    it('возвращает 200 для /api/metrics/errors', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/errors?period=7d'));
      expect(res.status).toBe(200);
    });

    it('возвращает 404 для неизвестного пути', async () => {
      const res = await api.handle(new Request('http://localhost/api/unknown'));
      expect(res.status).toBe(404);
    });

    it('возвращает 500 при ошибке в обработчике', async () => {
      qaSpy.mockRejectedValue(new Error('test error'));
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe('test error');
    });
  });

  describe('summary', () => {
    it('возвращает корректную структуру с данными', async () => {
      qaSpy
        .mockResolvedValueOnce([{ total_claims: 10 }])
        .mockResolvedValueOnce([{ unique_users: 5 }])
        .mockResolvedValueOnce([
          { type: 'percent20', cnt: 6 },
          { type: 'first_wave_price', cnt: 4 },
        ]);
      qdSpy.mockResolvedValueOnce([
        { key: 'percent20', cnt: 50 },
        { key: 'first_wave_price', cnt: 20 },
      ]);

      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.totalClaims).toBe(10);
      expect(body.uniqueUsers).toBe(5);
      expect(body.claimsByType).toEqual({ percent20: 6, first_wave_price: 4 });
      expect(body.codesRemaining.total).toBe(70);
      expect(body.codesRemaining.byType).toEqual({ percent20: 50, first_wave_price: 20 });
      expect(body.availableTypes).toEqual(['percent20', 'first_wave_price']);
      expect(body.typeLabels).toEqual({
        percent20: '20%',
        first_wave_price: 'Цена первой волны',
        minimal_price: 'Минимальная цена',
      });
      expect(body.period).toBe('7d');
    });

    it('возвращает пустые данные при отсутствии метрик', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      const body = await res.json();
      expect(body.totalClaims).toBe(0);
      expect(body.uniqueUsers).toBe(0);
      expect(body.claimsByType).toEqual({});
      expect(body.codesRemaining.total).toBe(0);
      expect(body.availableTypes).toEqual([]);
    });

    it('intervalClause 24h генерирует правильный интервал', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=24h'));
      expect(res.status).toBe(200);
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '24' HOUR"));
    });

    it('timeLowerBound all использует 1000 YEAR', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=all'));
      expect(res.status).toBe(200);
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '1000' YEAR"));
    });

    it('intervalClause неизвестного периода использует 7d по умолчанию', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/summary?period=unknown')
      );
      expect(res.status).toBe(200);
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '7' DAY"));
    });
  });

  describe('timeseries', () => {
    it('возвращает данные, сгруппированные по дням', async () => {
      qaSpy.mockResolvedValueOnce([
        { day: '2026-06-01', discount_type: 'percent20', cnt: 3 },
        { day: '2026-06-01', discount_type: 'first_wave_price', cnt: 1 },
        { day: '2026-06-02', discount_type: 'percent20', cnt: 2 },
      ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/timeseries?period=7d')
      );
      const body = await res.json();
      expect(body.granularity).toBe('day');
      expect(body.types).toEqual(['percent20', 'first_wave_price']);
      expect(body.points).toHaveLength(2);
      expect(body.points[0].date).toBe('2026-06-01');
      expect(body.points[0].label).toBe('2026-06-01');
      expect(body.points[0].percent20).toBe(3);
      expect(body.points[1].date).toBe('2026-06-02');
      expect(body.points[1].label).toBe('2026-06-02');
      expect(body.points[1].percent20).toBe(2);
    });

    it('возвращает почасовую гранулярность для 24h', async () => {
      qaSpy.mockResolvedValueOnce([
        { day: '2026-06-04 10:00:00', discount_type: 'percent20', cnt: 3 },
        { day: '2026-06-04 11:00:00', discount_type: 'percent20', cnt: 2 },
      ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/timeseries?period=24h')
      );
      const body = await res.json();
      expect(body.granularity).toBe('hour');
      expect(body.points).toHaveLength(2);
      expect(body.points[0].date).toBe('2026-06-04 10');
      expect(body.points[0].label).toBe('10:00');
      expect(body.points[0].percent20).toBe(3);
      expect(body.points[1].date).toBe('2026-06-04 11');
      expect(body.points[1].label).toBe('11:00');
      expect(body.points[1].percent20).toBe(2);
    });

    it('использует INTERVAL 1 HOUR в SQL для 24h', async () => {
      qaSpy.mockResolvedValueOnce([]);
      await api.handle(new Request('http://localhost/api/metrics/timeseries?period=24h'));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '1' HOUR"));
    });

    it('использует INTERVAL 1 DAY в SQL для 7d', async () => {
      qaSpy.mockResolvedValueOnce([]);
      await api.handle(new Request('http://localhost/api/metrics/timeseries?period=7d'));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '1' DAY"));
    });

    it('возвращает пустой массив при отсутствии данных', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/timeseries?period=7d')
      );
      const body = await res.json();
      expect(body.types).toEqual([]);
      expect(body.points).toEqual([]);
      expect(body.granularity).toBe('day');
    });
  });

  describe('users', () => {
    it('возвращает топ пользователей и by_type из AE', async () => {
      qaSpy
        .mockResolvedValueOnce([{ unique_users: 2 }])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', cnt: 5 },
          { f1: '2', f2: 'bob', cnt: 2 },
        ])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', type: 'percent20', cnt: 3 },
          { f1: '1', f2: 'alice', type: 'first_wave_price', cnt: 2 },
          { f1: '2', f2: 'bob', type: 'percent20', cnt: 2 },
        ])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', cnt: 5 },
          { f1: '2', f2: 'bob', cnt: 2 },
        ])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', type: 'percent20', cnt: 3 },
          { f1: '1', f2: 'alice', type: 'first_wave_price', cnt: 2 },
          { f1: '2', f2: 'bob', type: 'percent20', cnt: 2 },
        ]);
      qdSpy.mockResolvedValueOnce([
        { user_id: 1, username: 'alice' },
        { user_id: 2, username: 'bob' },
      ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      const body = await res.json();
      expect(body.total_users).toBe(2);
      expect(body.top).toHaveLength(2);
      expect(body.top[0].username).toBe('alice');
      expect(body.top[0].claims).toBe(5);
      expect(body.top[0].topType).toBe('percent20');
      expect(body.top[0].claimsAllTime).toBe(5);
      expect(body.top[1].username).toBe('bob');
      expect(body.top[1].claims).toBe(2);
      expect(body.top[1].topType).toBe('percent20');
      expect(body.top[1].claimsAllTime).toBe(2);
      expect(body.by_type.percent20).toHaveLength(2);
      expect(body.by_type.first_wave_price).toHaveLength(1);
      expect(body.by_type.percent20[0].claimsAllTime).toBe(3);
    });

    it('возвращает пустой топ при отсутствии данных', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      const body = await res.json();
      expect(body.total_users).toBe(0);
      expect(body.top).toEqual([]);
    });

    it('фильтрует по типу', async () => {
      qaSpy
        .mockResolvedValueOnce([{ unique_users: 2 }])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', cnt: 2 },
          { f1: '2', f2: 'bob', cnt: 1 },
        ])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', type: 'percent20', cnt: 2 },
          { f1: '2', f2: 'bob', type: 'first_wave_price', cnt: 1 },
        ])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', cnt: 2 },
          { f1: '2', f2: 'bob', cnt: 1 },
        ])
        .mockResolvedValueOnce([
          { f1: '1', f2: 'alice', type: 'percent20', cnt: 2 },
          { f1: '2', f2: 'bob', type: 'first_wave_price', cnt: 1 },
        ]);
      qdSpy.mockResolvedValueOnce([{ user_id: 1, username: 'alice' }]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?type=percent20&period=7d')
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.top).toHaveLength(1);
      expect(body.top[0].username).toBe('alice');
      expect(body.top[0].claims).toBe(2);
    });

    it('typeFilter отклоняет невалидные имена типов', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?type=%27%3B%20DROP%20TABLE--&period=7d')
      );
      expect(res.status).toBe(200);
      for (const args of qaSpy.mock.calls) {
        const sql = args[0] as string;
        expect(sql).not.toContain('DROP');
      }
    });

    it('возвращает by_type с userId', async () => {
      qaSpy
        .mockResolvedValueOnce([{ unique_users: 1 }])
        .mockResolvedValueOnce([{ f1: '1', f2: 'alice', cnt: 3 }])
        .mockResolvedValueOnce([{ f1: '1', f2: 'alice', type: 'percent20', cnt: 3 }])
        .mockResolvedValueOnce([{ f1: '1', f2: 'alice', cnt: 3 }])
        .mockResolvedValueOnce([{ f1: '1', f2: 'alice', type: 'percent20', cnt: 3 }]);
      qdSpy.mockResolvedValueOnce([{ user_id: 1, username: 'alice' }]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      const body = await res.json();
      expect(body.by_type.percent20[0].userId).toBe(1);
      expect(body.by_type.percent20[0].username).toBe('alice');
      expect(body.by_type.percent20[0].claims).toBe(3);
    });
  });

  describe('health', () => {
    it('возвращает нули при отсутствии данных', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/health'));
      const body = await res.json();
      expect(body.systemErrors).toBe(0);
      expect(body.spamTriggers).toBe(0);
    });

    it('возвращает суммы ошибок', async () => {
      qaSpy.mockResolvedValueOnce([{ cnt: 2 }]).mockResolvedValueOnce([{ cnt: 5 }]);

      const res = await api.handle(new Request('http://localhost/api/metrics/health'));
      const body = await res.json();
      expect(body.systemErrors).toBe(2);
      expect(body.spamTriggers).toBe(5);
    });
  });

  describe('errors', () => {
    it('возвращает grouped данные', async () => {
      qaSpy.mockResolvedValueOnce([
        {
          event_type: 'auth',
          detail: 'agreemod',
          result: 'error',
          cnt: 10,
          last_seen: '2026-06-07 14:00:00',
          first_seen: '2026-06-07 10:00:00',
        },
        {
          event_type: 'auth',
          detail: '',
          result: 'not_found',
          cnt: 3,
          last_seen: '2026-06-07 13:00:00',
          first_seen: '2026-06-07 12:00:00',
        },
      ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/errors?period=7d&grouped=1')
      );
      const body = await res.json();
      expect(body.groups).toHaveLength(2);
      expect(body.groups[0].event_type).toBe('auth');
      expect(body.groups[0].detail).toBe('agreemod');
      expect(body.groups[0].count).toBe(10);
      expect(body.groups[1].count).toBe(3);
      expect(body.total).toBe(13);
    });

    it('возвращает пустой grouped массив при отсутствии ошибок', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/errors?period=7d&grouped=1')
      );
      const body = await res.json();
      expect(body.groups).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('передаёт фильтры type и result в SQL flat-запроса', async () => {
      await api.handle(
        new Request('http://localhost/api/metrics/errors?type=auth&result=error&period=7d&limit=50')
      );
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("blob1 = 'auth'"));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("blob4 = 'error'"));
    });

    it('ограничивает limit 200', async () => {
      await api.handle(new Request('http://localhost/api/metrics/errors?limit=999&period=7d'));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining('LIMIT 200'));
    });

    it('использует по умолчанию limit 50 без grouped', async () => {
      await api.handle(new Request('http://localhost/api/metrics/errors?period=7d'));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining('LIMIT 50'));
    });
  });

  describe('queryAnalytics (без CF_* секретов)', () => {
    it('возвращает пустой массив без cfAccountId', async () => {
      const config = mockConfig({ cfAccountId: '' });
      const metrics = mockMetrics();
      const { prepare } = mockDb();
      const localApi = new MetricsApi(config, metrics as never, { prepare } as never);
      const res = await localApi.handle(
        new Request('http://localhost/api/metrics/summary?period=7d')
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.totalClaims).toBe(0);
    });

    it('возвращает пустой массив при period=all', async () => {
      qaSpy.mockResolvedValue([]);
      await api.handle(new Request('http://localhost/api/metrics/errors?period=all'));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '1000' YEAR"));
    });

    it('возвращает пустой массив при period=30d', async () => {
      qaSpy.mockResolvedValue([]);
      await api.handle(new Request('http://localhost/api/metrics/errors?period=30d'));
      expect(qaSpy).toHaveBeenCalledWith(expect.stringContaining("INTERVAL '30' DAY"));
    });

    it('возвращает пустой массив без cfAnalyticsToken', async () => {
      const config = mockConfig({ cfAnalyticsToken: '' });
      const metrics = mockMetrics();
      const { prepare } = mockDb();
      const localApi = new MetricsApi(config, metrics as never, { prepare } as never);
      const res = await localApi.handle(
        new Request('http://localhost/api/metrics/summary?period=7d')
      );
      expect(res.status).toBe(200);
    });
  });
});
