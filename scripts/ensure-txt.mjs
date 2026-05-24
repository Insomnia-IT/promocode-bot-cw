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

// .vars-файлы не создаются автоматически — их нужно скопировать из .example:
//   cp .stage.vars.example .stage.vars
//   cp .prod.vars.example .prod.vars
// и заполнить реальными секретами.
