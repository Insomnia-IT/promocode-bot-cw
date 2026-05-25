import type { Person, AgreemodContact, Role, DiscountRow } from './types';
import { DiscountType } from './types';
import type { AppConfig } from './config';
import type { Database } from './db';
import type { AgreemodClient } from './agreemod';
import { TEXTS } from './texts';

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
 * Поддерживает две версии API:
 * - v2: ищет названия ролей из config.hrRoleNames в массивах volunteer/organize
 * - v1: ищет UUID из config.hrDirectionUuid в массивах volunteer/organize
 *
 * @param contact — контакт из Agreemod API
 * @param config — конфигурация приложения (hrRoleNames, hrDirectionUuid)
 * @returns роль или null если не определена
 */
export function roleFromAgreemod(contact: AgreemodContact, config: AppConfig): Role | null {
  if (contact.role === 'организатор') return 'org';

  if (contact.role === 'волонтёр') {
    const allEntries = [
      ...contact.volunteer.map((s) => s.toLowerCase()),
      ...contact.organize.map((s) => s.toLowerCase()),
    ];

    // v2: проверка по названиям ролей из конфига
    if (
      config.hrRoleNames.length > 0 &&
      config.hrRoleNames.some((name) => allEntries.includes(name))
    ) {
      return 'hr';
    }

    // v1: проверка по UUID направления (для обратной совместимости)
    if (config.hrDirectionUuid && allEntries.includes(config.hrDirectionUuid)) {
      return 'hr';
    }

    return 'volunteer';
  }

  return null;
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
  agreemod: AgreemodClient
): Promise<{ person: Person | null; errorText?: string }> {
  if (!username) {
    return { person: null, errorText: TEXTS.noUsername };
  }

  // Админ — всегда проходит, независимо от Agreemod и hardcoded
  if (config.admins.includes(username.toLowerCase())) {
    return {
      person: {
        userId,
        username,
        name: '[admin] ' + (fullName || username),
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
          return {
            person: {
              userId,
              username,
              name: contact.name || fullName || username,
              role,
            },
          };
        }
        // Agreemod ответил, но роль не волонтёр/организатор — отказ
        return { person: null, errorText: TEXTS.userNotFound };
      }
      // Agreemod ответил, пользователь не найден — отказ
      return { person: null, errorText: TEXTS.userNotFound };
    } catch (e) {
      // Agreemod недоступен — fallback на hardcoded
      console.error(JSON.stringify({
        event: 'agreemod_error',
        error: e instanceof Error ? e.message : String(e),
      }));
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
    return {
      person: {
        userId,
        username,
        name: fullName || username,
        role: hardcodedRole,
      },
    };
  }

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
      throw new Error(`discountTypeToKey: неожиданный тип DiscountType ${dt}. ARCHIVED сюда не должен попадать.`);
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
      buttonText: config.discountButtons[discountTypeToKey(dt)]!,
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
  const result = await db.claimAndGetCode(discountType, person.userId);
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
  skipped: string[];
}
const TYPE_MAP: Record<string, DiscountType> = {
  percentage: DiscountType.PERCENTAGE,
  first_wave_price: DiscountType.FIRST_WAVE_PRICE,
  minimal_price: DiscountType.MINIMAL_PRICE,
};

/**
 * Парсит CSV-строку в массив DiscountRow.
 * Ожидаемый формат: code,value,type
 * Первая строка пропускается если содержит "code,value,type".
 */
export function parseCsv(csvContent: string): ParseResult {
  const lines = csvContent.trim().split('\n');
  if (lines.length === 0) return { rows: [], skipped: [] };

  const startIdx =
    lines[0]!.trim().toLowerCase() === 'code,value,type' ? 1 : 0;

  const rows: DiscountRow[] = [];
  const skipped: string[] = [];

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;

    const parts = line.split(',');
    if (parts.length < 3) {
      skipped.push(`Строка ${i + 1}: недостаточно колонок`);
      continue;
    }

    const code = parts[0]!.trim();
    const value = parts[1]!.trim();
    const typeStr = parts[2]!.trim().toLowerCase();

    if (!code || !value || !typeStr) {
      skipped.push(`Строка ${i + 1}: пустые поля`);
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
    console.warn(JSON.stringify({
      event: 'csv_parse_skipped',
      skipped,
    }));
  }

  return { rows, skipped };
}

/**
 * Парсит XLSX-буфер (через SheetJS) в ParseResult.
 * Ожидаемый формат: столбцы A=code, B=value, C=type.
 * Первая строка пропускается если заголовок.
 */
export async function parseXlsx(buffer: ArrayBuffer): Promise<ParseResult> {
  // Динамический импорт SheetJS (уменьшает размер бандла если XLSX не используется)
  const XLSX = await import('xlsx');

  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]!];
  if (!sheet) return { rows: [], skipped: [] };

  const data: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
  });

  if (data.length === 0) return { rows: [], skipped: [] };

  // Пропуск заголовка
  const firstRow = data[0];
  const startIdx =
    firstRow &&
    typeof firstRow[0] === 'string' &&
    firstRow[0].toLowerCase() === 'code'
      ? 1
      : 0;

  const rows: DiscountRow[] = [];
  const skipped: string[] = [];

  for (let i = startIdx; i < data.length; i++) {
    const row = data[i];
    if (!row || row.length < 3) {
      skipped.push(`Строка ${i + 1}: недостаточно колонок`);
      continue;
    }

    const code = String(row[0] ?? '').trim();
    const value = String(row[1] ?? '').trim();
    const typeStr = String(row[2] ?? '').trim().toLowerCase();

    if (!code || !value || !typeStr) {
      skipped.push(`Строка ${i + 1}: пустые поля`);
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
    console.warn(JSON.stringify({
      event: 'xlsx_parse_skipped',
      skipped,
    }));
  }

  return { rows, skipped };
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
export function parseAmount(value: string): number | null {
  const normalized = value.replace(',', '.').trim();
  const number = parseFloat(normalized);

  if (isNaN(number)) {
    // Пытаемся извлечь цифры (логика из оригинального бота)
    const digits = value.replace(/\D/g, '');
    if (!digits) return null;
    console.warn(JSON.stringify({
      event: 'parse_amount_digits_extracted',
      value,
      digits,
    }));
    return parseInt(digits, 10);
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
  config: AppConfig,
  db: Database
): Promise<LoadResult> {
  const { rows, skipped } = parseResult;
  if (rows.length === 0) return { success: false, loaded: 0, skipped };

  try {
    // Архивация: только fixed-типы, только если есть в файле
    const fixedTypes = [DiscountType.FIRST_WAVE_PRICE, DiscountType.MINIMAL_PRICE];
    for (const dt of fixedTypes) {
      if (rows.some((r) => r.type === dt)) {
        await db.archiveUnusedCodes(dt);
      }
    }

    await db.loadPromocodes(rows, userId);
    return { success: true, loaded: rows.length, skipped };
  } catch (e) {
    console.error(JSON.stringify({
      event: 'load_promocodes_error',
      error: e instanceof Error ? e.message : String(e),
    }));
    return { success: false, loaded: 0, skipped };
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
export async function buildStatText(
  config: AppConfig,
  db: Database
): Promise<string[]> {
  const messages: string[] = [];
  const header = 'username          | user_id        | claim_count | code_type';
  const separator =
    '------------------|----------------|-------------|------------------';

  // --- Секция 1: Детализация по пользователям (чанки по 20 строк) ---
  const stats = await db.getClaimStats();

  if (stats.length === 0) {
    messages.push('Статистика\n\nНет выданных промокодов.');
    return messages;
  }

  const linesPerChunk = 20;
  let chunk: string[] = [];

  for (let i = 0; i < stats.length; i++) {
    const row = stats[i]!;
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
  const summary = await db.getSummaryStats();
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

  footer.push('');
  const allTypes: { type: DiscountType; label: string }[] = [
    { type: DiscountType.PERCENTAGE, label: 'PERCENTAGE' },
    { type: DiscountType.FIRST_WAVE_PRICE, label: 'FIRST_WAVE_PRICE' },
    { type: DiscountType.MINIMAL_PRICE, label: 'MINIMAL_PRICE' },
  ];

  for (const { type, label } of allTypes) {
    const top = await db.getTopUsers(type, 7);
    if (top.length === 0) continue;
    const leaders = top
      .map((u) => `@${u.username} (${u.count})`)
      .join(', ');
    footer.push(`Лидеры ${label}: ${leaders}`);
  }

  // Добавляем сводку к последнему сообщению
  messages[messages.length - 1] += '\n' + footer.join('\n');

  return messages;
}
