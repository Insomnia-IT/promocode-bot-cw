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
function makeDb() {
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

describe('dashboard worker: health с Telegram и конфигурацией', () => {
  it('health обогащается telegram и config через service binding BOT', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    const telegram = {
      status: 'ok',
      reason: 'доставка идёт',
      actualUrl: 'https://bot',
      expectedUrl: 'https://bot',
      pending: 0,
      secretConfigured: true,
    };
    const config = {
      status: 'ok',
      mode: 'Agreemod',
      currentYear: 2026,
      lists: { org: 1, hr: 2, volunteer: 3 },
    };
    env.BOT = {
      fetch: async (url) => {
        if (url.includes('/health/telegram'))
          return new Response(JSON.stringify(telegram), { status: 200 });
        if (url.includes('/health/config'))
          return new Response(JSON.stringify(config), { status: 200 });
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      },
    };

    const res = await worker.fetch(req('/api/metrics/health'), env);
    const body = await res.json();
    expect(body.workerOk).toBe(true);
    expect(body.telegram.status).toBe('ok');
    expect(body.config.mode).toBe('Agreemod');
    expect(body.config.lists.volunteer).toBe(3);
  });

  it('если BOT недоступен для telegram — поле telegram отсутствует, но health 200', async () => {
    const { db } = makeDb();
    const cache = makeCache();
    const env = makeEnv(db, cache);
    env.BOT = {
      fetch: async (url) => {
        if (url.includes('/health/telegram')) throw new Error('timeout');
        if (url.includes('/health/config')) throw new Error('timeout');
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      },
    };

    const res = await worker.fetch(req('/api/metrics/health'), env);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.telegram).toBeUndefined();
    expect(body.config).toBeUndefined();
  });
});
