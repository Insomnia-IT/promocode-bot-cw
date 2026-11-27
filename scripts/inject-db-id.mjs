/**
 * Подставляет значения из .vars файла в wrangler-конфиги перед деплоем.
 *
 * Заменяет плейсхолдеры:
 *   __D1_DATABASE_ID_STAGING__ / __D1_DATABASE_ID_PRODUCTION__
 *     → D1_DATABASE_ID из .stage.vars / .prod.vars
 *   __BOT_WORKER_URL_STAGING__ / __BOT_WORKER_URL_PRODUCTION__
 *     → https://promocode-bot-<env>.<WORKERS_SUBDOMAIN>.workers.dev
 *
 * Обрабатывает оба конфига: бот (wrangler.jsonc) и дашборд (dashboard/wrangler.jsonc).
 * Конфиг без плейсхолдеров пропускается.
 *
 * Использование:
 *   node scripts/inject-db-id.mjs staging   # читает .stage.vars
 *   node scripts/inject-db-id.mjs production # читает .prod.vars
 *
 * Создаёт бэкап каждого изменённого конфига (<config>.bak) при первом запуске.
 * При повторном запуске (после упавшего деплоя) бэкап не перезаписывается.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

/** Конфиги, в которые подставляются значения. Порядок не важен. */
const CONFIGS = ['wrangler.jsonc', 'dashboard/wrangler.jsonc'];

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

/** Читает значение ключа из .vars файла (формат KEY=VALUE, по одному на строку). */
function readVar(content, key) {
  const match = content.match(new RegExp(`^${key}=(.+)$`, 'm'));
  return match ? match[1].trim() : '';
}

const varsContent = readFileSync(VARS_FILE, 'utf-8');

const dbId = readVar(varsContent, 'D1_DATABASE_ID');
if (!dbId) {
  console.error(`D1_DATABASE_ID не найден в ${VARS_FILE}`);
  process.exit(1);
}

const subdomain = readVar(varsContent, 'WORKERS_SUBDOMAIN');

const ENV_UPPER = ENV.toUpperCase();
const replacements = [
  [`__D1_DATABASE_ID_${ENV_UPPER}__`, dbId],
  [
    `__BOT_WORKER_URL_${ENV_UPPER}__`,
    subdomain ? `https://promocode-bot-${ENV}.${subdomain}.workers.dev` : '',
  ],
];

let changed = 0;

for (const relativePath of CONFIGS) {
  const configPath = resolve(ROOT, relativePath);
  const bakPath = `${configPath}.bak`;

  if (!existsSync(configPath)) {
    console.log(`· ${relativePath} не найден — пропуск`);
    continue;
  }

  let content = readFileSync(configPath, 'utf-8');

  // Повторный запуск после упавшего деплоя: сначала возвращаем исходник из бэкапа,
  // чтобы подстановка снова шла от чистого шаблона.
  if (existsSync(bakPath)) {
    copyFileSync(bakPath, configPath);
    content = readFileSync(configPath, 'utf-8');
    console.log(`⚠ ${relativePath}: восстановлен из бэкапа перед повторной подстановкой`);
  }

  // Если ни один плейсхолдер не найден — конфиг не требует подстановки для этого окружения.
  const applicable = replacements.filter(([placeholder]) => content.includes(placeholder));
  if (applicable.length === 0) {
    console.log(`· ${relativePath} — плейсхолдеров для ${ENV} нет, пропуск`);
    continue;
  }

  if (!existsSync(bakPath)) {
    copyFileSync(configPath, bakPath);
  }

  for (const [placeholder, value] of applicable) {
    if (!value) {
      console.error(`Значение для ${placeholder} не найдено в ${VARS_FILE}`);
      console.error('Добавьте WORKERS_SUBDOMAIN=<subdomain> в .vars файл');
      process.exit(1);
    }
    content = content.replaceAll(placeholder, value);
    console.log(`✓ ${relativePath}: ${placeholder} → ${value}`);
  }

  writeFileSync(configPath, content, 'utf-8');
  changed += 1;
}

if (changed === 0) {
  console.log(`Нечего подставлять для ${ENV}`);
}
