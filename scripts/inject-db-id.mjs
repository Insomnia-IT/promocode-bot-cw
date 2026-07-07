/**
 * Подставляет database_id из .vars файла в wrangler.jsonc перед деплоем.
 *
 * Заменяет плейсхолдеры __D1_DATABASE_ID_STAGING__ / __D1_DATABASE_ID_PRODUCTION__
 * на реальный ID из соответствующего .vars файла.
 *
 * Использование:
 *   node scripts/inject-db-id.mjs staging   # читает .stage.vars
 *   node scripts/inject-db-id.mjs production # читает .prod.vars
 *
 * Создаёт бэкап wrangler.jsonc → wrangler.jsonc.bak при первом запуске.
 * При повторном запуске (после упавшего деплоя) бэкап не перезаписывается.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WRANGLER_JSONC = resolve(ROOT, 'wrangler.jsonc');
const WRANGLER_BAK = resolve(ROOT, 'wrangler.jsonc.bak');

const ENV = process.argv[2];

if (!ENV || !['staging', 'production'].includes(ENV)) {
  console.error('Использование: node scripts/inject-db-id.mjs <staging|production>');
  process.exit(1);
}

// Маппинг: название окружения → имя .vars файла
// (env называется "staging", но .vars файл — .stage.vars)
const VARS_FILE_MAP = { staging: 'stage', production: 'prod' };
const VARS_NAME = VARS_FILE_MAP[ENV];
const VARS_FILE = resolve(ROOT, `.${VARS_NAME}.vars`);

if (!existsSync(VARS_FILE)) {
  console.error(`Файл не найден: ${VARS_FILE}`);
  console.error(`Скопируйте шаблон: cp .${VARS_NAME}.vars.example .${VARS_NAME}.vars`);
  process.exit(1);
}

// Читаем D1_DATABASE_ID из .vars файла
const varsContent = readFileSync(VARS_FILE, 'utf-8');

const dbMatch = varsContent.match(/^D1_DATABASE_ID=(.+)$/m);
if (!dbMatch || !dbMatch[1].trim()) {
  console.error(`D1_DATABASE_ID не найден в ${VARS_FILE}`);
  process.exit(1);
}
const dbId = dbMatch[1].trim();

const ENV_UPPER = ENV.toUpperCase();
const dbPlaceholder = `__D1_DATABASE_ID_${ENV_UPPER}__`;

let wranglerContent = readFileSync(WRANGLER_JSONC, 'utf-8');

// Если файл уже содержит реальные значения (повторный запуск после упавшего деплоя)
if (!wranglerContent.includes(dbPlaceholder)) {
  if (existsSync(WRANGLER_BAK)) {
    console.log(`⚠ Плейсхолдер ${dbPlaceholder} не найден, восстанавливаю из бэкапа`);
    copyFileSync(WRANGLER_BAK, WRANGLER_JSONC);
    wranglerContent = readFileSync(WRANGLER_JSONC, 'utf-8');
  } else {
    console.error(`Плейсхолдер ${dbPlaceholder} не найден и бэкап отсутствует`);
    process.exit(1);
  }
}

// Бэкап — только если его ещё нет (не перезаписываем при повторном запуске)
if (!existsSync(WRANGLER_BAK)) {
  copyFileSync(WRANGLER_JSONC, WRANGLER_BAK);
}

// Подстановка D1_DATABASE_ID
const updated = wranglerContent.replaceAll(dbPlaceholder, dbId);
console.log(`✓ Заменён ${dbPlaceholder} → ${dbId}`);

writeFileSync(WRANGLER_JSONC, updated, 'utf-8');
