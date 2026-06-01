import type { Person, AgreemodContact, Role, DiscountRow } from './types';
import type { AppConfig, DiscountTypeConfig } from './config';
import type { AgreemodClient } from './agreemod';
import type { Database } from './db';
import { TEXTS } from './texts';

/**
 * Ядро бизнес-логики бота.
 *
 * Содержит:
 * - Аутентификацию (Agreemod API → fallback hardcoded-списки)
 * - Определение роли пользователя
 * - Проверку лимитов (полностью из конфига)
 * - Выдачу промокода
 * - Парсинг ticketscloud-файлов (CSV/XLSX)
 * - Загрузку промокодов
 * - Статистику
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
        return { person: null, errorText: TEXTS.claimDenied };
      }
      // Agreemod ответил, пользователь не найден — отказ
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
    return {
      person: {
        userId,
        username,
        name: `${roleLabel(hardcodedRole)} ${fullName || username}`,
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
 * 2. limits[typeId] === 0 → нет доступа
 * 3. limits[typeId] === -1 → безлимит
 * 4. Проверка общего лимита (total)
 * 5. Проверка лимита на тип
 *
 * @param person — пользователь с ролью
 * @param typeId — строковый идентификатор типа скидки
 * @param config — конфигурация приложения
 * @param db — экземпляр Database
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

  const typeLimit = limits[typeId];
  if (typeLimit === undefined) return false;

  // Нет доступа к этому типу
  if (typeLimit === 0) return false;

  // Безлимит
  if (typeLimit === -1) return true;

  // Проверка общего лимита
  const totalClaimed = await db.getTotalClaimed(person.userId);
  if (totalClaimed >= limits.total) return false;

  // Проверка лимита на конкретный тип
  const typeClaimed = await db.getClaimedByType(person.userId, typeId);
  if (typeClaimed >= typeLimit) return false;

  return true;
}

/**
 * Возвращает список видов скидок, доступных пользователю согласно лимитам.
 *
 * @param person — пользователь с ролью
 * @param config — конфигурация приложения
 * @returns массив DiscountTypeConfig, доступных пользователю
 */
export function getAvailableDiscountTypes(
  person: Person,
  config: AppConfig
): DiscountTypeConfig[] {
  const limits = config.limits[person.role];
  if (!limits) return [];

  return config.discountTypes.filter((dt) => {
    const limit = limits[dt.id];
    return limit !== undefined && limit !== 0;
  });
}

// ============================================================================
// Выдача промокода
// ============================================================================

/**
 * Выдаёт промокод пользователю.
 *
 * @param person — пользователь
 * @param typeId — строковый идентификатор типа скидки
 * @param db — экземпляр Database
 * @returns текст промокода или null если не найден свободный
 */
export async function issueCode(
  person: Person,
  typeId: string,
  db: Database
): Promise<string | null> {
  const result = await db.claimAndGetCode(typeId, person.userId);
  return result?.code ?? null;
}

// ============================================================================
// Парсинг ticketscloud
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

/**
 * Парсит ticketscloud-файл (XLSX или CSV) через SheetJS.
 *
 * Использует колонки «Код» (A) и «Скидка» (B). Остальные колонки игнорирует.
 * Первая строка — заголовок — пропускается. Пустые строки пропускаются.
 *
 * @param buffer — ArrayBuffer файла или csv-строка
 * @param mime — MIME-тип ('csv' или 'xlsx')
 * @param maxCodes — максимальное количество кодов (защита от мусорных файлов)
 * @returns ParseResult
 */
export async function parseTicketscloud(
  buffer: ArrayBuffer,
  mime: 'csv' | 'xlsx',
  maxCodes: number
): Promise<ParseResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: mime === 'csv' ? 'string' : 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return { rows: [], skipped: [] };
  const sheet = wb.Sheets[sheetName];
  if (!sheet) return { rows: [], skipped: [] };

  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null }) as unknown[][];
  const rows: DiscountRow[] = [];
  const skipped: string[] = [];

  // Пропуск заголовка и пустых строк
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (!row) continue;

    const code = String(row[0] ?? '').trim();
    const amountRaw = row[1];

    if (!code || amountRaw === null || amountRaw === undefined) continue;

    const amount = parseAmount(String(amountRaw));
    if (amount === null) {
      skipped.push(`Строка ${i + 1}: невалидная скидка "${amountRaw}"`);
      continue;
    }

    rows.push({ code, amount });
  }

  if (rows.length > maxCodes) {
    throw new Error(
      `Слишком много кодов: ${rows.length}. Максимум: ${maxCodes}.`
    );
  }

  if (skipped.length > 0) {
    console.warn(
      JSON.stringify({ event: 'ticketscloud_parse_skipped', skipped })
    );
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
  const number = Number.parseFloat(normalized);

  if (Number.isNaN(number)) {
    const digits = value.replace(/\D/g, '');
    if (!digits) return null;
    console.warn(
      JSON.stringify({ event: 'parse_amount_digits_extracted', value, digits })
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
 * Архивация при загрузке НЕ производится — она выполняется отдельно
 * через диалог загрузки или команду /archive.
 *
 * Дубликаты (тот же code) перезаписывают amount и type, сохраняя историю выдачи.
 */
export async function loadPromocodes(
  parseResult: ParseResult,
  userId: number,
  typeId: string,
  db: Database
): Promise<LoadResult> {
  const { rows, skipped } = parseResult;
  if (rows.length === 0) return { success: false, loaded: 0, skipped };

  try {
    await db.loadPromocodes(rows, userId, typeId);
    return { success: true, loaded: rows.length, skipped };
  } catch (e) {
    console.error(
      JSON.stringify({
        event: 'load_promocodes_error',
        error: e instanceof Error ? e.message : String(e),
      })
    );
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
  db: Database,
  config: AppConfig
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
    const row = stats[i] as NonNullable<typeof stats[number]>;
    const username = (row.username ?? '?').padEnd(17).substring(0, 17);
    const userId = String(row.user_id).padEnd(14).substring(0, 14);
    const count = String(row.claim_count).padEnd(11);
    const type = (row.code_type ?? '?').padEnd(16);
    chunk.push(`${username} | ${userId} | ${count} | ${type}`);

    if (chunk.length >= linesPerChunk || i === stats.length - 1) {
      messages.push(`Статистика\n\n${header}\n${separator}\n${chunk.join('\n')}`);
      chunk = [];
    }
  }

  // --- Секции 2+3: Сводка + топ-7 лидеров — в последнем сообщении ---
  const typeIds = config.discountTypes.map((t) => t.id);
  const summary = await db.getTypeStats(typeIds);
  const footer: string[] = [];

  footer.push('');
  footer.push('code_type         | claim_count | free_left');
  footer.push('------------------|-------------|----------');

  for (const row of summary) {
    const btn = config.discountTypes.find((t) => t.id === row.type_id);
    const label = (btn?.buttonText ?? row.type_id).padEnd(17).substring(0, 17);
    const used = String(row.used).padEnd(11);
    const free = String(row.free).padEnd(8);
    footer.push(`${label} | ${used} | ${free}`);
  }

  footer.push('');
  for (const type of config.discountTypes) {
    const top = await db.getTopUsers(type.id, 7);
    if (top.length === 0) continue;
    const leaders = top.map((u) => `@${u.username} (${u.count})`).join(', ');
    footer.push(`Лидеры ${type.buttonText}: ${leaders}`);
  }

  // Добавляем сводку к последнему сообщению
  messages[messages.length - 1] += `\n${footer.join('\n')}`;

  return messages;
}

/**
 * Формирует таблицу-статистику по всем типам для диалога загрузки.
 */
export function formatStatsTable(
  stats: { type_id: string; buttonText: string; total: number; free: number; used: number }[]
): string {
  const lines: string[] = [];
  lines.push('```');
  lines.push('Тип               | Всего | Доступно | Использовано');
  lines.push('------------------|-------|----------|------------');

  for (const row of stats) {
    const label = row.buttonText.padEnd(17).substring(0, 17);
    const total = String(row.total).padEnd(5);
    const free = String(row.free).padEnd(8);
    const used = String(row.used).padEnd(10);
    lines.push(`${label} | ${total} | ${free} | ${used}`);
  }

  lines.push('```');
  return lines.join('\n');
}