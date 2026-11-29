/**
 * Проверяет существование hardcoded/*.txt файлов перед деплоем.
 * Если файла нет — создаёт пустой, чтобы импорт не упал при сборке.
 *
 * Использование:
 *   node scripts/ensure-txt.mjs
 */
import { existsSync, writeFileSync } from 'node:fs';

const FILES = [
  // Hardcoded-списки (нужны для сборки — вшиваются в бандл)
  'hardcoded/hardcoded_org.txt',
  'hardcoded/hardcoded_hr.txt',
  'hardcoded/hardcoded_volunteer.txt',
];

for (const file of FILES) {
  if (!existsSync(file)) {
    writeFileSync(file, '');
    console.log(`⚠ Создан пустой ${file} (заполни никнеймами перед продакшен-деплоем)`);
  }
}

// Секреты prod/staging не в git — задаются один раз на Cloudflare:
//   npx wrangler secret put BOT_TOKEN --env production   (и т.д.)
// Локально (wrangler dev) секреты берутся из .dev.vars (cp .dev.vars.example .dev.vars).
