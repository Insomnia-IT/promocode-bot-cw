/**
 * Восстанавливает wrangler-конфиги из бэкапов после деплоя.
 *
 * Откатывает изменения, сделанные inject-db-id.mjs, для всех конфигов:
 * бот (wrangler.jsonc) и дашборд (dashboard/wrangler.jsonc).
 *
 * Использование:
 *   node scripts/restore-db-id.mjs
 */
import { copyFileSync, existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

/** Конфиги, для которых inject-db-id.mjs создаёт бэкапы. */
const CONFIGS = ['wrangler.jsonc', 'dashboard/wrangler.jsonc'];

let restored = 0;

for (const relativePath of CONFIGS) {
  const configPath = resolve(ROOT, relativePath);
  const bakPath = `${configPath}.bak`;

  if (!existsSync(bakPath)) {
    console.log(`· ${relativePath}.bak не найден — восстановление не требуется`);
    continue;
  }

  copyFileSync(bakPath, configPath);
  unlinkSync(bakPath);
  console.log(`✓ ${relativePath} восстановлен из бэкапа`);
  restored += 1;
}

if (restored === 0) {
  console.log('✓ Все конфиги уже в исходном состоянии');
}
