import type { AgreemodClient } from './agreemod';
import type { AppConfig } from './config';
import type { Database } from './db';
import type { MetricsService } from './metrics';
import { TEXTS } from './texts';
import type { AgreemodContact, DiscountRow, Person, Role, TopClaimer } from './types';

/**
 * Ядро бизнес-логики бота.
 *
 * Содержит:
 * - Аутентификацию (Agreemod API → fallback hardcoded-списки)
 * - Определение роли пользователя
 * - Проверку лимитов (полностью из конфига)
 * - Выдачу промокода
 * - Парсинг CSV/XLSX файлов промокодов
 */

// ============================================================================
// Аутентификация и роли
// ============================================================================

/**
 * Определяет роль пользователя из данных Agreemod API.
 *
 * Direction-based HR-детекция: проверяет наличие hrDirectionUuid
 * в массивах volunteer/organize ответа API.
 *
 * На текущий момент API возвращает названия ролей вместо UUID направлений
 * (баг agreemod_v2). После фикса API UUID-проверка заработает автоматически.
 *
 * @param contact — контакт из Agreemod API
 * @param config — конфигурация приложения (hrDirectionUuid)
 * @returns роль или null если не определена
 */
export function roleFromAgreemod(contact: AgreemodContact, config: AppConfig): Role | null {
  if (contact.role === 'организатор') return 'org';

  if (contact.role === 'волонтёр') {
    const allEntries = [
      ...contact.volunteer.map((s) => s.toLowerCase()),
      ...contact.organize.map((s) => s.toLowerCase()),
    ];

    if (config.hrDirectionUuid && allEntries.includes(config.hrDirectionUuid)) {
      return 'hr';
    }

    return 'volunteer';
  }

  return null;
}

/**
 * Возвращает отображаемую метку роли для имени пользователя.
 */
export function roleLabel(role: Role): string {
  switch (role) {
    case 'org':
      return '[организатор]';
    case 'hr':
      return '[HR]';
    case 'volunteer':
      return '[волонтёр]';
  }
}

/**
 * Определяет роль пользователя из hardcoded-списков.
 * Приоритет: org > hr > volunteer.
 */
export function roleFromHardcoded(
  nickname: string,
  orgList: string[],
  hrList: string[],
  volunteerList: string[]
): Role | null {
  const lower = nickname.toLowerCase();
  if (orgList.includes(lower)) return 'org';
  if (hrList.includes(lower)) return 'hr';
  if (volunteerList.includes(lower)) return 'volunteer';
  return null;
}

/**
 * Основной метод аутентификации: Agreemod → fallback hardcoded.
 *
 * После Agreemod API для роли 'volunteer' дополнительно проверяет
 * hardcoded-список HR (fallback на время бага API, когда UUID направлений
 * не возвращаются).
 *
 * @param username — Telegram @username (без @)
 * @param fullName — имя из Telegram (first_name + last_name)
 * @param userId — Telegram user_id
 * @param config — конфигурация приложения
 * @param agreemod — клиент Agreemod API
 * @returns объект Person или текст ошибки для отправки пользователю
 */
export async function authenticateUser(
  username: string,
  fullName: string,
  userId: number,
  config: AppConfig,
  agreemod: AgreemodClient,
  metrics?: MetricsService
): Promise<{ person: Person | null; errorText?: string }> {
  if (!username) {
    metrics?.auth(userId, 'none', 'no_username');
    return { person: null, errorText: TEXTS.noUsername };
  }

  // Админ — всегда проходит, независимо от Agreemod и hardcoded
  if (config.admins.includes(username.toLowerCase())) {
    metrics?.auth(userId, 'admin', 'success', 'org');
    return {
      person: {
        userId,
        username,
        name: `[admin] ${fullName || username}`,
        role: 'org',
      },
    };
  }

  // Agreemod API — только если настроен URL
  if (config.agreemodUrl) {
    try {
      const contact = await agreemod.getPerson(username);
      if (contact) {
        const role = roleFromAgreemod(contact, config);
        if (role) {
          // Если Agreemod вернул волонтёра — проверяем hardcoded HR (fallback на время бага API)
          let finalRole = role;
          if (finalRole === 'volunteer' && config.hrList.includes(username.toLowerCase())) {
            finalRole = 'hr';
          }
          metrics?.auth(userId, 'agreemod', 'success', finalRole);
          return {
            person: {
              userId,
              username,
              name: `${roleLabel(finalRole)} ${contact.name || fullName || username}`,
              role: finalRole,
            },
          };
        }
        // Agreemod ответил, но роль не волонтёр/организатор — отказ
        metrics?.auth(userId, 'agreemod', 'denied');
        return { person: null, errorText: TEXTS.claimDenied };
      }
      // Agreemod ответил, пользователь не найден — отказ
      metrics?.auth(userId, 'agreemod', 'not_found');
      return { person: null, errorText: TEXTS.userNotFound };
    } catch (e) {
      // Agreemod недоступен — fallback на hardcoded
      console.error(
        JSON.stringify({
          event: 'agreemod_error',
          error: e instanceof Error ? e.message : String(e),
        })
      );
    }
  }

  // Hardcoded-списки (Agreemod не настроен ИЛИ упал)
  const hardcodedRole = roleFromHardcoded(
    username,
    config.orgList,
    config.hrList,
    config.volunteerList
  );
  if (hardcodedRole) {
    metrics?.auth(userId, 'hardcoded', 'success', hardcodedRole);
    return {
      person: {
        userId,
        username,
        name: `${roleLabel(hardcodedRole)} ${fullName || username}`,
        role: hardcodedRole,
      },
    };
  }

  metrics?.auth(userId, 'hardcoded', 'not_found');
  return { person: null, errorText: TEXTS.userNotFound };
}

// ============================================================================
// Лимиты
// ============================================================================

/**
 * Проверяет, может ли пользователь запросить промокод указанного типа.
 *
 * Единый алгоритм для всех ролей (кроме admin, который проверяется ДО вызова):
 * 1. admin → всегда true (проверяется вызывающим кодом)
 * 2. limits[typeId] === 0 → нет доступа
 * 3. limits[typeId] === -1 → безлимит
 * 4. Проверка общего лимита (total)
 * 5. Проверка лимита на тип
 *
 * @returns true если запрос разрешён
 */
export async function canClaim(
  person: Person,
  typeId: string,
  config: AppConfig,
  db: Database
): Promise<boolean> {
  const limits = config.limits[person.role];
  if (!limits) return false;

  const limit = limits[typeId];
  if (limit === undefined) return false;

  // Нет доступа к этому типу
  if (limit === 0) return false;

  // Безлимит
  if (limit === -1) return true;

  // Проверка общего лимита
  const totalClaimed = await db.getTotalClaimed(person.userId);
  if (totalClaimed >= limits.total) return false;

  // Проверка лимита на конкретный тип
  const typeClaimed = await db.getClaimedByType(person.userId, typeId);
  if (typeClaimed >= limit) return false;

  return true;
}

/**
 * Возвращает список типов скидок, доступных пользователю согласно лимитам.
 */
export function getAvailableDiscountTypes(
  person: Person,
  config: AppConfig
): { type: string; buttonText: string }[] {
  const limits = config.limits[person.role];
  if (!limits) return [];

  return config.discountTypes
    .filter((dt) => limits[dt.id] !== 0)
    .map((dt) => ({ type: dt.id, buttonText: dt.discountName }));
}

// ============================================================================
// Выдача промокода
// ============================================================================

/**
 * Выдаёт промокод пользователю.
 *
 * @returns текст промокода или null если не найден свободный
 */
export async function issueCode(
  person: Person,
  typeId: string,
  config: AppConfig,
  db: Database
): Promise<string | null> {
  // Админ: всегда безлимит
  if (config.admins.includes(person.username.toLowerCase())) {
    return (await db.claimAndGetCode(typeId, person.userId))?.code ?? null;
  }

  const limits = config.limits[person.role];
  if (!limits) return null;

  const typeLimit = limits[typeId];
  if (typeLimit === undefined) return null;

  const totalLimit = limits.total >= 0 ? limits.total : undefined;
  const effectiveTypeLimit = typeLimit >= 0 ? typeLimit : undefined;

  const result = await db.claimAndGetCode(typeId, person.userId, totalLimit, effectiveTypeLimit);
  return result?.code ?? null;
}

// ============================================================================
// Парсинг CSV/XLSX
// ============================================================================

/** Результат парсинга файла промокодов */
export interface ParseResult {
  rows: DiscountRow[];
  skipped: string[];
}

/** Результат загрузки промокодов в базу */
export interface LoadResult {
  success: boolean;
  loaded: number;
  archived: number;
  skipped: string[];
}

/**
 * Общая логика валидации строк промокодов (CSV и XLSX).
 * Принимает сырые строки из sheet_to_json, возвращает ParseResult.
 *
 * Использует for...of для обхода массива, чтобы избежать 1M+ итераций
 * по sparse-array (LibreOffice XLSX с row-индексами ~1048576).
 */
function parseSheetRows(
  data: unknown[][],
  sourceName: string,
  validTypeIds: Set<string>
): ParseResult {
  const firstRow = data[0];
  const hasHeader =
    firstRow && typeof firstRow[0] === 'string' && firstRow[0].toLowerCase() === 'code';

  const rows: DiscountRow[] = [];
  const skipped: string[] = [];
  let lineIndex = 0;

  for (const row of data) {
    if (!row) {
      lineIndex++;
      continue;
    }

    if (hasHeader && lineIndex === 0) {
      lineIndex++;
      continue;
    }

    lineIndex++;

    if (row.length < 3) {
      skipped.push(`Строка ${lineIndex}: недостаточно колонок`);
      continue;
    }

    const code = String(row[0] ?? '').trim();
    const value = String(row[1] ?? '').trim();
    const typeStr = String(row[2] ?? '')
      .trim()
      .toLowerCase();

    if (!code || !value || !typeStr) {
      skipped.push(`Строка ${lineIndex}: пустые поля`);
      continue;
    }

    if (!validTypeIds.has(typeStr)) {
      skipped.push(`${code}: неизвестный тип "${typeStr}"`);
      continue;
    }

    const amount = parseAmount(value);
    if (amount === null) {
      skipped.push(`${code}: невалидное значение "${value}"`);
      continue;
    }

    rows.push({ code, value, type: typeStr, amount });
  }

  if (skipped.length > 0) {
    console.warn(
      JSON.stringify({
        event: `${sourceName}_parse_skipped`,
        skipped,
      })
    );
  }

  return { rows, skipped };
}

/**
 * Парсит CSV через SheetJS (поддержка quoted fields, BOM, \\r\\n).
 */
export async function parseCsv(
  csvContent: string,
  validTypeIds: Set<string>
): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(csvContent, { type: 'string' });
  const sheet = getFirstSheet(wb);
  if (!sheet) return { rows: [], skipped: [] };
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseSheetRows(data as unknown[][], 'csv', validTypeIds);
}

/**
 * Парсит XLSX-буфер через SheetJS.
 */
export async function parseXlsx(
  buffer: ArrayBuffer,
  validTypeIds: Set<string>
): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheet = getFirstSheet(wb);
  if (!sheet) return { rows: [], skipped: [] };
  compactSheetRange(XLSX, sheet);
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseSheetRows(data as unknown[][], 'xlsx', validTypeIds);
}

/**
 * Парсит значение скидки в целое число.
 *
 * Логика из оригинального бота:
 * - Если число ≤ 1 — умножается на 100 (процент в целых)
 * - Иначе — округляется до целого
 *
 * @returns целое число или null если невалидное
 */
/** Достаёт первый лист из XLSX-воркбука, или null если листов нет. */
function getFirstSheet(wb: import('xlsx').WorkBook): import('xlsx').WorkSheet | null {
  const first = wb.SheetNames[0];
  return first ? (wb.Sheets[first] ?? null) : null;
}

/**
 * Обрезает !ref диапазон листа до реальных данных.
 *
 * LibreOffice (bug #149856) при удалении строк и сохранении в XLSX
 * оставляет lastRow = 1048576, хотя данных всего 20 строк.
 * sheet_to_json создаёт sparse-array длиной 1M+ — взрывает память DO.
 *
 * Сканирует ключи листа (A1, B2, ...) и находит реальный последний ряд.
 */
function compactSheetRange(XLSX: typeof import('xlsx'), sheet: import('xlsx').WorkSheet): void {
  const ref = sheet['!ref'];
  if (!ref) return;
  const range = XLSX.utils.decode_range(ref);
  let maxDataRow = range.s.r;
  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const addr = XLSX.utils.decode_cell(key);
    if (addr.r > maxDataRow) maxDataRow = addr.r;
  }
  if (maxDataRow < range.e.r) {
    range.e.r = maxDataRow;
    sheet['!ref'] = XLSX.utils.encode_range(range);
  }
}

export function parseAmount(value: string): number | null {
  const normalized = value.replace(',', '.').trim();
  const number = Number.parseFloat(normalized);

  if (Number.isNaN(number)) {
    // Пытаемся извлечь цифры (логика из оригинального бота)
    const digits = value.replace(/\D/g, '');
    if (!digits) return null;
    console.warn(
      JSON.stringify({
        event: 'parse_amount_digits_extracted',
        value,
        digits,
      })
    );
    return Number.parseInt(digits, 10);
  }

  if (number <= 1) {
    return Math.round(number * 100);
  }

  return Math.round(number);
}

// ============================================================================
// Загрузка промокодов
// ============================================================================

/**
 * Загружает промокоды из распарсенных строк в базу.
 *
 * Логика архивации:
 * - Fixed-типы (category === 'fixed') архивируются, только если есть в загружаемом файле
 * - Percentage-типы (category === 'percentage') НИКОГДА не архивируются
 * - Дубликаты (тот же code) перезаписывают amount и type, сохраняя историю выдачи
 * - Удаление промокодов не предусмотрено — только перевод в ARCHIVED
 */
export async function loadPromocodes(
  parseResult: ParseResult,
  userId: number,
  config: AppConfig,
  db: Database
): Promise<LoadResult> {
  const { rows, skipped } = parseResult;
  if (rows.length === 0) return { success: false, loaded: 0, archived: 0, skipped };

  try {
    // Архивация: только fixed-типы, только если есть в файле
    const fixedIds = config.discountTypes
      .filter((dt) => dt.category === 'fixed')
      .map((dt) => dt.id);
    const archiveTypes = fixedIds.filter((typeId) => rows.some((r) => r.type === typeId));

    const { archived } = await db.archiveAndLoad(rows, userId, archiveTypes);
    return { success: true, loaded: rows.length, archived, skipped };
  } catch (e) {
    console.error(
      JSON.stringify({
        event: 'load_promocodes_error',
        error: e instanceof Error ? e.message : String(e),
      })
    );
    return { success: false, loaded: 0, archived: 0, skipped };
  }
}

// ============================================================================
// Статистика
// ============================================================================

/**
 * Формирует текст команды /stat.
 *
 * Возвращает массив сообщений (пагинация как в старом боте):
 * - Детализация по пользователям — чанками по 20 строк
 * - Сводка использовано/свободно + топ-7 лидеров — в последнем сообщении
 *
 * Типы скидок отображаются русскими названиями из config.discountTypes.
 */
export async function buildStatText(db: Database, config: AppConfig): Promise<string[]> {
  const typeNameMap = new Map(config.discountTypes.map((dt) => [dt.id, dt.discountName]));
  const typeName = (id: string) => typeNameMap.get(id) ?? id;

  const columnWidth = 20;
  const header = `${'username'.padEnd(17)} | ${'user_id'.padEnd(14)} | ${'claim_count'.padEnd(11)} | ${'code_type'.padEnd(columnWidth)}`;
  const separator = `${'-'.repeat(17)} | ${'-'.repeat(14)} | ${'-'.repeat(11)} | ${'-'.repeat(columnWidth)}`;

  const messages: string[] = [];

  // --- Секция 1: Детализация по пользователям (чанки по 20 строк) ---
  const stats = await db.getClaimStats();

  if (stats.length === 0) {
    messages.push('Статистика\n\nНет выданных промокодов.');
    return messages;
  }

  const linesPerChunk = 20;
  let chunk: string[] = [];

  for (let i = 0; i < stats.length; i++) {
    const row = stats[i] as NonNullable<(typeof stats)[number]>;
    const username = (row.username ?? '?').padEnd(17).substring(0, 17);
    const userId = String(row.user_id).padEnd(14).substring(0, 14);
    const count = String(row.claim_count).padEnd(11);
    const type = typeName(row.code_type ?? '?').padEnd(columnWidth);
    chunk.push(`${username} | ${userId} | ${count} | ${type}`);

    if (chunk.length >= linesPerChunk || i === stats.length - 1) {
      messages.push(`Статистика\n\n${header}\n${separator}\n${chunk.join('\n')}`);
      chunk = [];
    }
  }

  // --- Секции 2+3: Сводка + топ-7 лидеров — в последнем сообщении ---
  const [summary, archivedCount] = await Promise.all([db.getSummaryStats(), db.getArchivedCount()]);
  const footer: string[] = [];

  footer.push('');
  const summarySep = `${'-'.repeat(columnWidth)} | ${'-'.repeat(11)} | ${'-'.repeat(8)}`;
  footer.push(`${'code_type'.padEnd(columnWidth)} | claim_count | free_left`);
  footer.push(summarySep);

  for (const row of summary) {
    const title = typeName(row.title ?? '?').padEnd(columnWidth);
    const used = String(row.used).padEnd(11);
    const free = String(row.free).padEnd(8);
    footer.push(`${title} | ${used} | ${free}`);
  }

  if (archivedCount > 0) {
    const title = 'ARCHIVED'.padEnd(columnWidth);
    const used = '0'.padEnd(11);
    const free = String(archivedCount).padEnd(8);
    footer.push(`${title} | ${used} | ${free}`);
  }

  // Лидеры по каждому типу
  const allTypeIds = await db.getUsedTypeIds();

  footer.push('');
  for (const typeId of allTypeIds) {
    const top = await db.getTopUsers(typeId, 7);
    if (top.length === 0) continue;
    const leaders = top.map((u) => `@${u.username} (${u.count})`).join(', ');
    footer.push(`Лидеры ${typeName(typeId)}: ${leaders}`);
  }

  const footerText = footer.join('\n');
  const last = messages[messages.length - 1] as string;
  if (last.length + footerText.length + 1 > 4000) {
    messages.push(footerText);
  } else {
    messages[messages.length - 1] = `${last}\n${footerText}`;
  }

  return messages;
}

/**
 * Формирует текст для команды /metrics (текстовая сводка).
 * Использует точные данные из D1 (log_code_usage) за последние 24 часа.
 */
export async function buildMetricsText(db: Database, config: AppConfig): Promise<string> {
  const [totalClaims, totalUsers, topOverall, archivedCount] = await Promise.all([
    db.getClaimsLastHours(24),
    db.getUniqueUsersLastHours(24),
    db.getTopClaimers(5),
    db.getArchivedCount(),
  ]);

  const summaryStats = await db.getSummaryStats();
  const totalFree = summaryStats.reduce((acc, r) => acc + r.free, 0);

  const lines: string[] = [];
  lines.push('📊 *Бизнес\\-метрики*');
  lines.push('━━━━━━━━━━━━━━━━━━━');
  lines.push(`Выдач \\(24ч\\):  ${totalClaims}`);
  lines.push(`Пользователей \\(24ч\\): ${totalUsers}`);
  lines.push(`Свободно кодов: ${totalFree}`);
  if (archivedCount > 0) {
    lines.push(`Архивировано:  ${archivedCount}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━');

  lines.push('🏆 *Лидеры \\(общий\\)*');
  for (const c of topOverall) {
    lines.push(`  @${escapeMarkdownV2(c.username)}\\: ${c.claims}`);
  }

  // Per-type top claimers — из config.discountTypes
  const typeLeaders = await Promise.all(
    config.discountTypes.map(async (dt) => {
      const top = await db.getTopClaimers(3, dt.id);
      return { id: dt.id, label: dt.discountName, top };
    })
  );

  lines.push('');
  lines.push('🏆 *По типам*');
  for (const tl of typeLeaders) {
    const safeLabel = escapeMarkdownV2(tl.label);
    lines.push(`  ${safeLabel}\\: ${fmtLeaders(tl.top)}`);
  }

  lines.push('');
  lines.push('━━━━━━━━━━━━━━━━━━━');
  lines.push('_Подробнее: /stat_');

  return lines.join('\n');
}

/** Экранирует username для MarkdownV2 */
function escapeMarkdownV2(text: string): string {
  return text.replace(/[_*[\]()~>#+\-=|{}.!\\]/g, '\\$&');
}

function fmtLeaders(arr: TopClaimer[]): string {
  if (arr.length === 0) return '—';
  return arr.map((c) => `@${escapeMarkdownV2(c.username)} ${c.claims}`).join(', ');
}
