#!/usr/bin/env node

/**
 * Переносит все исторические данные из Analytics Engine в D1 (log_event).
 *
 * Analytics Engine — append-only хранилище, которое было удалено из биндингов Worker.
 * Данные в нём всё ещё существуют и доступны через CF SQL API.
 * Этот скрипт читает все записи и генерирует SQL-файл для вставки в D1.
 *
 * Использование:
 *   export CF_ACCOUNT_ID=<account_id>
 *   export CF_ANALYTICS_TOKEN=<api_token>
 *   export AE_DATASET=promocode_bot_production_metrics  # опционально
 *   node scripts/migrate-ae-to-d1.mjs
 *   npx wrangler d1 execute promocode-bot-db-production --remote --file=migration.sql
 *
 * Внимание:
 *   - `timing` events теряют числовое значение (processing_ms),
 *     оно добавляется в detail: "xlsx_parse | 150ms"
 *   - `double1` (count, всегда 1) не переносится — log_event не хранит его
 *   - `double2` для non-timing событий игнорируется (0)
 */

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

const ACCOUNT_ID = process.env.CF_ACCOUNT_ID;
const API_TOKEN = process.env.CF_ANALYTICS_TOKEN;
const AE_DATASET = process.env.AE_DATASET; // если не задан — попробуем все варианты
const OUTPUT_FILE = process.env.OUTPUT_FILE || 'migration.sql';

const KNOWN_DATASETS = [
  'promocode_bot_production_metrics',
  'promocode_bot_metrics',
  'promocode_bot_staging_metrics',
];

if (!ACCOUNT_ID || !API_TOKEN) {
  console.error('Ошибка: задайте CF_ACCOUNT_ID и CF_ANALYTICS_TOKEN');
  console.error('  export CF_ACCOUNT_ID=<account_id>');
  console.error('  export CF_ANALYTICS_TOKEN=<api_token>');
  process.exit(1);
}

function escapeSql(val) {
  if (val === null || val === undefined) return 'NULL';
  const s = String(val).replace(/'/g, "''");
  return `'${s}'`;
}

function parseUserId(index1) {
  if (!index1 || index1 === '') return 'NULL';
  const n = Number(index1);
  return Number.isNaN(n) ? `'${index1}'` : String(Math.floor(n));
}

function mapRow(row) {
  const userId = parseUserId(row.index1);
  const eventType = row.blob1 || '';
  const role = row.blob2 || '';
  let detail = row.blob3 || '';
  const result = row.blob4 || '';
  const username = row.blob5 || '';
  // AE отдаёт timestamp в формате "YYYY-MM-DD HH:MM:SS" (через пробел, без зоны).
  // Приводим к каноническому ISO-формату (как new Date().toISOString() в рантайме),
  // чтобы log_event.created_dt был единообразен с остальными таблицами.
  const ts = row.timestamp
    ? new Date(`${row.timestamp.replace(' ', 'T')}Z`).toISOString()
    : new Date().toISOString();

  if (eventType === 'timing' && row.double2) {
    detail = detail ? `${detail} | ${row.double2}ms` : `${row.double2}ms`;
  }

  return `INSERT INTO log_event (user_id, event_type, role, detail, result, username, created_dt)
VALUES (${userId}, ${escapeSql(eventType)}, ${escapeSql(role)}, ${escapeSql(detail)}, ${escapeSql(result)}, ${escapeSql(username)}, ${escapeSql(ts)});`;
}

async function queryAE(dataset) {
  const sql = `SELECT timestamp, index1, blob1, blob2, blob3, blob4, blob5, double1, double2
FROM ${dataset};`;

  console.error(`📡 Запрос к AE dataset "${dataset}"...`);

  const url = `${CF_API_BASE}/accounts/${ACCOUNT_ID}/analytics_engine/sql`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_TOKEN}`,
      'Content-Type': 'text/plain',
    },
    body: sql,
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`AE API error ${res.status}: ${body}`);
  }

  const json = await res.json();

  if (!json || !Array.isArray(json.data)) {
    throw new Error(`Неожиданный формат ответа AE: ${JSON.stringify(json).slice(0, 300)}`);
  }

  const meta = json.meta || [];
  const columnNames = meta.map((col) => col.name);

  console.error(`📊 Получено ${json.data.length} записей`);
  if (json.data.length > 0) {
    const sample = json.data[0];
    console.error(
      `📋 Формат data: ${Array.isArray(sample) ? 'массив массивов' : 'массив объектов'}`
    );
    console.error(`📋 Первая запись: ${JSON.stringify(sample).slice(0, 300)}`);
  }

  const rows = json.data.map((values) => {
    if (Array.isArray(values)) {
      const obj = {};
      columnNames.forEach((name, i) => {
        obj[name] = values[i];
      });
      return obj;
    }
    return values;
  });

  console.error(`✅ Смаппировано ${rows.length} записей`);
  return rows;
}

async function main() {
  const datasets = AE_DATASET ? [AE_DATASET] : KNOWN_DATASETS;
  let rows = [];
  let usedDataset = '';

  for (const ds of datasets) {
    rows = await queryAE(ds);
    usedDataset = ds;
    if (rows.length > 0) break;
  }

  if (rows.length === 0) {
    if (AE_DATASET) {
      console.error(`✅ В "${AE_DATASET}" данных нет.`);
    } else {
      console.error(
        `✅ Ни в одном известном датасете данных нет. Просмотрены: ${KNOWN_DATASETS.join(', ')}`
      );
    }
    console.error('Миграция не требуется.');
    process.exit(0);
  }

  console.error(`📊 Получено ${rows.length} записей из "${usedDataset}"`);

  const fs = await import('node:fs');

  let count = 0;
  const stream = fs.createWriteStream(OUTPUT_FILE);
  stream.write('-- Migration from Analytics Engine to D1 (log_event)\n');
  stream.write(`-- Generated: ${new Date().toISOString()}\n`);
  stream.write(`-- Dataset: ${usedDataset}\n`);
  stream.write(`-- Records: ${rows.length}\n\n`);

  for (const row of rows) {
    const stmt = mapRow(row);
    stream.write(`${stmt}\n`);
    count++;
    if (count % 1000 === 0) {
      console.error(`⏳ Обработано ${count}/${rows.length} записей...`);
    }
  }

  stream.end();
  console.error(`✅ Сгенерирован ${OUTPUT_FILE} (${count} INSERT-ов)`);
  console.error('');
  console.error('🚀 Для импорта в D1 выполните:');
  console.error(
    `  npx wrangler d1 execute promocode-bot-db-production --remote --file=${OUTPUT_FILE}`
  );
}

main().catch((e) => {
  console.error('❌', e.message || e);
  process.exit(1);
});
