/**
 * @vitest-environment node
 * @see src/logic.ts — canClaim, authenticateUser, issueCode, loadPromocodes,
 *                       getAvailableDiscountTypes, parseAmount, buildStatText
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgreemodClient } from '../../src/agreemod';
import { AgreemodError } from '../../src/agreemod';
import {
  authenticateUser,
  buildStatText,
  canClaim,
  getAvailableDiscountTypes,
  issueCode,
  loadPromocodes,
  parseAmount,
} from '../../src/logic';
import type { Role } from '../../src/types';
import { mockConfig, mockDb, mockPerson } from '../helpers';

// ============================================================================
// Mock helpers
// ============================================================================

// ============================================================================
// canClaim
// ============================================================================

describe('canClaim', () => {
  const typeId = 'percent20';
  const person = mockPerson('volunteer');
  const db = mockDb();
  const cfg = mockConfig();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('отклоняет если limits[type] === 0 (нет доступа)', async () => {
    const cfg = mockConfig({
      limits: {
        ...mockConfig().limits,
        volunteer: { total: 5, percent20: 0, first_wave_price: 0, minimal_price: 0 },
      },
    });
    const result = await canClaim(person, typeId, cfg, db);
    expect(result).toBe(false);
  });

  it('пропускает если limits[type] === -1 (безлимит)', async () => {
    const cfg = mockConfig({
      limits: {
        ...mockConfig().limits,
        volunteer: { total: -1, percent20: -1, first_wave_price: 0, minimal_price: 0 },
      },
    });
    const result = await canClaim(person, typeId, cfg, db);
    expect(result).toBe(true);
  });

  it('пропускает если не исчерпан ни общий лимит, ни лимит на тип', async () => {
    const d = mockDb({
      getTotalClaimed: vi.fn().mockResolvedValue(2),
      getClaimedByType: vi.fn().mockResolvedValue(1),
    });
    const result = await canClaim(person, typeId, cfg, d);
    expect(result).toBe(true);
  });

  it('отклоняет если исчерпан общий лимит (total)', async () => {
    const d = mockDb({ getTotalClaimed: vi.fn().mockResolvedValue(5) });
    const result = await canClaim(person, typeId, cfg, d);
    expect(result).toBe(false);
  });

  it('отклоняет если исчерпан лимит на тип', async () => {
    const d = mockDb({
      getTotalClaimed: vi.fn().mockResolvedValue(1),
      getClaimedByType: vi.fn().mockResolvedValue(3),
    });
    const result = await canClaim(person, typeId, cfg, d);
    expect(result).toBe(false);
  });

  it('отклоняет если роль не найдена в конфиге лимитов', async () => {
    const p = { ...person, role: 'unknown' as unknown as Role };
    const result = await canClaim(p, typeId, cfg, db);
    expect(result).toBe(false);
  });

  it('пропускает для org с безлимитом', async () => {
    const p = mockPerson('org');
    const result = await canClaim(p, 'first_wave_price', cfg, db);
    expect(result).toBe(true);
  });

  it('пропускает для hr с безлимитом на percent20', async () => {
    const p = mockPerson('hr');
    const result = await canClaim(p, 'percent20', cfg, db);
    expect(result).toBe(true);
  });

  it('возвращает false для неизвестного типа (нет в limits)', async () => {
    const result = await canClaim(person, 'unknown_type', cfg, db);
    expect(result).toBe(false);
  });
});

// ============================================================================
// authenticateUser
// ============================================================================

describe('authenticateUser', () => {
  const cfg = mockConfig({ admins: ['adminuser'] });

  it('возвращает person для админа даже без hardcoded и Agreemod', async () => {
    const agreemod = {
      getPerson: vi.fn().mockRejectedValue(new AgreemodError('fail')),
    } as unknown as AgreemodClient;
    const result = await authenticateUser('adminuser', 'Admin', 999, cfg, agreemod);
    expect(result.person).toBeDefined();
    expect(result.person?.role).toBe('org');
    expect(result.person?.name).toContain('[admin]');
  });

  it('возвращает person из Agreemod при успехе', async () => {
    const agreemod = {
      getPerson: vi.fn().mockResolvedValue({
        uuid: 'test',
        nickname: 'test',
        lastname: '',
        name: 'Vol Name',
        telegram: null,
        email: null,
        second_email: null,
        phone_number: null,
        role: 'волонтёр',
        volunteer: [],
        organize: [],
      }),
    } as unknown as AgreemodClient;
    const result = await authenticateUser('testuser', 'Test', 1, cfg, agreemod);
    expect(result.person).toBeDefined();
    expect(result.person?.role).toBe('volunteer');
  });

  it('возвращает person из hardcoded при ошибке Agreemod', async () => {
    const agreemod = {
      getPerson: vi.fn().mockRejectedValue(new AgreemodError('fail')),
    } as unknown as AgreemodClient;
    const c = mockConfig({ orgList: ['testuser'] });
    const result = await authenticateUser('testuser', 'Test', 1, c, agreemod);
    expect(result.person).toBeDefined();
    expect(result.person?.role).toBe('org');
  });

  it('возвращает userNotFound если ни Agreemod ни hardcoded не нашли', async () => {
    const agreemod = { getPerson: vi.fn().mockResolvedValue(null) } as unknown as AgreemodClient;
    const result = await authenticateUser('unknown', 'Unknown', 1, cfg, agreemod);
    expect(result.person).toBeNull();
    expect(result.errorText).toBeDefined();
  });

  it('возвращает noUsername для пустого username', async () => {
    const agreemod = {} as unknown as AgreemodClient;
    const result = await authenticateUser('', 'Test', 1, cfg, agreemod);
    expect(result.person).toBeNull();
    expect(result.errorText).toContain('настроить username');
  });

  it('повышает волонтёра до HR если он в hardcoded-списке HR', async () => {
    const agreemod = {
      getPerson: vi.fn().mockResolvedValue({
        uuid: 'test',
        nickname: 'test',
        lastname: '',
        name: 'Volunteer',
        telegram: null,
        email: null,
        second_email: null,
        phone_number: null,
        role: 'волонтёр',
        volunteer: [],
        organize: [],
      }),
    } as unknown as AgreemodClient;
    const c = mockConfig({ hrList: ['testuser'] });
    const result = await authenticateUser('testuser', 'Test', 1, c, agreemod);
    expect(result.person?.role).toBe('hr');
  });

  it('оставляет волонтёра volunteer если его нет в hardcoded HR', async () => {
    const agreemod = {
      getPerson: vi.fn().mockResolvedValue({
        uuid: 'test',
        nickname: 'test',
        lastname: '',
        name: 'Volunteer',
        telegram: null,
        email: null,
        second_email: null,
        phone_number: null,
        role: 'волонтёр',
        volunteer: [],
        organize: [],
      }),
    } as unknown as AgreemodClient;
    const c = mockConfig({ hrList: ['someother'] });
    const result = await authenticateUser('testuser', 'Test', 1, c, agreemod);
    expect(result.person?.role).toBe('volunteer');
  });

  it('отказывает если Agreemod вернул пользователя с неизвестной ролью', async () => {
    const agreemod = {
      getPerson: vi.fn().mockResolvedValue({
        uuid: 'test',
        nickname: 'test',
        lastname: '',
        name: 'Medic',
        telegram: null,
        email: null,
        second_email: null,
        phone_number: null,
        role: 'медик',
        volunteer: ['медик'],
        organize: [],
      }),
    } as unknown as AgreemodClient;
    const result = await authenticateUser('medic', 'Medic', 1, cfg, agreemod);
    expect(result.person).toBeNull();
    expect(result.errorText).toBeDefined();
  });
});

// ============================================================================
// issueCode
// ============================================================================

describe('issueCode', () => {
  it('возвращает null если свободных кодов нет', async () => {
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue(null) });
    const result = await issueCode(mockPerson(), 'percent20', mockConfig(), db);
    expect(result).toBeNull();
  });

  it('возвращает код при успешной выдаче с лимитами', async () => {
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue({ code: 'TEST123', id: 1 }) });
    const result = await issueCode(mockPerson(), 'percent20', mockConfig(), db);
    expect(result).toBe('TEST123');
    expect(db.claimAndGetCode).toHaveBeenCalledWith('percent20', 123456, 5, 3);
  });

  it('выдаёт код админу без лимитов', async () => {
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue({ code: 'ADMIN1', id: 2 }) });
    const cfg = mockConfig({ admins: ['testuser'] });
    const result = await issueCode(mockPerson(), 'percent20', cfg, db);
    expect(result).toBe('ADMIN1');
    expect(db.claimAndGetCode).toHaveBeenCalledWith('percent20', 123456);
  });

  it('возвращает null для неизвестной роли', async () => {
    const db = mockDb({ claimAndGetCode: vi.fn() });
    const person = { ...mockPerson(), role: 'unknown' as Role };
    const result = await issueCode(person, 'percent20', mockConfig(), db);
    expect(result).toBeNull();
    expect(db.claimAndGetCode).not.toHaveBeenCalled();
  });
});

// ============================================================================
// parseXlsx
// ============================================================================

const validTypeIds = new Set(['percent20', 'first_wave_price', 'minimal_price']);

describe('parseXlsx', () => {
  it('парсит sample.xlsx', async () => {
    const { parseXlsx } = await import('../../src/logic');
    const fs = await import('node:fs');
    // sample.xlsx uses 'percentage' — add to validTypeIds for backward compat
    const sampleValidTypes = new Set([...validTypeIds, 'percentage']);
    const buffer = fs.readFileSync('tests/sample.xlsx').buffer;
    const result = await parseXlsx(buffer, sampleValidTypes);
    expect(result.rows).toHaveLength(5);
    expect(result.rows[0]?.code).toBe('Я НИЩЕБРОД');
    expect(result.rows[0]?.type).toBe('first_wave_price');
    expect(result.rows[0]?.amount).toBe(400);
    expect(result.rows[4]?.code).toBe('SECRET_CODE');
    expect(result.rows[4]?.type).toBe('minimal_price');
  });

  it('обрабатывает пустой файл без ошибок', async () => {
    const { parseXlsx } = await import('../../src/logic');
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseXlsx(buf.buffer, validTypeIds);
    expect(result.rows).toEqual([]);
  });

  it('пропускает строки с недостаточным количеством колонок в XLSX', async () => {
    const { parseXlsx } = await import('../../src/logic');
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['CODE1', '800'], // недостаточно колонок
        ['CODE2', '20', 'percent20'],
      ]),
      'Sheet1'
    );
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseXlsx(buf.buffer, validTypeIds);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE2');
  });

  it('пропускает неизвестный тип скидки в XLSX', async () => {
    const { parseXlsx } = await import('../../src/logic');
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['CODE1', '800', 'unknown_type'],
        ['CODE2', '20', 'percent20'],
      ]),
      'Sheet1'
    );
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseXlsx(buf.buffer, validTypeIds);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE2');
  });

  it('compactSheetRange обрезает !ref до реальных данных (LibreOffice bug)', async () => {
    const { parseXlsx } = await import('../../src/logic');
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.aoa_to_sheet([
      ['code', 'value', 'type'],
      ['C1', '20', 'percent20'],
    ]);
    ws['!ref'] = 'A1:C1048576';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseXlsx(buf.buffer, validTypeIds);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('C1');
  });
});

// ============================================================================
// parseCsv — краевые случаи
// ============================================================================

describe('parseCsv edge cases extended', () => {
  it('обрабатывает trailing comma в конце строки', async () => {
    const { parseCsv } = await import('../../src/logic');
    const result = await parseCsv('CODE1,800,percent20,', validTypeIds);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE1');
  });

  it('пропускает пустые строки между данными', async () => {
    const { parseCsv } = await import('../../src/logic');
    const result = await parseCsv('CODE1,800,first_wave_price\n\nCODE2,20,percent20', validTypeIds);
    expect(result.rows).toHaveLength(2);
  });

  it('игнорирует лишние пробелы вокруг значений', async () => {
    const { parseCsv } = await import('../../src/logic');
    const result = await parseCsv('  CODE1 , 800 , percent20  ', validTypeIds);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.code).toBe('CODE1');
    expect(result.rows[0]?.type).toBe('percent20');
  });
});

// ============================================================================
// loadPromocodes — полная матрица архивации
// ============================================================================

describe('loadPromocodes', () => {
  it('возвращает false для пустого списка — archiveAndLoad не вызван', async () => {
    const archiveLoadFn = vi.fn();
    const db = mockDb({ archiveAndLoad: archiveLoadFn });
    const result = await loadPromocodes({ rows: [], skipped: [] }, 1, mockConfig(), db);
    expect(result.success).toBe(false);
    expect(archiveLoadFn).not.toHaveBeenCalled();
  });

  it('только percent20 в файле — archiveTypes пустой', async () => {
    const archiveLoadFn = vi.fn().mockResolvedValue({ archived: 0 });
    const db = mockDb({ archiveAndLoad: archiveLoadFn });
    const rows = [
      { code: 'P1', value: '20', type: 'percent20', amount: 20 },
      { code: 'P2', value: '30', type: 'percent20', amount: 30 },
    ];
    const result = await loadPromocodes({ rows, skipped: [] }, 1, mockConfig(), db);
    expect(result.success).toBe(true);
    expect(archiveLoadFn).toHaveBeenCalledWith(rows, 1, []);
  });

  it('FIRST_WAVE_PRICE в файле — archiveTypes содержит его', async () => {
    const archiveLoadFn = vi.fn().mockResolvedValue({ archived: 0 });
    const db = mockDb({ archiveAndLoad: archiveLoadFn });
    const rows = [
      { code: 'P1', value: '20', type: 'percent20', amount: 20 },
      { code: 'F1', value: '800', type: 'first_wave_price', amount: 800 },
    ];
    const result = await loadPromocodes({ rows, skipped: [] }, 1, mockConfig(), db);
    expect(result.success).toBe(true);
    expect(archiveLoadFn).toHaveBeenCalledWith(rows, 1, ['first_wave_price']);
  });

  it('все типы в файле — archiveTypes содержит оба fixed', async () => {
    const archiveLoadFn = vi.fn().mockResolvedValue({ archived: 0 });
    const db = mockDb({ archiveAndLoad: archiveLoadFn });
    const rows = [
      { code: 'P1', value: '20', type: 'percent20', amount: 20 },
      { code: 'F1', value: '800', type: 'first_wave_price', amount: 800 },
      { code: 'M1', value: '500', type: 'minimal_price', amount: 500 },
    ];
    const result = await loadPromocodes({ rows, skipped: [] }, 1, mockConfig(), db);
    expect(result.success).toBe(true);
    expect(archiveLoadFn).toHaveBeenCalledWith(rows, 1, ['first_wave_price', 'minimal_price']);
  });

  it('archive + load в одном batch — гарантируется сигнатурой archiveAndLoad', async () => {
    const archiveLoadFn = vi.fn().mockResolvedValue({ archived: 0 });
    const db = mockDb({ archiveAndLoad: archiveLoadFn });
    const rows = [{ code: 'F1', value: '800', type: 'first_wave_price', amount: 800 }];
    await loadPromocodes({ rows, skipped: [] }, 1, mockConfig(), db);
    expect(archiveLoadFn).toHaveBeenCalledOnce();
  });
});

// ============================================================================
// getAvailableDiscountTypes
// ============================================================================

describe('getAvailableDiscountTypes', () => {
  it('возвращает только типы с ненулевым лимитом для volunteer', () => {
    const result = getAvailableDiscountTypes(mockPerson('volunteer'), mockConfig());
    expect(result).toHaveLength(1);
    expect(result[0]?.type).toBe('percent20');
  });

  it('возвращает все типы для org', () => {
    const result = getAvailableDiscountTypes(mockPerson('org'), mockConfig());
    expect(result).toHaveLength(3);
  });

  it('возвращает пустой массив если все лимиты 0', () => {
    const cfg = mockConfig({
      limits: {
        ...mockConfig().limits,
        volunteer: { total: 0, percent20: 0, first_wave_price: 0, minimal_price: 0 },
      },
    });
    const result = getAvailableDiscountTypes(mockPerson('volunteer'), cfg);
    expect(result).toHaveLength(0);
  });

  it('возвращает пустой массив для неизвестной роли', () => {
    const result = getAvailableDiscountTypes(
      { ...mockPerson(), role: 'unknown' as unknown as Role },
      mockConfig()
    );
    expect(result).toEqual([]);
  });
});

// ============================================================================
// parseAmount
// ============================================================================

describe('parseAmount', () => {
  it('возвращает 800 для строки "800"', () => {
    expect(parseAmount('800')).toBe(800);
  });

  it('возвращает 20 для строки "0.2"', () => {
    expect(parseAmount('0.2')).toBe(20);
  });

  it('возвращает 50 для строки "0.5"', () => {
    expect(parseAmount('0.5')).toBe(50);
  });

  it('возвращает 800 для строки "800.00"', () => {
    expect(parseAmount('800.00')).toBe(800);
  });

  it('извлекает цифры из строки "800₽"', () => {
    expect(parseAmount('800₽')).toBe(800);
  });

  it('возвращает null для невалидной строки "abc"', () => {
    expect(parseAmount('abc')).toBeNull();
  });

  it('извлекает цифры из нечисловой строки с предупреждением', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = parseAmount('₽800');
    expect(result).toBe(800);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

// ============================================================================
// parseCsv — граничные случаи
// ============================================================================

// ============================================================================
// loadPromocodes — error path
// ============================================================================

describe('loadPromocodes error', () => {
  it('возвращает false при ошибке БД', async () => {
    const db = mockDb({
      archiveAndLoad: vi.fn().mockRejectedValue(new Error('DB error')),
    });
    // first_wave_price есть в файле → archiveAndLoad вызывается → падает
    const rows = [{ code: 'C1', value: '800', type: 'first_wave_price', amount: 800 }];
    const result = await loadPromocodes({ rows, skipped: [] }, 1, mockConfig(), db);
    expect(result.success).toBe(false);
  });
});

// ============================================================================
// buildMetricsText
// ============================================================================

describe('buildMetricsText', () => {
  it('формирует текст со статистикой за 24ч и топом', async () => {
    const { buildMetricsText } = await import('../../src/logic');
    const cfg = mockConfig();
    const db = mockDb({
      getClaimsLastHours: vi.fn().mockResolvedValue(10),
      getUniqueUsersLastHours: vi.fn().mockResolvedValue(5),
      getTopClaimers: vi
        .fn()
        .mockResolvedValueOnce([
          { username: 'alice', user_id: 1, claims: 3 },
          { username: 'bob', user_id: 2, claims: 1 },
        ])
        .mockResolvedValueOnce([{ username: 'alice', user_id: 1, claims: 3 }]) // percent20
        .mockResolvedValueOnce([]) // first_wave
        .mockResolvedValueOnce([]), // minimal
      getSummaryStats: vi.fn().mockResolvedValue([
        { title: 'percent20', used: 10, free: 50 },
        { title: 'first_wave_price', used: 5, free: 15 },
      ]),
      getArchivedCount: vi.fn().mockResolvedValue(30),
    });
    const text = await buildMetricsText(db, cfg);
    expect(text).toContain('Бизнес\\-метрики');
    expect(text).toContain('10');
    expect(text).toContain('5');
    expect(text).toContain('65');
    expect(text).toContain('alice');
    expect(text).toContain('bob');
    expect(text).toContain('Лидеры');
    expect(text).toContain('По типам');
    expect(text).toContain('Подробнее: /stat');
    expect(text).toContain('Архивировано');
    expect(text).toContain('30');
    expect(db.getTopClaimers).toHaveBeenCalledWith(5);
    expect(db.getTopClaimers).toHaveBeenCalledWith(3, 'percent20');
    expect(db.getTopClaimers).toHaveBeenCalledWith(3, 'first_wave_price');
    expect(db.getTopClaimers).toHaveBeenCalledWith(3, 'minimal_price');
  });

  it('экранирует underscore в username лидеров', async () => {
    const { buildMetricsText } = await import('../../src/logic');
    const cfg = mockConfig();
    const db = mockDb({
      getClaimsLastHours: vi.fn().mockResolvedValue(10),
      getUniqueUsersLastHours: vi.fn().mockResolvedValue(5),
      getTopClaimers: vi
        .fn()
        .mockResolvedValueOnce([
          { username: 'some_user', user_id: 1, claims: 3 },
          { username: 'another_one', user_id: 2, claims: 1 },
        ])
        .mockResolvedValueOnce([{ username: 'some_user', user_id: 1, claims: 3 }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
      getSummaryStats: vi.fn().mockResolvedValue([]),
    });
    const text = await buildMetricsText(db, cfg);
    expect(text).toContain('some\\_user');
    expect(text).toContain('another\\_one');
    expect(text).not.toContain('Архивировано');
  });

  it('показывает прочерк для типа без лидеров', async () => {
    const { buildMetricsText } = await import('../../src/logic');
    const cfg = mockConfig();
    const db = mockDb({
      getClaimsLastHours: vi.fn().mockResolvedValue(0),
      getUniqueUsersLastHours: vi.fn().mockResolvedValue(0),
      getTopClaimers: vi.fn().mockResolvedValue([]),
      getSummaryStats: vi.fn().mockResolvedValue([]),
    });
    const text = await buildMetricsText(db, cfg);
    expect(text).toContain('Бизнес\\-метрики');
    expect(text).toContain('—');
    expect(text).toContain('0');
    expect(text).not.toContain('Архивировано');
  });
});

// ============================================================================
// buildStatText — пагинация по 20 строк
// ============================================================================

describe('buildStatText pagination', () => {
  it('создаёт 5 сообщений для 100 строк', async () => {
    const manyRows = Array.from({ length: 100 }, (_, i) => ({
      username: `user${i}`.padEnd(17, 'x'),
      user_id: i,
      claim_count: i % 10,
      code_type: 'percent20',
    }));
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue(manyRows),
      getSummaryStats: vi.fn().mockResolvedValue([]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    const messages = await buildStatText(db, mockConfig());
    // 100 строк / 20 = 5 сообщений
    expect(messages.length).toBe(5);
  });
});

// ============================================================================
// buildStatText
// ============================================================================

describe('buildStatText', () => {
  const cfg = mockConfig();

  it('показывает "Нет выданных промокодов" при пустой статистике', async () => {
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue([]),
      getSummaryStats: vi.fn().mockResolvedValue([]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    const messages = await buildStatText(db, cfg);
    expect(messages[0]).toContain('Нет выданных промокодов.');
  });

  it('включает заголовок Статистика', async () => {
    const db = mockDb({
      getClaimStats: vi
        .fn()
        .mockResolvedValue([
          { username: 'test', user_id: 1, claim_count: 1, code_type: 'percent20' },
        ]),
      getSummaryStats: vi.fn().mockResolvedValue([]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    const messages = await buildStatText(db, cfg);
    expect(messages[0]).toContain('Статистика');
  });

  it('форматирует строки статистики по пользователям', async () => {
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue([
        { username: 'alice', user_id: 1, claim_count: 3, code_type: 'percent20' },
        { username: 'bob', user_id: 2, claim_count: 1, code_type: 'percent20' },
      ]),
      getSummaryStats: vi.fn().mockResolvedValue([]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    const messages = await buildStatText(db, cfg);
    expect(messages[0]).toContain('alice');
    expect(messages[0]).toContain('bob');
    expect(messages[0]).toContain('20%');
  });

  it('форматирует сводку использовано/свободно в последнем сообщении', async () => {
    const db = mockDb({
      getClaimStats: vi
        .fn()
        .mockResolvedValue([
          { username: 'alice', user_id: 1, claim_count: 1, code_type: 'percent20' },
        ]),
      getSummaryStats: vi.fn().mockResolvedValue([
        { title: 'percent20', used: 10, free: 50 },
        { title: 'first_wave_price', used: 5, free: 25 },
      ]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    const messages = await buildStatText(db, cfg);
    const last = messages.at(-1) as string;
    expect(last).toContain('claim_count');
    expect(last).toContain('free_left');
    expect(last).toContain('20%');
    expect(last).toContain('Цена первой волны');
  });

  it('показывает ARCHIVED строку в сводке если есть архивированные коды', async () => {
    const db = mockDb({
      getClaimStats: vi
        .fn()
        .mockResolvedValue([
          { username: 'alice', user_id: 1, claim_count: 1, code_type: 'percent20' },
        ]),
      getSummaryStats: vi.fn().mockResolvedValue([{ title: 'percent20', used: 10, free: 50 }]),
      getTopUsers: vi.fn().mockResolvedValue([]),
      getArchivedCount: vi.fn().mockResolvedValue(15),
    });
    const messages = await buildStatText(db, cfg);
    const last = messages.at(-1) as string;
    expect(last).toContain('ARCHIVED');
    expect(last).toContain('15');
    expect(last).toContain('0');
  });

  it('показывает топ-лидеров в последнем сообщении', async () => {
    const db = mockDb({
      getClaimStats: vi
        .fn()
        .mockResolvedValue([
          { username: 'test', user_id: 1, claim_count: 1, code_type: 'percent20' },
        ]),
      getUsedTypeIds: vi.fn().mockResolvedValue(['percent20', 'first_wave_price', 'minimal_price']),
      getSummaryStats: vi.fn().mockResolvedValue([]),
      getTopUsers: vi
        .fn()
        .mockResolvedValueOnce([
          { username: 'alice', count: 5 },
          { username: 'bob', count: 3 },
        ])
        .mockResolvedValueOnce([{ username: 'charlie', count: 2 }])
        .mockResolvedValueOnce([]),
    });
    const messages = await buildStatText(db, cfg);
    const last = messages.at(-1) as string;
    expect(last).toContain('Лидеры 20%:');
    expect(last).toContain('@alice (5)');
    expect(last).toContain('Лидеры Цена первой волны:');
    expect(last).not.toContain('Лидеры Минимальная цена:');
  });

  it('разделяет footer в отдельное сообщение при превышении 4000 символов', async () => {
    const longName = 'a'.repeat(300);
    const topUsers = Array.from({ length: 7 }, (_, i) => ({
      username: longName,
      count: 7 - i,
    }));
    const db = mockDb({
      getClaimStats: vi
        .fn()
        .mockResolvedValue([
          { username: 'user1', user_id: 1, claim_count: 1, code_type: 'percent20' },
        ]),
      getUsedTypeIds: vi.fn().mockResolvedValue(['percent20', 'first_wave_price', 'minimal_price']),
      getSummaryStats: vi.fn().mockResolvedValue([]),
      getTopUsers: vi
        .fn()
        .mockResolvedValueOnce(topUsers)
        .mockResolvedValueOnce(topUsers)
        .mockResolvedValueOnce(topUsers),
      getArchivedCount: vi.fn().mockResolvedValue(0),
    });
    const messages = await buildStatText(db, cfg);
    expect(messages.length).toBe(2);
    expect(messages[0]).toContain('Статистика');
    expect(messages[1]).toContain('Лидеры 20%:');
    expect(messages[1]).toContain('Лидеры Цена первой волны:');
    expect(messages[1]).toContain('Лидеры Минимальная цена:');
    expect(messages[1]).toContain(`@${longName}`);
  });
});
