#!/usr/bin/env node

/**
 * Backfill user.role для исторических пользователей.
 *
 * Используется после деплоя refactor/d1-exact-metrics для установки
 * ролей пользователям, которые already получили промокоды, но ещё
 * не аутентифицировались после добавления колонки role.
 *
 * Использование:
 *   # 1. Выгрузить пользователей с пустыми ролями
 *   npx wrangler d1 execute promocode-bot-db-production \
 *     --command "SELECT user_id, username FROM \"user\" \
 *       WHERE (role IS NULL OR role = '') \
 *         AND EXISTS (SELECT 1 FROM log_code_usage WHERE user_id = \"user\".user_id)" \
 *     --json > /tmp/users.json
 *
 *   # 2. Запустить backfill (выводит SQL UPDATE statements)
 *   export AGREEMOD_URL=... AGREEMOD_LOGIN=... AGREEMOD_PASSWORD=...
 *   node scripts/backfill-roles.mjs /tmp/users.json > /tmp/backfill.sql
 *
 *   # 3. Применить
 *   npx wrangler d1 execute promocode-bot-db-production --file /tmp/backfill.sql
 *
 * Аргументы:
 *   <users.json>  — JSON-файл с массивом { user_id, username }
 *   --vars <path> — опционально: файл с AGREEMOD_URL/LOGIN/PASSWORD (fallback к env)
 *   --dry-run     — только вывести, без генерации SQL
 */

import { readFileSync } from 'node:fs';

// ─── Роли (копия логики из src/logic.ts) ───

const ORG_STATUSES = ['организатор', 'бригадир', 'зам. руководителя'];
const VOLUNTEER_STATUSES = [
  'волонтёр',
  'волонтёр нефед. локации',
  'медик',
  'лектор',
  'лидер нефед. локации',
];
const HR_DIRECTION_UUID = '5597c445-8212-4852-a73a-237fe0afb812';
const CURRENT_YEAR = 2026;

function roleFromAgreemod(contact) {
  const parts = (contact.participations ?? []).filter((p) => p.year === CURRENT_YEAR);
  if (parts.length === 0) return null;

  const orgSet = new Set(ORG_STATUSES.map((s) => s.toLowerCase()));
  const volSet = new Set(VOLUNTEER_STATUSES.map((s) => s.toLowerCase()));

  for (const p of parts) {
    if (orgSet.has((p.role ?? '').toLowerCase())) return 'org';
  }
  for (const p of parts) {
    if (volSet.has((p.role ?? '').toLowerCase())) {
      if (
        HR_DIRECTION_UUID &&
        (p.direction_uuid ?? '').toLowerCase() === HR_DIRECTION_UUID.toLowerCase()
      ) {
        return 'hr';
      }
      return 'volunteer';
    }
  }
  return null;
}

// ─── Парсинг аргументов ───

const args = process.argv.slice(2);
const usersPath = args.find((a) => !a.startsWith('--'));
const varsFlagIndex = args.indexOf('--vars');
const varsPath = varsFlagIndex !== -1 ? args[varsFlagIndex + 1] : null;
const dryRun = args.includes('--dry-run');

if (!usersPath) {
  console.error(
    'Использование: node scripts/backfill-roles.mjs <users.json> [--vars <file>] [--dry-run]'
  );
  process.exit(1);
}

// ─── Чтение кредов Agreemod ───
// Источник по умолчанию — переменные окружения (как в интеграционных тестах):
//   export AGREEMOD_URL=... AGREEMOD_LOGIN=... AGREEMOD_PASSWORD=...
// Опциональный --vars <file> читает креды из файла (устаревший путь, для совместимости).

function parseVars(filePath) {
  try {
    const content = readFileSync(filePath, 'utf-8');
    const vars = {};
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex === -1) continue;
      const key = trimmed.slice(0, eqIndex).trim();
      const value = trimmed.slice(eqIndex + 1).trim();
      vars[key] = value;
    }
    return vars;
  } catch {
    console.error(`Не удалось прочитать файл: ${filePath}`);
    process.exit(1);
  }
}

const fileVars = varsPath ? parseVars(varsPath) : {};
const AGREEMOD_URL = process.env.AGREEMOD_URL ?? fileVars.AGREEMOD_URL;
const AGREEMOD_LOGIN = process.env.AGREEMOD_LOGIN ?? fileVars.AGREEMOD_LOGIN;
const AGREEMOD_PASSWORD = process.env.AGREEMOD_PASSWORD ?? fileVars.AGREEMOD_PASSWORD;

if (!AGREEMOD_URL || !AGREEMOD_LOGIN || !AGREEMOD_PASSWORD) {
  console.error(
    'Ошибка: задайте AGREEMOD_URL, AGREEMOD_LOGIN, AGREEMOD_PASSWORD в окружении (или через --vars <file>)'
  );
  process.exit(1);
}

// ─── Чтение users.json ───

let users;
try {
  users = JSON.parse(readFileSync(usersPath, 'utf-8'));
  if (!Array.isArray(users)) {
    // wrangler d1 execute --json может возвращать { results: [...] }
    users = users.results ?? [];
  }
} catch {
  console.error(`Не удалось прочитать или распарсить: ${usersPath}`);
  process.exit(1);
}

if (users.length === 0) {
  console.log('-- Нет пользователей с пустыми ролями.');
  process.exit(0);
}

console.log(`-- Найдено пользователей: ${users.length}\n`);

// ─── Backfill ───

let updated = 0;
let skipped = 0;
let errors = 0;

for (const u of users) {
  const userId = u.user_id ?? u.userId;
  const username = (u.username ?? '').toLowerCase();

  if (!userId || !username) {
    skipped++;
    continue;
  }

  try {
    const auth = btoa(`${AGREEMOD_LOGIN}:${AGREEMOD_PASSWORD}`);
    const url = new URL(
      'contacts/search',
      AGREEMOD_URL.endsWith('/') ? AGREEMOD_URL : `${AGREEMOD_URL}/`
    );
    url.searchParams.set('telegram', username);
    url.searchParams.set('year', String(CURRENT_YEAR));

    const response = await fetch(url.toString(), {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      console.error(`-- ${username} (${userId}): Agreemod вернул ${response.status}`);
      errors++;
      continue;
    }

    const body = await response.json();
    if (!body || !body.uuid) {
      console.log(`-- ${username} (${userId}): не найден в Agreemod`);
      skipped++;
      continue;
    }

    const role = roleFromAgreemod(body);
    if (!role) {
      console.log(`-- ${username} (${userId}): роль не определена`);
      skipped++;
      continue;
    }

    if (dryRun) {
      console.log(`-- ${username} (${userId}): → ${role}`);
    } else {
      console.log(`UPDATE "user" SET role = '${role}' WHERE user_id = ${userId};`);
    }
    updated++;
  } catch (e) {
    console.error(`-- ${username} (${userId}): ошибка ${e.message}`);
    errors++;
  }
}

console.log(`\n-- Готово. Обновлено: ${updated}, пропущено: ${skipped}, ошибок: ${errors}`);
