import type { AgreemodClient } from './agreemod';
import type { AppConfig } from './config';
import type { Database } from './db';
import type { MetricsService } from './metrics';
import { TEXTS } from './texts';
import type { AgreemodContact, DiscountRow, Person, Role, TopClaimer } from './types';
import { DiscountType } from './types';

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
 * 2. limits[discountType] === 0 → нет доступа
 * 3. limits[discountType] === -1 → безлимит
 * 4. Проверка общего лимита (total)
 * 5. Проверка лимита на тип
 *
 * @returns true если запрос разрешён
 */
export async function canClaim(
  person: Person,
  discountType: DiscountType,
  config: AppConfig,
  db: Database
): Promise<boolean> {
  const limits = config.limits[person.role];
  if (!limits) return false;

  const typeKey = discountTypeToKey(discountType);

  // Нет доступа к этому типу
  if (limits[typeKey] === 0) return false;

  // Безлимит
  if (limits[typeKey] === -1) return true;

  // Проверка общего лимита
  const totalClaimed = await db.getTotalClaimed(person.userId);
  if (totalClaimed >= limits.total) return false;

  // Проверка лимита на конкретный тип
  const typeClaimed = await db.getClaimedByType(person.userId, discountType);
  if (typeClaimed >= limits[typeKey]) return false;

  return true;
}

/**
 * Сопоставляет DiscountType с ключом в LimitConfig.
 */
function discountTypeToKey(dt: DiscountType): 'percentage' | 'first_wave_price' | 'minimal_price' {
  switch (dt) {
    case DiscountType.PERCENTAGE:
      return 'percentage';
    case DiscountType.FIRST_WAVE_PRICE:
      return 'first_wave_price';
    case DiscountType.MINIMAL_PRICE:
      return 'minimal_price';
    default:
      throw new Error(
        `discountTypeToKey: неожиданный тип DiscountType ${dt}. ARCHIVED сюда не должен попадать.`
      );
  }
}

/**
 * Возвращает список DiscountType, доступных пользователю согласно лимитам.
 */
export function getAvailableDiscountTypes(
  person: Person,
  config: AppConfig
): { type: DiscountType; buttonText: string }[] {
  const limits = config.limits[person.role];
  if (!limits) return [];

  const allTypes: DiscountType[] = [
    DiscountType.PERCENTAGE,
    DiscountType.FIRST_WAVE_PRICE,
    DiscountType.MINIMAL_PRICE,
  ];

  return allTypes
    .filter((dt) => {
      const key = discountTypeToKey(dt);
      return limits[key] !== 0;
    })
    .map((dt) => ({
      type: dt,
      buttonText: config.discountNames[discountTypeToKey(dt)] ?? '',
    }));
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
  discountType: DiscountType,
  config: AppConfig,
  db: Database
): Promise<string | null> {
  // Админ: всегда безлимит
  if (config.admins.includes(person.username.toLowerCase())) {
    return (await db.claimAndGetCode(discountType, person.userId))?.code ?? null;
  }

  const limits = config.limits[person.role];
  if (!limits) return null;

  const typeKey = discountTypeToKey(discountType);
  const totalLimit = limits.total >= 0 ? limits.total : undefined;
  const typeLimit = limits[typeKey] >= 0 ? limits[typeKey] : undefined;

  const result = await db.claimAndGetCode(discountType, person.userId, totalLimit, typeLimit);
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
const TYPE_MAP: Record<string, DiscountType> = {
  percentage: DiscountType.PERCENTAGE,
  first_wave_price: DiscountType.FIRST_WAVE_PRICE,
  minimal_price: DiscountType.MINIMAL_PRICE,
};

export { TYPE_MAP };

/**
 * Общая логика валидации строк промокодов (CSV и XLSX).
 * Принимает сырые строки из sheet_to_json, возвращает ParseResult.
 *
 * Использует for...of для обхода массива, чтобы избежать 1M+ итераций
 * по sparse-array (LibreOffice XLSX с row-индексами ~1048576).
 */
function parseSheetRows(data: unknown[][], sourceName: string): ParseResult {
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

    const discountType = TYPE_MAP[typeStr];
    if (discountType === undefined) {
      skipped.push(`${code}: неизвестный тип "${typeStr}"`);
      continue;
    }

    const amount = parseAmount(value);
    if (amount === null) {
      skipped.push(`${code}: невалидное значение "${value}"`);
      continue;
    }

    rows.push({ code, value, type: discountType, amount });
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
export async function parseCsv(csvContent: string): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(csvContent, { type: 'string' });
  const sheet = getFirstSheet(wb);
  if (!sheet) return { rows: [], skipped: [] };
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseSheetRows(data as unknown[][], 'csv');
}

/**
 * Парсит XLSX-буфер через SheetJS.
 */
export async function parseXlsx(buffer: ArrayBuffer): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheet = getFirstSheet(wb);
  if (!sheet) return { rows: [], skipped: [] };
  compactSheetRange(XLSX, sheet);
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseSheetRows(data as unknown[][], 'xlsx');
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
 * Логика архивации (как в оригинальном боте):
 * - FIRST_WAVE_PRICE и MINIMAL_PRICE архивируются, только если есть в загружаемом файле
 * - PERCENTAGE НИКОГДА не архивируется
 * - Дубликаты (тот же code) перезаписывают amount и type, сохраняя историю выдачи
 * - Удаление промокодов не предусмотрено — только перевод в ARCHIVED
 */
export async function loadPromocodes(
  parseResult: ParseResult,
  userId: number,
  _config: AppConfig,
  db: Database
): Promise<LoadResult> {
  const { rows, skipped } = parseResult;
  if (rows.length === 0) return { success: false, loaded: 0, archived: 0, skipped };

  try {
    // Архивация: только fixed-типы, только если есть в файле
    const archiveTypes = [DiscountType.FIRST_WAVE_PRICE, DiscountType.MINIMAL_PRICE].filter((dt) =>
      rows.some((r) => r.type === dt)
    );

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
 */
export async function buildStatText(db: Database): Promise<string[]> {
  const messages: string[] = [];
  const header = 'username          | user_id        | claim_count | code_type';
  const separator = '------------------|----------------|-------------|------------------';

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
    const type = (row.code_type ?? '?').padEnd(16);
    chunk.push(`${username} | ${userId} | ${count} | ${type}`);

    // Каждые 20 строк (или последнюю) — отправляем чанк
    if (chunk.length >= linesPerChunk || i === stats.length - 1) {
      messages.push(`Статистика\n\n${header}\n${separator}\n${chunk.join('\n')}`);
      chunk = [];
    }
  }

  // --- Секции 2+3: Сводка + топ-7 лидеров — в последнем сообщении ---
  const [summary, archivedCount] = await Promise.all([db.getSummaryStats(), db.getArchivedCount()]);
  const footer: string[] = [];

  footer.push('');
  footer.push('code_type         | claim_count | free_left');
  footer.push('------------------|-------------|----------');

  for (const row of summary) {
    const title = (row.title ?? '?').padEnd(17).substring(0, 17);
    const used = String(row.used).padEnd(11);
    const free = String(row.free).padEnd(8);
    footer.push(`${title} | ${used} | ${free}`);
  }

  if (archivedCount > 0) {
    const title = 'ARCHIVED'.padEnd(17);
    const used = '0'.padEnd(11);
    const free = String(archivedCount).padEnd(8);
    footer.push(`${title} | ${used} | ${free}`);
  }

  footer.push('');
  const allTypes: { type: DiscountType; label: string }[] = [
    { type: DiscountType.PERCENTAGE, label: 'PERCENTAGE' },
    { type: DiscountType.FIRST_WAVE_PRICE, label: 'FIRST_WAVE_PRICE' },
    { type: DiscountType.MINIMAL_PRICE, label: 'MINIMAL_PRICE' },
  ];

  for (const { type, label } of allTypes) {
    const top = await db.getTopUsers(type, 7);
    if (top.length === 0) continue;
    const leaders = top.map((u) => `@${u.username} (${u.count})`).join(', ');
    footer.push(`Лидеры ${label}: ${leaders}`);
  }

  // Добавляем сводку к последнему сообщению (или отдельным, если > 4000)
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
 * Использует точные данные из D1 (log_code_usage) за всё время.
 */
export async function buildMetricsText(db: Database): Promise<string> {
  const [
    totalClaims,
    totalUsers,
    topOverall,
    topPercentage,
    topFirstWave,
    topMinimal,
    archivedCount,
  ] = await Promise.all([
    db.getTotalClaims(),
    db.getTotalUniqueUsers(),
    db.getTopClaimers(5),
    db.getTopClaimers(3, DiscountType.PERCENTAGE),
    db.getTopClaimers(3, DiscountType.FIRST_WAVE_PRICE),
    db.getTopClaimers(3, DiscountType.MINIMAL_PRICE),
    db.getArchivedCount(),
  ]);

  const summaryStats = await db.getSummaryStats();
  const totalFree = summaryStats.reduce((acc, r) => acc + r.free, 0);

  const lines: string[] = [];
  lines.push('📊 *Business Metrics*');
  lines.push('━━━━━━━━━━━━━━━━━━━');
  lines.push(`Claims:  ${totalClaims}`);
  lines.push(`Users:   ${totalUsers}`);
  lines.push(`Codes remaining: ${totalFree}`);
  if (archivedCount > 0) {
    lines.push(`Archived codes:  ${archivedCount}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━');

  lines.push('🏆 *Top Claimers \\(overall\\)*');
  for (const c of topOverall) {
    lines.push(`  @${escapeMarkdownV2(c.username)}\\: ${c.claims}`);
  }

  lines.push('');
  lines.push('🏆 *By Type*');
  lines.push(`  percentage\\:      ${fmtLeaders(topPercentage)}`);
  lines.push(`  first\\_wave\\:    ${fmtLeaders(topFirstWave)}`);
  lines.push(`  minimal\\_price\\: ${fmtLeaders(topMinimal)}`);

  lines.push('');
  lines.push('━━━━━━━━━━━━━━━━━━━');
  lines.push('_Use /stat for detailed breakdown_');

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
