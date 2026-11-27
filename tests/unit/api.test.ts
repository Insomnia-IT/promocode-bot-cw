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

function mockDb() {
  const allResolved: Record<string, unknown>[] = [];
  const all = vi.fn().mockResolvedValue({ results: allResolved });
  const bind = vi.fn(() => ({ all }));
  const prepare = vi.fn(() => ({ bind }));
  return { prepare, bind, all };
}

describe('MetricsApi', () => {
  let api: MetricsApi;
  let qdSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const config = mockConfig();
    const db = mockDb();
    api = new MetricsApi(config, { prepare: db.prepare } as never);

    // Spy on the private queryD1 method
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
      qdSpy.mockRejectedValue(new Error('test error'));
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe('test error');
    });
  });

  describe('summary', () => {
    it('возвращает корректную структуру с данными', async () => {
      // period rows (code_type, cnt, unique_users)
      qdSpy
        .mockResolvedValueOnce([
          { type: 'percent20', cnt: 6, unique_users: 3 },
          { type: 'first_wave_price', cnt: 4, unique_users: 2 },
        ])
        // all-time rows
        .mockResolvedValueOnce([
          { type: 'percent20', cnt: 20, unique_users: 10 },
          { type: 'first_wave_price', cnt: 15, unique_users: 8 },
        ])
        // period role rows
        .mockResolvedValueOnce([
          { role: 'org', cnt: 3 },
          { role: 'volunteer', cnt: 2 },
        ])
        // all-time role rows
        .mockResolvedValueOnce([
          { role: 'org', cnt: 10 },
          { role: 'volunteer', cnt: 8 },
        ])
        // codes remaining
        .mockResolvedValueOnce([
          { key: 'percent20', cnt: 50 },
          { key: 'first_wave_price', cnt: 20 },
        ])
        // codes total
        .mockResolvedValueOnce([
          { key: 'percent20', cnt: 56 },
          { key: 'first_wave_price', cnt: 24 },
        ])
        // archived
        .mockResolvedValueOnce([])
        // unique users (period)
        .mockResolvedValueOnce([{ cnt: 4 }])
        // unique users (all-time)
        .mockResolvedValueOnce([{ cnt: 15 }]);

      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=7d'));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.totalClaims).toBe(10);
      expect(body.uniqueUsers).toBe(4);
      expect(body.claimsByType).toEqual({ percent20: 6, first_wave_price: 4 });
      expect(body.totalClaimsAllTime).toBe(35);
      expect(body.uniqueUsersAllTime).toBe(15);
      expect(body.uniqueUsersByRole).toEqual({ org: 3, volunteer: 2 });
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

    it('period 24h использует SQLite -24 hours', async () => {
      qdSpy.mockResolvedValue([]);
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=24h'));
      expect(res.status).toBe(200);
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining("-24 hours'"));
    });

    it('period all использует -1000 years', async () => {
      qdSpy.mockResolvedValue([]);
      const res = await api.handle(new Request('http://localhost/api/metrics/summary?period=all'));
      expect(res.status).toBe(200);
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining("-1000 years'"));
    });

    it('неизвестный период использует -7 days по умолчанию', async () => {
      qdSpy.mockResolvedValue([]);
      const res = await api.handle(
        new Request('http://localhost/api/metrics/summary?period=unknown')
      );
      expect(res.status).toBe(200);
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining("-7 days'"));
    });
  });

  describe('timeseries', () => {
    it('возвращает данные, сгруппированные по дням', async () => {
      qdSpy.mockResolvedValueOnce([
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
      qdSpy.mockResolvedValueOnce([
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

    it('использует strftime в SQL для hourly', async () => {
      qdSpy.mockResolvedValueOnce([]);
      await api.handle(new Request('http://localhost/api/metrics/timeseries?period=24h'));
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining("strftime('%Y-%m-%d %H:00:00'"));
    });

    it('использует strftime в SQL для daily', async () => {
      qdSpy.mockResolvedValueOnce([]);
      await api.handle(new Request('http://localhost/api/metrics/timeseries?period=7d'));
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining("strftime('%Y-%m-%d'"));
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
    it('возвращает топ пользователей и by_type из одного D1 запроса', async () => {
      qdSpy
        // period data: один запрос с user_id, username, code_type, cnt
        .mockResolvedValueOnce([
          { user_id: 1, username: 'alice', code_type: 'percent20', cnt: 3 },
          { user_id: 1, username: 'alice', code_type: 'first_wave_price', cnt: 2 },
          { user_id: 2, username: 'bob', code_type: 'percent20', cnt: 2 },
        ])
        // all-time data
        .mockResolvedValueOnce([
          { user_id: 1, code_type: 'percent20', cnt: 3 },
          { user_id: 1, code_type: 'first_wave_price', cnt: 2 },
          { user_id: 2, code_type: 'percent20', cnt: 2 },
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
      expect(body.top[1].username).toBe('bob');
      expect(body.top[1].claims).toBe(2);
      expect(body.top[1].topType).toBe('percent20');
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
      qdSpy
        .mockResolvedValueOnce([
          { user_id: 1, username: 'alice', code_type: 'percent20', cnt: 2 },
          { user_id: 2, username: 'bob', code_type: 'first_wave_price', cnt: 1 },
        ])
        .mockResolvedValueOnce([
          { user_id: 1, code_type: 'percent20', cnt: 2 },
          { user_id: 2, code_type: 'first_wave_price', cnt: 1 },
        ]);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/users?type=percent20&period=7d')
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.top).toHaveLength(1);
      expect(body.top[0].username).toBe('alice');
      expect(body.top[0].claims).toBe(2);
    });

    it('возвращает by_type с userId', async () => {
      qdSpy
        .mockResolvedValueOnce([{ user_id: 1, username: 'alice', code_type: 'percent20', cnt: 3 }])
        .mockResolvedValueOnce([{ user_id: 1, code_type: 'percent20', cnt: 3 }]);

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
      qdSpy.mockResolvedValueOnce([{ cnt: 2 }]).mockResolvedValueOnce([{ cnt: 5 }]);

      const res = await api.handle(new Request('http://localhost/api/metrics/health'));
      const body = await res.json();
      expect(body.systemErrors).toBe(2);
      expect(body.spamTriggers).toBe(5);
    });
  });

  describe('errors', () => {
    it('возвращает grouped данные', async () => {
      qdSpy.mockResolvedValueOnce([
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
      qdSpy.mockResolvedValueOnce([]);
      await api.handle(
        new Request('http://localhost/api/metrics/errors?type=auth&result=error&period=7d&limit=50')
      );
      // Значения фильтров передаются как bind-параметры
      expect(qdSpy).toHaveBeenCalledWith(
        expect.stringContaining('event_type = ?'),
        'auth',
        'error',
        expect.any(Number)
      );
    });

    it('ограничивает limit 200', async () => {
      qdSpy.mockResolvedValueOnce([]);
      await api.handle(new Request('http://localhost/api/metrics/errors?limit=999&period=7d'));
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining('LIMIT ?'), 200);
    });

    it('использует по умолчанию limit 50 без grouped', async () => {
      qdSpy.mockResolvedValueOnce([]);
      await api.handle(new Request('http://localhost/api/metrics/errors?period=7d'));
      expect(qdSpy).toHaveBeenCalledWith(expect.stringContaining('LIMIT ?'), 50);
    });
  });

  /**
   * Регрессия: D1PreparedStatement.bind() возвращает НОВЫЙ statement,
   * а не мутирует текущий. Если результат bind() не присвоить, запрос
   * выполняется с несвязанными параметрами и падает — а queryD1 глотает
   * ошибку и возвращает пустой список. Так лог ошибок в дашборде стал
   * пустым при непустой сводке.
   */
  describe('реальный путь bind → all (без мока queryD1)', () => {
    it('flat-запрос возвращает строки, а не пустой список', async () => {
      const rows = [
        {
          timestamp: '2026-11-26 14:52:25',
          event_type: 'auth',
          role: '',
          detail: 'agreemod',
          result: 'not_found',
          user_id: 8411964424,
          username: 'gutorol',
        },
      ];

      // Строгий мок: bind() возвращает новый statement, как в настоящем D1.
      // all() на несвязанном statement бросает — analogous to D1_ERROR.
      const makeStmt = (bound: boolean) => ({
        bind: vi.fn(() => makeStmt(true)),
        all: vi.fn(async () => {
          if (!bound) throw new Error('D1_ERROR: unbound parameter');
          return { results: rows };
        }),
      });

      const db = { prepare: vi.fn(() => makeStmt(false)) };
      api = new MetricsApi(mockConfig(), db as never);

      const res = await api.handle(
        new Request('http://localhost/api/metrics/errors?period=all&limit=50')
      );
      const body = (await res.json()) as { errors: unknown[] };

      expect(body.errors).toHaveLength(1);
      expect(body.errors[0]).toMatchObject({ username: 'gutorol', result: 'not_found' });
    });
  });
});
