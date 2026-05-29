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
 * Перед заменой создаёт бэкап wrangler.jsonc → wrangler.jsonc.bak.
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
const match = varsContent.match(/^D1_DATABASE_ID=(.+)$/m);

if (!match || !match[1].trim()) {
  console.error(`D1_DATABASE_ID не найден в ${VARS_FILE}`);
  process.exit(1);
}

const dbId = match[1].trim();

// Читаем wrangler.jsonc
const wranglerContent = readFileSync(WRANGLER_JSONC, 'utf-8');

// Бэкап
copyFileSync(WRANGLER_JSONC, WRANGLER_BAK);

// Подстановка
const placeholder = `__D1_DATABASE_ID_${ENV.toUpperCase()}__`;
const updated = wranglerContent.replaceAll(placeholder, dbId);

writeFileSync(WRANGLER_JSONC, updated, 'utf-8');
console.log(`✓ Заменён ${placeholder} → ${dbId} в wrangler.jsonc`);
