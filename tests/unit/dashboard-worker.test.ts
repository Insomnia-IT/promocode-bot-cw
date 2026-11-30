/**
 * Тесты дашборд-воркера (dashboard/worker.js).
 *
 * worker.js — обычный ES-модуль, импортируется в Node без ошибок.
 * Здесь проверяется то, что положило D1 free tier и что будет меняться
 * при оптимизации: кэш ответов, число запросов к D1, корректность bind().
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../dashboard/worker.js';

/**
 * Строгий мок D1. Считает вызовы prepare(). Statement с плейсхолдерами `?`
 * требует bind() — как настоящий D1: all() на несвязанном statement бросает.
 * bind() возвращает НОВЫЙ statement (не мутирует текущий). Так ловится
 * регрессия «потеряли результат bind()» (баг 724d9c2).
 */
/** Мок D1: prepareCount считает запросы, custom задаёт содержимое результатов. */
function makeDb(custom = {}) {
  const state = { prepareCount: 0 };
  function makeStmt(requiresBind) {
    const stmt = {
      bind(..._args) {
        return makeStmt(false);
      },
      async all() {
        if (requiresBind) {
          throw new Error('all() called on statement with unbound parameters');
        }
        if (custom.results) return { results: custom.results };
        return { results: [] };
      },
    };
    return stmt;
  }
  const db = {
    prepare(sql) {
      state.prepareCount++;
      return makeStmt(sql.includes('?'));
    },
  };
  return { db, state };
}

/** Мок Cache API поверх Map. */
function makeCache() {
  const store = new Map();
  return {
    store,
    match: vi.fn(async (req) => store.get(req.url)),
    put: vi.fn(async (req, res) => {
      store.set(req.url, res);
    }),
  };
}

/** Ответ бота GET /api/config: типы и лимиты — единый источник для дашборда. */
const BOT_CONFIG = {
  mode: 'Agreemod',
  currentYear: 2026,
  discountTypes: [
    { id: 'percent20', discountName: '20%', category: 'percentage' },
    { id: 'first_wave_price', discountName: 'Цена первой волны (4095)', category: 'fixed' },
    { id: 'minimal_price', discountName: 'Минимальная цена (1575)', category: 'fixed' },
  ],
  limits: {
    org: { total: -1, percent20: -1, first_wave_price: -1, minimal_price: -1 },
    hr: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
    volunteer: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
  },
  lists: { org: 84, hr: 69, volunteer: 0 },
  statuses: {
    org: ['организатор', 'бригадир', 'зам. руководителя'],
    volunteer: ['волонтёр', 'волонтёр нефед. локации', 'медик', 'лектор', 'лидер нефед. локации'],
  },
};

/**
 * Мок service binding BOT: /api/config отдаёт BOT_CONFIG, /health/* — статус-заглушку.
 * used=false — бот полностью недоступен (fallback-тесты).
 */
function makeBot(config = BOT_CONFIG, used = true) {
  return {
    fetch: async (url) => {
      if (!used) throw new Error('bot down');
      if (url.includes('/api/config')) {
        return new Response(JSON.stringify(config), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    },
  };
}

function makeEnv(db, cache) {
  globalThis.caches = { default: cache };
  return { DB: db, ASSETS: { fetch: async () => new Response('asset') } };
}

function req(path) {
  return new Request(`https://dash.example.com${path}`, { method: 'GET' });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  globalThis.caches = undefined;
});

describe('dashboard worker: кэш ответов', () => {
  it('второй одинаковый запрос не идёт в D1 (кэш-хит)', async () => {
    const { db, state } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);

    await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const afterFirst = state.prepareCount;
    expect(afterFirst).toBeGreaterThan(0);

    await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    // D1 не должен опрашиваться повторно — ответ пришёл из кэша.
    expect(state.prepareCount).toBe(afterFirst);
    expect(cache.match).toHaveBeenCalledTimes(2);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it('разные query-параметры — разные ключи кэша', async () => {
    const { db, state } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);

    await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    await worker.fetch(req('/api/metrics/summary?period=all'), env);

    // Два разных URL → два put и два обращения к D1.
    expect(cache.put).toHaveBeenCalledTimes(2);
    expect(state.prepareCount).toBeGreaterThan(0);
  });

  it('nocache=1 обходит кэш и идёт в D1', async () => {
    const { db, state } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);

    await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const afterFirst = state.prepareCount;

    await worker.fetch(req('/api/metrics/summary?period=7d&nocache=1'), env);
    expect(state.prepareCount).toBeGreaterThan(afterFirst);
  });
});

describe('dashboard worker: fallback при недоступном кэше', () => {
  it('если cache.match бросает — запрос всё равно идёт в D1', async () => {
    const { db, state } = makeDb();
    const cache = makeCache();
    cache.match.mockRejectedValueOnce(new Error('cache down'));
    const env = makeEnv(db, cache);

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    expect(res.status).toBe(200);
    expect(state.prepareCount).toBeGreaterThan(0);
  });
});

describe('dashboard worker: консолидация запросов', () => {
  it('summary делает 5 запросов к D1 (было 9)', async () => {
    const { db, state } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);

    await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    expect(state.prepareCount).toBe(5);
  });

  it('users делает 1 запрос к D1 (было 2)', async () => {
    const { db, state } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);

    await worker.fetch(req('/api/metrics/users?period=7d&limit=5'), env);
    expect(state.prepareCount).toBe(1);
  });
});

describe('dashboard worker: bind() не теряется', () => {
  it('запрос с параметром (errors, LIMIT ?) связывает bind и не бросает', async () => {
    // Строгий мок: statement с `?` требует bind. Если бы queryD1 не
    // присваивал результат bind(), all() бросил бы и ответ стал 500.
    const { db, state } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);

    const res = await worker.fetch(req('/api/metrics/errors?period=7d&grouped=0'), env);
    expect(res.status).toBe(200);
    expect(state.prepareCount).toBe(1);
  });
});

describe('dashboard worker: конфигурация типов из бота', () => {
  it('summary отдаёт подписи типов из /api/config', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const body = await res.json();
    expect(body.typeLabels.percent20).toBe('20%');
    expect(body.typeLabels.first_wave_price).toBe('Цена первой волны (4095)');
    expect(body.fixedTypes).toEqual(['first_wave_price', 'minimal_price']);
  });

  it('summary отдаёт лимиты по ролям из /api/config', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const body = await res.json();
    expect(body.limits.org.percent20).toBe(-1);
    expect(body.limits.hr.first_wave_price).toBe(0);
  });

  it('summary отдаёт статусы org/volunteer из /api/config (легенда карточки лимитов)', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const body = await res.json();
    expect(body.statuses.org).toContain('организатор');
    expect(body.statuses.volunteer).toContain('волонтёр');
  });

  it('тип есть в конфиге, но нет в D1 — не попадает в availableTypes', async () => {
    const { db } = makeDb({ results: [] });
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const body = await res.json();
    expect(body.availableTypes).toEqual([]);
    // Легенда статусов приходит независимо от наличия данных в D1.
    expect(body.statuses.org).toContain('организатор');
  });

  it('тип есть только в D1 (старый) — попадает в availableTypes с label = id', async () => {
    // Первый запрос (log_code_usage) вернёт старый old_type, остальные — пусто.
    let n = 0;
    const state = { prepareCount: 0 };
    const db = {
      prepare() {
        state.prepareCount++;
        const isFirst = n++ === 0;
        const results = isFirst ? [{ type: 'old_type', cnt_all: 2, cnt_period: 2 }] : [];
        return {
          bind() {
            return this;
          },
          async all() {
            return { results };
          },
        };
      },
    };
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    const body = await res.json();
    expect(body.availableTypes).toEqual(['old_type']);
    expect(body.typeLabels.old_type).toBeUndefined();
    expect(body.claimsByType.old_type).toBe(2);
  });

  it('BOT недоступен — fallback: availableTypes только из D1, labels пустые', async () => {
    let n = 0;
    const state = { prepareCount: 0 };
    const db = {
      prepare() {
        state.prepareCount++;
        const isFirst = n++ === 0;
        const results = isFirst ? [{ type: 'legacy_type', cnt_all: 1, cnt_period: 1 }] : [];
        return {
          bind() {
            return this;
          },
          async all() {
            return { results };
          },
        };
      },
    };
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot(BOT_CONFIG, false);

    const res = await worker.fetch(req('/api/metrics/summary?period=7d'), env);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.availableTypes).toEqual(['legacy_type']);
    expect(body.typeLabels).toEqual({});
    expect(body.fixedTypes).toEqual([]);
    expect(body.limits).toEqual({});
    expect(body.statuses).toEqual({});
  });

  it('timeseries: типы берутся из config + D1', async () => {
    const state = { prepareCount: 0 };
    const db = {
      prepare() {
        state.prepareCount++;
        const results = [{ day: '2026-11-30', discount_type: 'percent20', cnt: 3 }];
        return {
          bind() {
            return this;
          },
          async all() {
            return { results };
          },
        };
      },
    };
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/timeseries?period=7d'), env);
    const body = await res.json();
    expect(body.types).toEqual(['percent20']);
  });

  it('users: by_type содержит ключи всех известных типов', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = makeBot();

    const res = await worker.fetch(req('/api/metrics/users?period=7d&limit=5'), env);
    const body = await res.json();
    expect(Object.keys(body.by_type).sort()).toEqual([
      'first_wave_price',
      'minimal_price',
      'percent20',
    ]);
  });
});

describe('dashboard worker: health с Telegram и конфигурацией', () => {
  it('health обогащается telegram и config через service binding BOT', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    const telegram = {
      status: 'ok',
      reason: 'доставка идёт',
      actualUrl: 'https://bot',
      pending: 0,
      secretConfigured: true,
    };
    const config = {
      status: 'ok',
      mode: 'Agreemod',
      currentYear: 2026,
      lists: { org: 1, hr: 2, volunteer: 3 },
    };
    const configHealth = {
      status: 'ok',
      mode: 'Agreemod',
      currentYear: 2026,
      agreemodUrl: 'https://agreemod.example/api',
      agreemodStatus: 'Доступен',
    };
    env.BOT = {
      fetch: async (url) => {
        if (url.includes('/health/telegram'))
          return new Response(JSON.stringify(telegram), { status: 200 });
        if (url.includes('/api/config'))
          return new Response(JSON.stringify(config), { status: 200 });
        if (url.includes('/health/config'))
          return new Response(JSON.stringify(configHealth), { status: 200 });
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      },
    };

    const res = await worker.fetch(req('/api/metrics/health'), env);
    const body = await res.json();
    expect(body.workerOk).toBe(true);
    expect(body.telegram.status).toBe('ok');
    expect(body.config.mode).toBe('Agreemod');
    expect(body.config.lists.volunteer).toBe(3);
    expect(body.configHealth.agreemodStatus).toBe('Доступен');
  });

  it('если BOT недоступен — telegram и config отсутствуют, но health 200', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = {
      fetch: async (url) => {
        if (url.includes('/health/telegram')) throw new Error('timeout');
        if (url.includes('/api/config')) throw new Error('timeout');
        if (url.includes('/health/config')) throw new Error('timeout');
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      },
    };

    const res = await worker.fetch(req('/api/metrics/health'), env);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.telegram).toBeUndefined();
    expect(body.config).toBeUndefined();
    expect(body.configHealth).toBeUndefined();
  });
});
