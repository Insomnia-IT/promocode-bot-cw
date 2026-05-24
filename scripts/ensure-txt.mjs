/**
 * Проверяет существование hardcoded/*.txt файлов перед деплоем.
 * Если файла нет — создаёт пустой, чтобы импорт не упал при сборке.
 *
 * Использование:
 *   node scripts/ensure-txt.mjs
 */
import { existsSync, writeFileSync } from 'node:fs';

const FILES = [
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
