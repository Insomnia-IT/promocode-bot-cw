/**
 * Восстанавливает wrangler.jsonc из бэкапа после деплоя.
 *
 * Откатывает изменения, сделанные inject-db-id.mjs.
 *
 * Использование:
 *   node scripts/restore-db-id.mjs
 */
import { copyFileSync, existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WRANGLER_JSONC = resolve(ROOT, 'wrangler.jsonc');
const WRANGLER_BAK = resolve(ROOT, 'wrangler.jsonc.bak');

if (!existsSync(WRANGLER_BAK)) {
  console.log('⚠ Бэкап wrangler.jsonc.bak не найден — восстановление не требуется');
  process.exit(0);
}

copyFileSync(WRANGLER_BAK, WRANGLER_JSONC);
unlinkSync(WRANGLER_BAK);
console.log('✓ wrangler.jsonc восстановлен из бэкапа');
