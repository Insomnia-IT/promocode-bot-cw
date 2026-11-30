/**
 * Worker дашборда Insomnia Promocode Bot.
 *
 * Читает метрики напрямую из D1 (без прокси на бот-Worker).
 * Статус бота пингуется через service binding env.BOT (внешний fetch
 * с workers.dev на workers.dev Cloudflare блокирует ошибкой 1042).
 *
 * Статические файлы (index.html, app.js) лежат в dashboard/public и
 * отдаются через биндинг ASSETS (Workers static assets). Через
 * `run_worker_first: ["/api/*"]` воркер получает только API-запросы,
 * остальное Cloudflare отдаёт напрямую; env.ASSETS.fetch — fallback
 * для SPA-маршрутов.
 */

const ERROR_CONDITIONS = `(
  (event_type = 'auth' AND result IN ('error', 'not_found', 'denied', 'no_username'))
  OR (event_type = 'claim' AND result IN ('no_codes', 'limit_exceeded'))
  OR (event_type = 'system_error' AND result = 'error')
)`;

/**
 * Бизнес-конфиг бота (GET /api/config через service binding).
 *
 * Типы скидок и лимиты — единый источник истины в app.config.ts бота,
 * дашборд их не дублирует. При недоступности бота возвращает null —
 * вызывающий код переходит на типы из D1 (fallback).
 */
async function getBusinessConfig(env) {
  if (!env.BOT) return null;
  try {
    const resp = await env.BOT.fetch('https://bot/api/config', {
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const config = await resp.json();
    if (!Array.isArray(config?.discountTypes)) return null;
    return config;
  } catch (e) {
    console.error(
      JSON.stringify({
        event: 'bot_config_error',
        error: e instanceof Error ? e.message : String(e),
      })
    );
    return null;
  }
}

/**
 * Собирает карту подписей типов из конфига бота.
 * Типы без записи в конфиге (старые, удалённые) подписи не получают —
 * фронтенд показывает их id.
 */
function buildTypeLabels(businessConfig) {
  const labels = {};
  if (!businessConfig) return labels;
  for (const dt of businessConfig.discountTypes) {
    labels[dt.id] = dt.discountName;
  }
  return labels;
}

function timeLowerBound(period) {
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

async function queryD1(db, sql, ...bindings) {
  try {
    // bind() возвращает НОВЫЙ statement, а не мутирует текущий —
    // результат обязательно нужно присвоить, иначе параметры не свяжутся.
    const stmt = bindings.length > 0 ? db.prepare(sql).bind(...bindings) : db.prepare(sql);
    const result = await stmt.all();
    return result.results ?? [];
  } catch (e) {
    const truncated = sql.length > 200 ? `${sql.slice(0, 200)}...` : sql;
    console.error(
      JSON.stringify({
        event: 'd1_query_error',
        sql: truncated,
        error: e.message ?? String(e),
      })
    );
    return [];
  }
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * TTL кэша (в секундах) для каждого кэшируемого API-эндпоинта.
 * summary/timeseries/users обновляются раз в 15 минут, health/errors — раз в 5.
 * Эндпоинты, отсутствующие в карте, не кэшируются.
 */
const CACHE_TTL = {
  '/api/metrics/summary': 900,
  '/api/metrics/timeseries': 900,
  '/api/metrics/users': 900,
  '/api/metrics/health': 300,
  '/api/metrics/errors': 300,
};

/**
 * Отдаёт закэшированный ответ, если он есть и не истёк; иначе вызывает
 * handler, кэширует успешный (200) ответ и возвращает его.
 *
 * Cache API (caches.default) доступен на free tier. При любой ошибке кэша
 * (недоступен, put/match упал) происходит прозрачный fallback на прямой
 * вызов handler — кэш не является обязательным для работы.
 *
 * @param {Request} request — исходный запрос (используется его URL как ключ).
 * @param {number} ttl — время жизни кэша в секундах.
 * @param {() => Promise<Response>} handler — обработчик, дающий свежий ответ.
 * @returns {Promise<Response>} ответ из кэша или свежий.
 */
async function withCache(request, ttl, handler) {
  const cache = caches.default;
  const cacheKey = new Request(request.url, { method: 'GET' });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  } catch {
    // Кэш недоступен — идём напрямую к handler.
  }

  const res = await handler();
  if (res.status === 200) {
    const headers = new Headers(res.headers);
    headers.set('Cache-Control', `public, max-age=${ttl}`);
    const toCache = new Response(res.body, { status: res.status, headers });
    try {
      await cache.put(cacheKey, toCache.clone());
    } catch {
      // Не удалось закэшировать — не критично, отдаём свежий ответ.
    }
    return toCache;
  }
  return res;
}

/**
 * Маршрутизирует запрос к нужному обработчику метрик или отдаёт статику.
 * Вынесено из fetch, чтобы оборачивать только кэшируемые API-маршруты.
 *
 * @param {Request} request — входящий запрос.
 * @param {Env} env — биндинги воркера (DB, BOT, ASSETS).
 * @param {URL} url — разобранный URL запроса.
 * @returns {Promise<Response>} ответ воркера.
 */
async function routeRequest(request, env, url) {
  try {
    if (url.pathname === '/api/metrics/summary') return summary(env.DB, url, env);
    if (url.pathname === '/api/metrics/timeseries') return timeseries(env.DB, url, env);
    if (url.pathname === '/api/metrics/users') return users(env.DB, url, env);
    if (url.pathname === '/api/metrics/health') return health(env.DB, env);
    if (url.pathname === '/api/metrics/errors') {
      if (url.searchParams.get('grouped') === '1') return errorsGrouped(env.DB, url);
      return errorsFlat(env.DB, url);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return json(500, { error: msg });
  }

  return env.ASSETS.fetch(request);
}

async function summary(db, url, env) {
  const period = url.searchParams.get('period') ?? '7d';
  const lower = timeLowerBound(period);
  const businessConfig = await getBusinessConfig(env);

  // Консолидация: 5 запросов вместо 9 за счёт условной агрегации
  // (период + всё время в одном запросе через SUM(CASE WHEN ...)).
  // lower — фиксированное SQL-выражение из timeLowerBound (не ввод
  // пользователя), поэтому интерполируется в текст запроса, а не биндится:
  // как связанный параметр datetime('now',...) не вычислялось бы, и
  // сравнение claimed_dt >= 'datetime(...)' всегда давало ложь.
  const [typeRows, roleRows, codesRows, archivedRows, uniqueRows] = await Promise.all([
    queryD1(
      db,
      `SELECT code_type AS type,
         COUNT(*) AS cnt_all,
         SUM(CASE WHEN claimed_dt >= ${lower} THEN 1 ELSE 0 END) AS cnt_period,
         COUNT(DISTINCT user_id) AS users_all,
         COUNT(DISTINCT CASE WHEN claimed_dt >= ${lower} THEN user_id END) AS users_period
       FROM log_code_usage GROUP BY code_type`
    ),
    queryD1(
      db,
      `SELECT u.role AS role,
         COUNT(DISTINCT lcu.user_id) AS cnt_all,
         COUNT(DISTINCT CASE WHEN lcu.claimed_dt >= ${lower} THEN lcu.user_id END) AS cnt_period
       FROM log_code_usage lcu JOIN "user" u ON u.user_id = lcu.user_id
       WHERE u.role IS NOT NULL AND u.role != '' GROUP BY u.role`
    ),
    queryD1(
      db,
      `SELECT c.type AS key,
         COUNT(*) AS cnt_total,
         SUM(CASE WHEN c.used_dt IS NULL THEN 1 ELSE 0 END) AS cnt_remaining
       FROM code c WHERE c.type != 'archived' GROUP BY c.type`
    ),
    queryD1(
      db,
      `SELECT COALESCE(original_type, 'unknown') AS key, COUNT(*) AS cnt FROM code WHERE type = 'archived' GROUP BY key`
    ),
    queryD1(
      db,
      `SELECT COUNT(DISTINCT user_id) AS cnt_all,
         COUNT(DISTINCT CASE WHEN claimed_dt >= ${lower} THEN user_id END) AS cnt_period
       FROM log_code_usage`
    ),
  ]);

  let totalClaims = 0;
  let totalClaimsAllTime = 0;
  const claimsByType = {};
  const claimsByTypeAllTime = {};
  const typeSet = new Set();
  for (const r of typeRows) {
    const t = String(r.type ?? '');
    const cntAll = Number(r.cnt_all ?? 0);
    const cntPeriod = Number(r.cnt_period ?? 0);
    claimsByTypeAllTime[t] = cntAll;
    claimsByType[t] = cntPeriod;
    totalClaims += cntPeriod;
    totalClaimsAllTime += cntAll;
    typeSet.add(t);
  }

  const uniqueUsersByRole = {};
  const uniqueUsersByRoleAllTime = {};
  for (const r of roleRows) {
    const role = String(r.role ?? '');
    uniqueUsersByRoleAllTime[role] = Number(r.cnt_all ?? 0);
    uniqueUsersByRole[role] = Number(r.cnt_period ?? 0);
  }

  let codesRemainingTotal = 0;
  const codesRemainingByType = {};
  let codesTotalAll = 0;
  const codesTotalByType = {};
  for (const r of codesRows) {
    const key = String(r.key ?? '');
    const remaining = Number(r.cnt_remaining ?? 0);
    const total = Number(r.cnt_total ?? 0);
    codesRemainingByType[key] = remaining;
    codesRemainingTotal += remaining;
    codesTotalByType[key] = total;
    codesTotalAll += total;
    typeSet.add(key);
  }

  let archived = 0;
  const archivedByType = {};
  for (const r of archivedRows) {
    const key = String(r.key ?? 'unknown');
    const cnt = Number(r.cnt ?? 0);
    archivedByType[key] = cnt;
    archived += cnt;
  }

  // Все известные типы: из конфига бота + из D1 (включая старые, удалённые
  // из конфига — они остаются видимыми в статистике). archived — технический
  // тип БД, пользователем не является, в списки не попадает.
  const configTypeIds = businessConfig ? businessConfig.discountTypes.map((dt) => dt.id) : [];
  const typeUniverse = Array.from(new Set([...configTypeIds, ...typeSet])).filter(
    (t) => t && t !== 'archived'
  );
  const availableTypes = typeUniverse.filter((id) => typeSet.has(id));
  const typeLabels = buildTypeLabels(businessConfig);
  const fixedTypes = businessConfig
    ? businessConfig.discountTypes.filter((dt) => dt.category === 'fixed').map((dt) => dt.id)
    : [];
  const limits = businessConfig?.limits ?? {};
  const statuses = businessConfig?.statuses ?? {};

  const uniqueUsers = Number(uniqueRows[0]?.cnt_period ?? 0);
  const uniqueUsersAllTime = Number(uniqueRows[0]?.cnt_all ?? 0);

  return json(200, {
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
    limits,
    statuses,
  });
}

async function timeseries(db, url, env) {
  const period = url.searchParams.get('period') ?? '7d';
  const lower = timeLowerBound(period);
  const businessConfig = await getBusinessConfig(env);
  const granularity = period === '24h' ? 'hour' : 'day';
  const dateExpr =
    granularity === 'hour'
      ? "strftime('%Y-%m-%d %H:00:00', claimed_dt)"
      : "strftime('%Y-%m-%d', claimed_dt)";

  const rows = await queryD1(
    db,
    `SELECT ${dateExpr} AS day, code_type AS discount_type, COUNT(*) AS cnt FROM log_code_usage WHERE claimed_dt >= ${lower} GROUP BY day, discount_type ORDER BY day ASC`
  );

  const allTypes = new Set();
  for (const row of rows) {
    const type = String(row.discount_type ?? '');
    if (type) allTypes.add(type);
  }
  const configTypeIds = businessConfig ? businessConfig.discountTypes.map((dt) => dt.id) : [];
  const types = Array.from(new Set([...configTypeIds, ...allTypes])).filter((id) =>
    allTypes.has(id)
  );

  const bySlot = new Map();
  const slotLabels = new Map();
  for (const row of rows) {
    const raw = String(row.day ?? '');
    if (!raw) continue;
    const key = granularity === 'hour' ? raw.substring(0, 13) : raw.substring(0, 10);
    const label = granularity === 'hour' ? raw.substring(11, 16) : key;
    if (!bySlot.has(key)) bySlot.set(key, {});
    const entry = bySlot.get(key);
    const type = String(row.discount_type ?? '');
    const cnt = Number(row.cnt ?? 0);
    entry[type] = (entry[type] ?? 0) + cnt;
    slotLabels.set(key, label);
  }

  const points = Array.from(bySlot.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, values]) => ({ date, label: slotLabels.get(date) ?? date, ...values }));

  return json(200, { types, points, granularity });
}

async function users(db, url, env) {
  const period = url.searchParams.get('period') ?? '7d';
  const limit = Number(url.searchParams.get('limit')) || 5;
  const typeFilter = url.searchParams.get('type') ?? '';
  const lower = timeLowerBound(period);
  const safeLimit = Math.min(limit, 50);
  const businessConfig = await getBusinessConfig(env);
  const typeNames = businessConfig ? businessConfig.discountTypes.map((dt) => dt.id) : [];

  // Один запрос вместо двух: период и всё время считаются вместе
  // через условную агрегацию (cnt — за период, cnt_all — за всё время).
  // lower интерполируется в SQL (фиксированное выражение, не ввод
  // пользователя) — как параметр datetime('now',...) не вычислялся бы.
  const rows = await queryD1(
    db,
    `SELECT lcu.user_id, u.username, lcu.code_type,
       COUNT(*) AS cnt_all,
       SUM(CASE WHEN lcu.claimed_dt >= ${lower} THEN 1 ELSE 0 END) AS cnt
     FROM log_code_usage lcu LEFT JOIN "user" u ON u.user_id = lcu.user_id
     GROUP BY lcu.user_id, lcu.code_type`
  );

  const userTotals = new Map();
  const userByType = new Map();
  const userNames = new Map();
  const allTimeUserType = new Map();

  for (const r of rows) {
    const uid = Number(r.user_id ?? 0);
    if (!uid) continue;
    const type = String(r.code_type ?? '');
    const cnt = Number(r.cnt ?? 0);
    const cntAll = Number(r.cnt_all ?? 0);
    // all-time фиксируем для всех строк (нужно для claimsAllTime и by_type),
    // но в period-структуры (userTotals/userByType) попадают только те,
    // у кого есть выдачи за период — так total_users и лидеры совпадают
    // с прежним поведением (раньше period-запрос фильтровал по claimed_dt).
    allTimeUserType.set(`${uid}:${type}`, cntAll);
    if (cnt > 0) {
      userTotals.set(uid, (userTotals.get(uid) ?? 0) + cnt);
      if (!userByType.has(uid)) userByType.set(uid, new Map());
      userByType.get(uid).set(type, cnt);
      if (!userNames.has(uid)) userNames.set(uid, String(r.username ?? uid));
    }
  }

  const uniqueUsers = userTotals.size;

  let topEntries = Array.from(userTotals.entries());
  if (typeFilter) topEntries = topEntries.filter(([uid]) => userByType.get(uid)?.has(typeFilter));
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
      claimsAllTime: 0,
    };
  });

  for (const entry of top) {
    let allTime = 0;
    const typeMap = userByType.get(entry.user_id);
    if (typeMap) {
      for (const t of typeMap.keys()) allTime += allTimeUserType.get(`${entry.user_id}:${t}`) ?? 0;
    }
    entry.claimsAllTime = allTime;
  }

  const typeUniverse = Array.from(
    new Set([...typeNames, ...Array.from(userByType.values()).flatMap((m) => Array.from(m.keys()))])
  );
  const byType = {};
  for (const tn of typeUniverse) {
    const leaders = [];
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

  return json(200, { period, total_users: uniqueUsers, top, by_type: byType });
}

async function health(db, env) {
  const [errors, spam] = await Promise.all([
    queryD1(
      db,
      "SELECT COUNT(*) AS cnt FROM log_event WHERE result = 'error' AND created_dt >= datetime('now', '-24 hours')"
    ),
    queryD1(
      db,
      "SELECT COUNT(*) AS cnt FROM log_event WHERE event_type = 'spam' AND created_dt >= datetime('now', '-24 hours')"
    ),
  ]);

  const systemErrors = Number(errors[0]?.cnt ?? 0);
  const spamTriggers = Number(spam[0]?.cnt ?? 0);

  const result = {
    systemErrors,
    spamTriggers,
    workerOk: true,
    hasErrors: false,
    status: 'healthy',
  };

  // Ping бот-Worker за статусом (service binding, без внешнего HTTP)
  if (env.BOT) {
    try {
      const resp = await env.BOT.fetch('https://bot/health', {
        signal: AbortSignal.timeout(5000),
      });
      result.workerStatus = resp.status;
      if (!resp.ok) {
        result.workerOk = false;
        result.status = 'degraded';
      }
    } catch (e) {
      result.workerOk = false;
      result.workerStatus = 0;
      result.workerError = e instanceof Error ? e.message : String(e);
      result.status = 'unreachable';
    }

    // Состояние webhook Telegram — через тот же service binding.
    const telegram = await env.BOT.fetch('https://bot/health/telegram', {
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (telegram) result.telegram = telegram;

    // Конфигурация и статусы — из /api/config (бизнес-конфиг, без сетевых проб).
    // Agreemod-статус — из /health/config (health-диагностика с пробой API).
    const [business, healthConfig] = await Promise.all([
      env.BOT.fetch('https://bot/api/config', { signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      env.BOT.fetch('https://bot/health/config', { signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    if (business) result.config = business;
    if (healthConfig) result.configHealth = healthConfig;
  }

  // Check last 10 significant events
  const events = await queryD1(
    db,
    `SELECT result FROM log_event WHERE ${ERROR_CONDITIONS} ORDER BY id DESC LIMIT 10`
  );
  result.hasErrors = events.some((r) => r.result === 'error');
  if (result.status === 'healthy' && result.hasErrors) result.status = 'degraded';

  return json(200, result);
}

async function errorsGrouped(db, url) {
  const period = url.searchParams.get('period') ?? '7d';
  const lower = timeLowerBound(period);
  const rows = await queryD1(
    db,
    `SELECT event_type, detail, result, COUNT(*) AS cnt, MAX(created_dt) AS last_seen, MIN(created_dt) AS first_seen FROM log_event WHERE ${ERROR_CONDITIONS} AND created_dt >= ${lower} GROUP BY event_type, detail, result ORDER BY last_seen DESC`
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
  return json(200, { groups, total });
}

async function errorsFlat(db, url) {
  const period = url.searchParams.get('period') ?? '7d';
  const limit = Number(url.searchParams.get('limit')) || 50;
  const safeLimit = Math.min(limit, 200);
  const type = url.searchParams.get('type') ?? '';
  const resultFilter = url.searchParams.get('result') ?? '';
  const detail = url.searchParams.get('detail') ?? '';

  const conditions = [ERROR_CONDITIONS];
  conditions.push(`created_dt >= ${timeLowerBound(period)}`);
  const bindings = [];

  if (type) {
    conditions.push('event_type = ?');
    bindings.push(type);
  }
  if (resultFilter) {
    conditions.push('result = ?');
    bindings.push(resultFilter);
  }
  if (detail) {
    conditions.push('detail = ?');
    bindings.push(detail);
  }

  bindings.push(safeLimit);
  const rows = await queryD1(
    db,
    `SELECT created_dt AS timestamp, event_type, role, detail, result, user_id, username FROM log_event WHERE ${conditions.join(' AND ')} ORDER BY created_dt DESC LIMIT ?`,
    ...bindings
  );

  const errors = rows.map((r) => ({
    timestamp: r.timestamp,
    event_type: r.event_type,
    role: r.role,
    detail: r.detail,
    result: r.result,
    username: r.username ?? '',
    user_id: r.user_id ?? 0,
  }));

  return json(200, { errors });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ttl = CACHE_TTL[url.pathname];
    // Ручное обновление из UI (nocache=1) обходит кэш и идёт прямо в D1.
    if (ttl === undefined || url.searchParams.get('nocache') === '1') {
      return routeRequest(request, env, url);
    }
    return withCache(request, ttl, () => routeRequest(request, env, url));
  },
};
