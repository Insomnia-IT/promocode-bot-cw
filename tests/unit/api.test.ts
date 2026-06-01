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
    requestLimitSeconds: 0.1,
    agreemodUrl: '',
    agreemodLogin: '',
    agreemodPassword: '',
    cfAccountId: 'test-account',
    cfAnalyticsToken: 'test-token',
    hrDirectionUuid: '',
    limits: {
      org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
      hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
      volunteer: { total: 5, percentage: 3, first_wave_price: 0, minimal_price: 0 },
    },
    discountNames: {
      percentage: '20%',
      first_wave_price: 'Цена первой волны',
      minimal_price: 'Минимальная цена',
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
          { type: 'percentage', cnt: 6 },
          { type: 'first_wave_price', cnt: 4 },
        ]);
      qdSpy.mockResolvedValueOnce([
        { key: 'percentage', cnt: 50 },
        { key: 'first_wave_price', cnt: 20 },
      ]);

      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.totalClaims).toBe(10);
      expect(body.uniqueUsers).toBe(5);
      expect(body.claimsByType).toEqual({ percentage: 6, first_wave_price: 4 });
      expect(body.codesRemaining.total).toBe(70);
      expect(body.codesRemaining.byType).toEqual({ percentage: 50, first_wave_price: 20 });
      expect(body.availableTypes).toEqual(['first_wave_price', 'percentage']);
      expect(body.typeLabels).toEqual({
        percentage: '20%',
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

    it('intervalClause all использует 1000 year', async () => {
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
        { day: '2026-06-01', discount_type: 'percentage', cnt: 3 },
        { day: '2026-06-01', discount_type: 'first_wave_price', cnt: 1 },
        { day: '2026-06-02', discount_type: 'percentage', cnt: 2 },
      ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/timeseries?period=7d')
      );
      const body = await res.json();
      expect(body.types).toEqual(['first_wave_price', 'percentage']);
      expect(body.points).toHaveLength(2);
      expect(body.points[0].date).toBe('2026-06-01');
      expect(body.points[0].percentage).toBe(3);
      expect(body.points[1].date).toBe('2026-06-02');
      expect(body.points[1].percentage).toBe(2);
    });

    it('возвращает пустой массив при отсутствии данных', async () => {
      const res = await api.handle(
        new Request('http://localhost/api/metrics/timeseries?period=7d')
      );
      const body = await res.json();
      expect(body.types).toEqual([]);
      expect(body.points).toEqual([]);
    });
  });

  describe('users', () => {
    it('возвращает топ пользователей и by_type из code_type', async () => {
      // total users
      qaSpy
        .mockResolvedValueOnce([{ cnt: 3 }])
        // top users
        .mockResolvedValueOnce([
          { uid: 1, username: 'alice', cnt: 5 },
          { uid: 2, username: 'bob', cnt: 3 },
        ]);
      // code types from D1
      qdSpy.mockResolvedValueOnce([{ key: 'percentage' }, { key: 'first_wave_price' }]);
      // by-type queries (first_wave_price, percentage — alphabetical from D1)
      qaSpy.mockResolvedValueOnce([{ uid: 1, username: 'alice', cnt: 2 }]).mockResolvedValueOnce([
        { uid: 1, username: 'alice', cnt: 3 },
        { uid: 2, username: 'bob', cnt: 2 },
      ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      const body = await res.json();
      expect(body.total_users).toBe(3);
      expect(body.top).toHaveLength(2);
      expect(body.top[0].username).toBe('alice');
      expect(body.top[0].claims).toBe(5);
      expect(body.top[0].topType).toBe('percentage');
      expect(body.top[1].username).toBe('bob');
      expect(body.top[1].claims).toBe(3);
      expect(body.top[1].topType).toBe('percentage');
      expect(body.by_type.percentage).toHaveLength(2);
      expect(body.by_type.first_wave_price).toHaveLength(1);
    });

    it('возвращает пустой топ при отсутствии данных', async () => {
      qaSpy.mockResolvedValueOnce([{ cnt: 0 }]).mockResolvedValueOnce([]);
      qdSpy.mockResolvedValueOnce([]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      const body = await res.json();
      expect(body.total_users).toBe(0);
      expect(body.top).toEqual([]);
    });

    it('фильтрует по типу', async () => {
      qaSpy
        .mockResolvedValueOnce([{ cnt: 1 }])
        .mockResolvedValueOnce([{ uid: 1, username: 'alice', cnt: 2 }]);
      qdSpy.mockResolvedValueOnce([]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?type=percentage&period=7d')
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.total_users).toBe(1);
    });

    it('typeFilter отклоняет невалидные имена типов', async () => {
      qaSpy.mockResolvedValueOnce([{ cnt: 0 }]).mockResolvedValueOnce([]);
      qdSpy.mockResolvedValueOnce([]);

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
        .mockResolvedValueOnce([{ cnt: 1 }])
        .mockResolvedValueOnce([{ uid: 1, username: 'alice', cnt: 5 }]);
      qdSpy.mockResolvedValueOnce([{ key: 'percentage' }]);
      qaSpy.mockResolvedValueOnce([{ uid: 1, username: 'alice', cnt: 3 }]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?limit=15&period=7d')
      );
      const body = await res.json();
      expect(body.by_type.percentage[0].userId).toBe(1);
      expect(body.by_type.percentage[0].username).toBe('alice');
      expect(body.by_type.percentage[0].claims).toBe(3);
    });
  });

  describe('health', () => {
    it('возвращает нули при отсутствии данных', async () => {
      const res = await api.handle(new Request('http://localhost/api/metrics/health'));
      const body = await res.json();
      expect(body.agreemodErrors).toBe(0);
      expect(body.spamTriggers).toBe(0);
      expect(body.authFailures).toBe(0);
    });

    it('возвращает суммы ошибок', async () => {
      qaSpy
        .mockResolvedValueOnce([{ cnt: 2 }])
        .mockResolvedValueOnce([{ cnt: 5 }])
        .mockResolvedValueOnce([{ cnt: 3 }]);

      const res = await api.handle(new Request('http://localhost/api/metrics/health'));
      const body = await res.json();
      expect(body.agreemodErrors).toBe(2);
      expect(body.spamTriggers).toBe(5);
      expect(body.authFailures).toBe(3);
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
