#!/usr/bin/env node
/**
 * Генерирует детерминированный набор тестовых данных для dev-D1.
 *
 * Зачем генератор, а не импорт реального дампа: dev-среда не должна содержать
 * реальные ники/данные. Генератор с фиксированным seed даёт воспроизводимый
 * правдоподобный набор (коды, юзеры с ролями, выдачи, события) для дашборда.
 *
 * Масштаб — ~1/10 от production: ~130 кодов, 16 юзеров, ~53 выдачи.
 *
 * Использование:
 *   node scripts/seed-dev.mjs                 # печатает SQL в stdout
 *   node scripts/seed-dev.mjs > seed.sql      # сохранить
 *   node scripts/seed-dev.mjs --apply         # применить к dev-D1 (нужен inject)
 *
 * Данные синтетические: user1..userN, коды DEV-0001.., без реальных ников.
 */

import { execFileSync } from 'node:child_process';

const APPLY = process.argv.includes('--apply');

// ─── Детерминированный PRNG (mulberry32) — одинаковый seed = одинаковые данные ───
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261128);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

// ─── Параметры масштаба (~1/10 прода) ───
const USER_COUNT = 16;
const CODES_PER_TYPE = { percent20: 50, first_wave_price: 30, minimal_price: 50 };
const CLAIMS_COUNT = 53;
const ROLES = ['org', 'volunteer', 'volunteer', 'volunteer', 'hr']; // org/hr реже

const TYPE_IDS = Object.keys(CODES_PER_TYPE);

function sqlStr(v) {
  return `'${String(v).replace(/'/g, "''")}'`;
}

const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

const lines = [];
// Схема (IF NOT EXISTS — безопасно; совпадает с src/db.ts SCHEMA_STATEMENTS).
lines.push(
  `CREATE TABLE IF NOT EXISTS "user" (user_id BIGINT PRIMARY KEY, username TEXT, name TEXT, role TEXT DEFAULT '', created_dt TEXT, updated_dt TEXT);`
);
lines.push(
  'CREATE TABLE IF NOT EXISTS code (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, amount INTEGER, type TEXT NOT NULL, created_by BIGINT, create_dt TEXT, used_by BIGINT, used_dt TEXT);'
);
lines.push(
  'CREATE TABLE IF NOT EXISTS log_code_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT, code_id INTEGER, code_type TEXT, claimed_dt TEXT);'
);
lines.push(
  `CREATE TABLE IF NOT EXISTS log_event (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id BIGINT, event_type TEXT NOT NULL, role TEXT DEFAULT '', detail TEXT DEFAULT '', result TEXT DEFAULT '', username TEXT DEFAULT '', created_dt TEXT NOT NULL);`
);

// Юзеры (синтетика).
const users = [];
for (let i = 1; i <= USER_COUNT; i++) {
  const userId = 100000 + i;
  const username = `dev_user${i}`;
  const role = pick(ROLES);
  users.push({ userId, username, role });
  lines.push(
    `INSERT INTO "user" (user_id, username, name, role, created_dt, updated_dt) VALUES (${userId}, ${sqlStr(username)}, ${sqlStr(`Dev User ${i}`)}, ${sqlStr(role)}, ${sqlStr(daysAgo(60))}, ${sqlStr(daysAgo(30))});`
  );
}

// Коды.
let codeId = 1;
const codesByType = {};
for (const [type, count] of Object.entries(CODES_PER_TYPE)) {
  codesByType[type] = [];
  for (let i = 0; i < count; i++) {
    const code = `DEV-${String(codeId).padStart(4, '0')}`;
    codesByType[type].push({ id: codeId, code });
    lines.push(
      `INSERT INTO code (id, code, amount, type, created_by, create_dt) VALUES (${codeId}, ${sqlStr(code)}, 1, ${sqlStr(type)}, ${users[0].userId}, ${sqlStr(daysAgo(45))});`
    );
    codeId++;
  }
}

// Выдачи (используем свободные коды, помечаем used_by/used_dt + log_code_usage).
let claims = 0;
for (const type of TYPE_IDS) {
  const pool = codesByType[type];
  for (const c of pool) {
    if (claims >= CLAIMS_COUNT) break;
    if (rand() < 0.5) {
      const u = pick(users);
      const dt = daysAgo(Math.floor(rand() * 20));
      lines.push(
        `UPDATE code SET used_by = ${u.userId}, used_dt = ${sqlStr(dt)} WHERE id = ${c.id};`
      );
      lines.push(
        `INSERT INTO log_code_usage (user_id, code_id, code_type, claimed_dt) VALUES (${u.userId}, ${c.id}, ${sqlStr(type)}, ${sqlStr(dt)});`
      );
      claims++;
    }
  }
  if (claims >= CLAIMS_COUNT) break;
}

// События log_event (auth/command/claim) — для бейджа и журнала.
lines.push(
  `INSERT INTO log_event (user_id, event_type, role, detail, result, username, created_dt) VALUES (${users[0].userId}, 'auth', ${sqlStr(users[0].role)}, 'hardcoded', 'success', ${sqlStr(users[0].username)}, ${sqlStr(daysAgo(2))});`
);
lines.push(
  `INSERT INTO log_event (user_id, event_type, role, detail, result, username, created_dt) VALUES (${users[1].userId}, 'claim', ${sqlStr(users[1].role)}, 'percent20', 'success', ${sqlStr(users[1].username)}, ${sqlStr(daysAgo(1))});`
);
lines.push(
  `INSERT INTO log_event (user_id, event_type, role, detail, result, username, created_dt) VALUES (0, 'auth', '', 'hardcoded', 'not_found', 'dev_unknown', ${sqlStr(daysAgo(1))});`
);

const sql = lines.join('\n');

if (APPLY) {
  const tmp = `/tmp/seed-dev-${Date.now()}.sql`;
  execFileSync('bash', ['-c', `cat > ${tmp}`], { input: sql });
  execFileSync(
    'npx',
    [
      'wrangler',
      'd1',
      'execute',
      'promocode-bot-db-dev',
      '--env',
      'dev',
      '--remote',
      '--file',
      tmp,
    ],
    { stdio: 'inherit' }
  );
  console.log(`Seed applied: ${users.length} users, ${codeId - 1} codes, ${claims} claims.`);
} else {
  process.stdout.write(sql);
}
