import type { AgreemodClient, AgreemodHealth } from './agreemod';
import type { AppConfig } from './config';
import type { Database } from './db';
import { MetricEvent, type MetricsService } from './metrics';
import { TEXTS } from './texts';
import type { AgreemodContact, PendingRow, Person, Role, TopClaimer, UserStatRow } from './types';

/**
 * Ядро бизнес-логики бота.
 *
 * Содержит:
 * - Аутентификацию (Agreemod API или hardcoded-списки, без fallback)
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
 * Использует только поле participations из ответа API.
 * Алгоритм (порядок участий в массиве не важен):
 * 1. Фильтр participations по currentYear
 * 2. Если нет participations за текущий год → null (доступ запрещён)
 * 3. Полный проход: любая роль из config.orgStatuses → org
 * 4. Полный проход: роль из config.volunteerStatuses →
 *    hr если direction_uuid совпадает с hrDirectionUuid, иначе volunteer
 *    (HR — подтип волонтёра)
 *
 * @param contact — контакт из Agreemod API
 * @param config — конфигурация приложения (orgStatuses, volunteerStatuses, hrDirectionUuid, currentYear)
 * @returns роль или null если не определена
 */
export function roleFromAgreemod(contact: AgreemodContact, config: AppConfig): Role | null {
  // 1. Фильтр participations за текущий год
  const thisYearParts = contact.participations.filter((p) => p.year === config.currentYear);

  // 2. Нет участий за текущий год — доступ запрещён
  if (thisYearParts.length === 0) return null;

  // 3. lowercased статусы для case-insensitive сравнения
  const orgSet = new Set(config.orgStatuses.map((s) => s.toLowerCase()));
  const volSet = new Set(config.volunteerStatuses.map((s) => s.toLowerCase()));

  // 4. Приоритет org: если хоть одна роль из orgStatuses → org
  for (const p of thisYearParts) {
    if (orgSet.has(p.role?.toLowerCase() ?? '')) {
      return 'org';
    }
  }

  // 5. Волонтёрские участия: HR — если хотя бы одно относится к HR-направлению.
  //    Продолжаем скан после первого волонтёрского участия — оно может быть не HR.
  let hasVolunteer = false;
  for (const p of thisYearParts) {
    if (!volSet.has(p.role?.toLowerCase() ?? '')) continue;

    hasVolunteer = true;
    if (
      config.hrDirectionUuid &&
      p.direction_uuid?.toLowerCase() === config.hrDirectionUuid.toLowerCase()
    ) {
      return 'hr';
    }
  }

  // 6. Волонтёр без HR-направления
  if (hasVolunteer) return 'volunteer';

  // 7. Ни org, ни volunteer — доступ запрещён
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
 * Основной метод аутентификации: Agreemod API или hardcoded-списки (без fallback).
 *
 * Режим определяется config.useAgreemod:
 * - true: Agreemod API. При ошибке сети/API — systemError (без fallback).
 * - false: только hardcoded-списки. При пустых списках — systemError.
 *
 * Администраторы всегда проходят независимо от режима.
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
    metrics?.auth(userId, 'admin', 'success', 'org', username);
    return {
      person: {
        userId,
        username,
        name: `[admin] ${fullName || username}`,
        role: 'org',
      },
    };
  }

  if (config.useAgreemod) {
    // Режим Agreemod API
    try {
      const contact = await agreemod.getPerson(username, config.currentYear);
      if (contact) {
        // Пользователь найден, но нет участий за текущий год
        const hasCurrentParticipation = contact.participations.some(
          (p) => p.year === config.currentYear
        );
        if (!hasCurrentParticipation) {
          metrics?.auth(userId, 'agreemod_no_participation', 'denied', undefined, username);
          const displayName = contact.name || fullName || username;
          return { person: null, errorText: TEXTS.noParticipation(displayName) };
        }

        const role = roleFromAgreemod(contact, config);
        if (role) {
          metrics?.auth(userId, 'agreemod', 'success', role, username);
          return {
            person: {
              userId,
              username,
              name: `${roleLabel(role)} ${contact.name || fullName || username}`,
              role,
            },
          };
        }
        // Agreemod ответил, но роль не волонтёр/организатор
        metrics?.auth(userId, 'agreemod', 'denied', undefined, username);
        return { person: null, errorText: TEXTS.claimDenied };
      }
      // Agreemod ответил, пользователь не найден
      metrics?.auth(userId, 'agreemod', 'not_found', undefined, username);
      return { person: null, errorText: TEXTS.userNotFound };
    } catch (e) {
      // Agreemod недоступен — systemError (без fallback)
      console.error(
        JSON.stringify({
          event: 'agreemod_error',
          error: e instanceof Error ? e.message : String(e),
        })
      );
      metrics?.auth(userId, 'agreemod', 'error', undefined, username);
      return { person: null, errorText: TEXTS.systemError };
    }
  }

  // Режим hardcoded-списков
  if (
    config.orgList.length === 0 &&
    config.hrList.length === 0 &&
    config.volunteerList.length === 0
  ) {
    metrics?.auth(userId, 'hardcoded', 'error', undefined, username);
    return { person: null, errorText: TEXTS.systemError };
  }

  const hardcodedRole = roleFromHardcoded(
    username,
    config.orgList,
    config.hrList,
    config.volunteerList
  );
  if (hardcodedRole) {
    metrics?.auth(userId, 'hardcoded', 'success', hardcodedRole, username);
    return {
      person: {
        userId,
        username,
        name: `${roleLabel(hardcodedRole)} ${fullName || username}`,
        role: hardcodedRole,
      },
    };
  }

  metrics?.auth(userId, 'hardcoded', 'not_found', undefined, username);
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
 *
 * Отсутствующий в limits тип означает «нет доступа» (как и 0): кнопка не показывается.
 * Доступ даёт только -1 (безлимит) или положительный лимит.
 */
export function getAvailableDiscountTypes(
  person: Person,
  config: AppConfig
): { type: string; buttonText: string }[] {
  const limits = config.limits[person.role];
  if (!limits) return [];

  return config.discountTypes
    .filter((dt) => {
      const limit = limits[dt.id];
      if (limit === undefined) return false;
      return limit === -1 || limit > 0;
    })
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
// Форматирование конфигурации
// ============================================================================

const INF = '\u221e';

/**
 * Форматирует конфигурацию бота для команды /showconfig.
 *
 * В режиме Agreemod показывает статус соединения и URL.
 * В режиме hardcoded показывает количество аккаунтов в каждом списке.
 * При ошибке соединения с Agreemod логирует событие в метрики.
 *
 * @param config — конфигурация приложения
 * @param agreemod — опциональный клиент Agreemod API для проверки соединения
 * @param metrics — опциональный сервис метрик для логирования ошибок
 * @returns отформатированный текст
 */
export async function buildConfigText(
  config: AppConfig,
  agreemod?: AgreemodClient,
  metrics?: MetricsService,
  userId?: number,
  username?: string
): Promise<string> {
  const lines: string[] = [];

  lines.push('📋 Конфигурация бота');
  lines.push('');

  const categoryComment = (cat: 'percentage' | 'fixed'): string =>
    cat === 'percentage' ? 'не архивируется' : 'архивируется';

  lines.push(`Режим: ${config.useAgreemod ? 'Agreemod' : 'Hardcoded'}`);
  lines.push(`  Аутентификация через ${config.useAgreemod ? 'Agreemod API' : 'hardcoded-списки'}`);
  lines.push('');

  const pushAgreemod = async (): Promise<void> => {
    lines.push(`Agreemod URL: ${config.agreemodUrl || '(пусто)'}`);
    if (config.agreemodUrl) {
      let status = '—';
      if (agreemod) {
        try {
          const health: AgreemodHealth = await agreemod.checkConnection();
          if (!health.ok) {
            metrics?.track(MetricEvent.SYSTEM_ERROR, {
              userId,
              username,
              detail: `agreemod_check: ${health.status}`,
              result: 'error',
            });
            status = `❌ ${health.status}`;
          } else {
            status = `✅ ${health.status}`;
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          metrics?.track(MetricEvent.SYSTEM_ERROR, {
            userId,
            username,
            detail: `agreemod_check: ${msg}`,
            result: 'error',
          });
          status = `❌ ${msg}`;
        }
      }
      lines.push(`Agreemod: ${status}`);
    } else {
      lines.push('Agreemod: ⚠️ не настроен');
    }
  };

  const pushLists = (): void => {
    const total = config.orgList.length + config.hrList.length + config.volunteerList.length;
    if (total === 0) {
      lines.push('Hardcoded-списки: ⚠️ не настроены');
    }
    lines.push(`Org-список: ${config.orgList.length} аккаунтов`);
    lines.push(`HR-список: ${config.hrList.length} аккаунтов`);
    lines.push(`Volunteer-список: ${config.volunteerList.length} аккаунтов`);
  };

  if (config.useAgreemod) {
    await pushAgreemod();
    lines.push('');
    lines.push('⚠️ Hardcoded-списки не используются (режим Agreemod)');
    pushLists();
  } else {
    pushLists();
    lines.push('');
    lines.push('⚠️ Agreemod не используется (режим Hardcoded)');
    await pushAgreemod();
  }
  lines.push('');

  lines.push(`Текущий год: ${config.currentYear}`);
  lines.push(`Антиспам: ${config.requestLimitSeconds} с`);
  if (config.hrDirectionUuid) {
    lines.push(`HR UUID: ${config.hrDirectionUuid}`);
  }
  lines.push('');

  lines.push('Организаторы (orgStatuses):');
  for (const s of config.orgStatuses) {
    lines.push(`  \u2022 ${s}`);
  }
  lines.push('');

  lines.push('Волонтёры (volunteerStatuses):');
  for (const s of config.volunteerStatuses) {
    lines.push(`  \u2022 ${s}`);
  }
  lines.push('');

  lines.push('Типы скидок (discountTypes):');
  for (const dt of config.discountTypes) {
    lines.push(`  \u2022 ${dt.discountName} (${dt.category}) — ${categoryComment(dt.category)}`);
  }
  lines.push('');

  lines.push('Лимиты (limits):');

  const fmtVal = (val: number): string => (val === -1 ? INF : val === 0 ? '0' : String(val));

  const rowKeys: string[] = ['total', ...config.discountTypes.map((dt) => dt.id)];
  const rowLabels = ['total', ...config.discountTypes.map((dt) => dt.discountName)];

  for (const [role, limits] of Object.entries(config.limits)) {
    lines.push(`${role}:`);
    for (const [ri, key] of rowKeys.entries()) {
      lines.push(`  • ${rowLabels[ri] ?? key}: ${fmtVal(limits[key] ?? -2)}`);
    }
  }
  lines.push('  (∞=безлимит  0=нет доступа  N>0=лимит)');

  lines.push('');

  return lines.join('\n');
}

// ============================================================================
// Парсинг CSV/XLSX
// ============================================================================

/** Результат парсинга файла промокодов (ticketscloud: 2 колонки) */
export interface ParseResult {
  rows: PendingRow[];
  skipped: string[];
}

/**
 * Определяет, является ли raw-значение вероятным процентом.
 *
 * Алгоритм (третий уровень):
 * 1. Содержит `%` → true
 * 2. Содержит `₽`, `р`, `руб` → false
 * 3. Число ≤ 1 → true
 * 4. Число ≤ 100 → true (третий уровень — админ всё равно подтверждает)
 * 5. Иначе → false
 *
 * @param raw — строка со значением из файла (может содержать %, ₽, руб)
 * @returns true если значение похоже на процент
 */
export function detectPercentage(raw: string): boolean {
  const s = raw.trim();
  if (s.includes('%')) return true;
  if (s.includes('₽') || /руб/i.test(s)) return false;
  const num = Number.parseFloat(s.replace(',', '.'));
  if (Number.isNaN(num)) return false;
  if (num <= 1) return true;
  if (num <= 100) return true;
  return false;
}

/**
 * Парсит строки из ticketscloud (2 колонки: code, amount).
 *
 * Колонка A (index 0) — code
 * Колонка B (index 1) — raw value (amount)
 *
 * Has-header detection: первая строка начинается с 'code' (case-insensitive).
 * Использует for...of для safe обхода sparse-array (LibreOffice bug #149856).
 *
 * @returns ParseResult с PendingRow[] (никогда null)
 */
function parseTicketsheetRows(data: unknown[][], sourceName: string): ParseResult {
  const firstRow = data[0];
  const hasHeader =
    firstRow && typeof firstRow[0] === 'string' && firstRow[0].toLowerCase() === 'code';

  const rows: PendingRow[] = [];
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

    if (row.length < 2) {
      skipped.push(`Строка ${lineIndex}: недостаточно колонок`);
      continue;
    }

    const code = String(row[0] ?? '').trim();
    const rawValue = String(row[1] ?? '').trim();

    if (!code || !rawValue) {
      skipped.push(`Строка ${lineIndex}: пустые поля`);
      continue;
    }

    const amount = parseAmount(rawValue);
    if (amount === null) {
      skipped.push(`${code}: невалидное значение "${rawValue}"`);
      continue;
    }

    const isPercentage = detectPercentage(rawValue);

    rows.push({ code, amount, rawValue, isPercentage });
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
 * Парсит CSV через SheetJS (ticketscloud: 2 колонки code, amount).
 */
export async function parseCsv(csvContent: string): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(csvContent, { type: 'string' });
  const sheet = getFirstSheet(wb);
  if (!sheet) return { rows: [], skipped: [] };
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseTicketsheetRows(data as unknown[][], 'csv');
}

/**
 * Парсит XLSX-буфер через SheetJS (ticketscloud: 2 колонки code, amount).
 */
export async function parseXlsx(buffer: ArrayBuffer): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheet = getFirstSheet(wb);
  if (!sheet) return { rows: [], skipped: [] };
  compactSheetRange(XLSX, sheet);
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseTicketsheetRows(data as unknown[][], 'xlsx');
}

/**
 * Достаёт первый лист из XLSX-воркбука, или null если листов нет.
 */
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

/**
 * Парсит значение скидки в целое число.
 *
 * Логика из оригинального бота:
 * - Если число ≤ 1 — умножается на 100 (процент в целых)
 * - Иначе — округляется до целого
 *
 * @param value — строка со значением скидки
 * @returns целое число или null если невалидное
 */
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
  const header = `${'username'.padEnd(17)} | ${'claim_count'.padEnd(11)} | ${'code_type'.padEnd(columnWidth)}`;
  const separator = `${'-'.repeat(17)} | ${'-'.repeat(11)} | ${'-'.repeat(columnWidth)}`;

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
    const count = String(row.claim_count).padEnd(11);
    const type = typeName(row.code_type ?? '?').padEnd(columnWidth);
    chunk.push(`${username} | ${count} | ${type}`);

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
 * Формирует CSV-отчёт по фактической выдаче промокодов (команда /stat).
 *
 * Колонки: username; user_id; claim_count; code_type; role.
 * `code_type` отображается русским названием из config.discountTypes.
 *
 * Формат: UTF-8 с BOM (`\uFEFF` — для корректного открытия кириллицы в Excel),
 * разделитель — точка с запятой (`;`). Значения экранируются по RFC 4180:
 * при наличии `;`, `"`, перевода строки или BOM поле оборачивается в кавычки,
 * внутренние кавычки удваиваются.
 *
 * Чистая функция: принимает готовые строки статистики, не обращается к D1.
 *
 * @param stats — строки статистики (из db.getClaimStats())
 * @param config — конфигурация приложения (для названий типов скидок)
 * @returns строка CSV (с BOM в начале)
 */
export function buildStatCsv(stats: UserStatRow[], config: AppConfig): string {
  const typeNameMap = new Map(config.discountTypes.map((dt) => [dt.id, dt.discountName]));
  const typeName = (id: string) => typeNameMap.get(id) ?? id;

  /** Экранирует поле CSV по RFC 4180 (оборачивает в кавычки при необходимости). */
  const escapeCsvField = (value: string): string => {
    if (/[;"\n\r]/.test(value)) {
      return `"${value.replaceAll('"', '""')}"`;
    }
    return value;
  };

  const rows: string[] = ['username;user_id;claim_count;code_type;role'];
  for (const row of stats) {
    rows.push(
      [
        escapeCsvField(row.username ?? '?'),
        String(row.user_id),
        String(row.claim_count),
        escapeCsvField(typeName(row.code_type ?? '?')),
        escapeCsvField(row.role ?? ''),
      ].join(';')
    );
  }

  // BOM + строки, разде joined переводом строки (CRLF — стандарт RFC 4180).
  return `\uFEFF${rows.join('\r\n')}`;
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
