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

const DISCOUNT_TYPES = [
  { id: 'percent20', discountName: '20%', category: 'percentage' },
  { id: 'first_wave_price', discountName: 'Цена первой волны (4095)', category: 'fixed' },
  { id: 'minimal_price', discountName: 'Минимальная цена (1575)', category: 'fixed' },
];

const ERROR_CONDITIONS = `(
  (event_type = 'auth' AND result IN ('error', 'not_found', 'denied', 'no_username'))
  OR (event_type = 'claim' AND result IN ('no_codes', 'limit_exceeded'))
  OR (event_type = 'system_error' AND result = 'error')
)`;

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

async function summary(db, url) {
  const period = url.searchParams.get('period') ?? '7d';
  const lower = timeLowerBound(period);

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
    queryD1(
      db,
      `SELECT code_type AS type, COUNT(*) AS cnt, COUNT(DISTINCT user_id) AS unique_users FROM log_code_usage WHERE claimed_dt >= ${lower} GROUP BY code_type`
    ),
    queryD1(
      db,
      'SELECT code_type AS type, COUNT(*) AS cnt, COUNT(DISTINCT user_id) AS unique_users FROM log_code_usage GROUP BY code_type'
    ),
    queryD1(
      db,
      `SELECT u.role, COUNT(DISTINCT lcu.user_id) AS cnt FROM log_code_usage lcu JOIN "user" u ON u.user_id = lcu.user_id WHERE lcu.claimed_dt >= ${lower} AND u.role IS NOT NULL AND u.role != '' GROUP BY u.role`
    ),
    queryD1(
      db,
      `SELECT u.role, COUNT(DISTINCT lcu.user_id) AS cnt FROM log_code_usage lcu JOIN "user" u ON u.user_id = lcu.user_id WHERE u.role IS NOT NULL AND u.role != '' GROUP BY u.role`
    ),
    queryD1(
      db,
      `SELECT c.type AS key, COUNT(*) AS cnt FROM code c WHERE c.used_dt IS NULL AND c.type != 'archived' GROUP BY c.type`
    ),
    queryD1(
      db,
      `SELECT c.type AS key, COUNT(*) AS cnt FROM code c WHERE c.type != 'archived' GROUP BY c.type`
    ),
    queryD1(
      db,
      `SELECT COALESCE(original_type, 'unknown') AS key, COUNT(*) AS cnt FROM code WHERE type = 'archived' GROUP BY key`
    ),
    queryD1(
      db,
      `SELECT COUNT(DISTINCT user_id) AS cnt FROM log_code_usage WHERE claimed_dt >= ${lower}`
    ),
    queryD1(db, 'SELECT COUNT(DISTINCT user_id) AS cnt FROM log_code_usage'),
  ]);

  let totalClaims = 0;
  const claimsByType = {};
  const typeSet = new Set();
  for (const r of periodRows) {
    const t = String(r.type ?? '');
    const cnt = Number(r.cnt ?? 0);
    claimsByType[t] = cnt;
    totalClaims += cnt;
    typeSet.add(t);
  }

  let totalClaimsAllTime = 0;
  const claimsByTypeAllTime = {};
  for (const r of allTimeRows) {
    const t = String(r.type ?? '');
    const cnt = Number(r.cnt ?? 0);
    claimsByTypeAllTime[t] = cnt;
    totalClaimsAllTime += cnt;
    typeSet.add(t);
  }

  const uniqueUsersByRole = {};
  for (const r of periodRoleRows) uniqueUsersByRole[String(r.role ?? '')] = Number(r.cnt ?? 0);
  const uniqueUsersByRoleAllTime = {};
  for (const r of allTimeRoleRows)
    uniqueUsersByRoleAllTime[String(r.role ?? '')] = Number(r.cnt ?? 0);

  let codesRemainingTotal = 0;
  const codesRemainingByType = {};
  for (const r of codesRows) {
    const key = String(r.key ?? '');
    const cnt = Number(r.cnt ?? 0);
    codesRemainingByType[key] = cnt;
    codesRemainingTotal += cnt;
    typeSet.add(key);
  }

  let codesTotalAll = 0;
  const codesTotalByType = {};
  for (const r of codesTotalRows) {
    const key = String(r.key ?? '');
    const cnt = Number(r.cnt ?? 0);
    codesTotalByType[key] = cnt;
    codesTotalAll += cnt;
  }

  let archived = 0;
  const archivedByType = {};
  for (const r of archivedRows) {
    const key = String(r.key ?? 'unknown');
    const cnt = Number(r.cnt ?? 0);
    archivedByType[key] = cnt;
    archived += cnt;
  }

  const availableTypes = DISCOUNT_TYPES.map((dt) => dt.id).filter((id) => typeSet.has(id));
  const typeLabels = {};
  for (const dt of DISCOUNT_TYPES) typeLabels[dt.id] = dt.discountName;
  const fixedTypes = DISCOUNT_TYPES.filter((dt) => dt.category === 'fixed').map((dt) => dt.id);

  const uniqueUsers = Number(uniquePeriodRows[0]?.cnt ?? 0);
  const uniqueUsersAllTime = Number(uniqueAllTimeRows[0]?.cnt ?? 0);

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
  });
}

async function timeseries(db, url) {
  const period = url.searchParams.get('period') ?? '7d';
  const lower = timeLowerBound(period);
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
  const types = DISCOUNT_TYPES.map((dt) => dt.id).filter((id) => allTypes.has(id));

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

async function users(db, url) {
  const period = url.searchParams.get('period') ?? '7d';
  const limit = Number(url.searchParams.get('limit')) || 5;
  const typeFilter = url.searchParams.get('type') ?? '';
  const lower = timeLowerBound(period);
  const safeLimit = Math.min(limit, 50);
  const typeNames = DISCOUNT_TYPES.map((dt) => dt.id);

  const allRows = await queryD1(
    db,
    `SELECT lcu.user_id, u.username, lcu.code_type, COUNT(*) AS cnt FROM log_code_usage lcu LEFT JOIN "user" u ON u.user_id = lcu.user_id WHERE lcu.claimed_dt >= ${lower} GROUP BY lcu.user_id, lcu.code_type`
  );
  const allTimeRows = await queryD1(
    db,
    'SELECT lcu.user_id, lcu.code_type, COUNT(*) AS cnt FROM log_code_usage lcu GROUP BY lcu.user_id, lcu.code_type'
  );

  const userTotals = new Map();
  const userByType = new Map();
  const userNames = new Map();

  for (const r of allRows) {
    const uid = Number(r.user_id ?? 0);
    if (!uid) continue;
    const type = String(r.code_type ?? '');
    const cnt = Number(r.cnt ?? 0);
    userTotals.set(uid, (userTotals.get(uid) ?? 0) + cnt);
    if (!userByType.has(uid)) userByType.set(uid, new Map());
    userByType.get(uid).set(type, cnt);
    if (!userNames.has(uid)) userNames.set(uid, String(r.username ?? uid));
  }

  const uniqueUsers = userTotals.size;

  const allTimeUserType = new Map();
  for (const r of allTimeRows) {
    const uid = Number(r.user_id ?? 0);
    if (!uid) continue;
    const key = `${uid}:${String(r.code_type ?? '')}`;
    allTimeUserType.set(key, Number(r.cnt ?? 0));
  }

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

  const byType = {};
  for (const tn of typeNames) {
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

    try {
      if (url.pathname === '/api/metrics/summary') return summary(env.DB, url);
      if (url.pathname === '/api/metrics/timeseries') return timeseries(env.DB, url);
      if (url.pathname === '/api/metrics/users') return users(env.DB, url);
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
  },
};
