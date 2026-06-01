/**
 * @vitest-environment node
 * @see src/logic.ts — canClaim, authenticateUser, issueCode, parseTicketscloud,
 *                       getAvailableDiscountTypes, parseAmount, buildStatText
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockConfig, mockDb, mockPerson } from '../helpers';
import {
  canClaim,
  authenticateUser,
  issueCode,
  parseTicketscloud,
  loadPromocodes,
  getAvailableDiscountTypes,
  parseAmount,
  buildStatText,
  formatStatsTable,
} from '../../src/logic';
import type { AgreemodClient } from '../../src/agreemod';
import { AgreemodError } from '../../src/agreemod';

// ============================================================================
// canClaim
// ============================================================================

describe('canClaim', () => {
  const typeId = 'percentage';
  const person = mockPerson('volunteer');
  const db = mockDb();
  const cfg = mockConfig();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('отклоняет если limits[typeId] === 0', async () => {
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: 5, percentage: 0, first_wave_price: 0, minimal_price: 0 } },
    });
    expect(await canClaim(person, typeId, cfg, db)).toBe(false);
  });

  it('пропускает если limits[typeId] === -1', async () => {
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 } },
    });
    expect(await canClaim(person, typeId, cfg, db)).toBe(true);
  });

  it('отклоняет если исчерпан общий лимит', async () => {
    const d = mockDb({ getTotalClaimed: vi.fn().mockResolvedValue(5) });
    expect(await canClaim(person, typeId, cfg, d)).toBe(false);
  });

  it('отклоняет если исчерпан лимит на тип', async () => {
    const d = mockDb({ getTotalClaimed: vi.fn().mockResolvedValue(1), getClaimedByType: vi.fn().mockResolvedValue(3) });
    expect(await canClaim(person, typeId, cfg, d)).toBe(false);
  });

  it('пропускает для org с безлимитом', async () => {
    expect(await canClaim(mockPerson('org'), 'first_wave_price', cfg, db)).toBe(true);
  });

  it('возвращает false если нет лимитов для роли', async () => {
    const p = { userId: 1, username: 'x', name: 'X', role: 'org' as const };
    const cfg2 = mockConfig({ limits: {} as never });
    expect(await canClaim(p, 'percentage', cfg2, db)).toBe(false);
  });

  it('возвращает false если typeId отсутствует в лимитах', async () => {
    expect(await canClaim(person, 'nonexistent', cfg, db)).toBe(false);
  });
});

// ============================================================================
// getAvailableDiscountTypes
// ============================================================================

describe('getAvailableDiscountTypes', () => {
  it('возвращает типы с ненулевым лимитом для volunteer', () => {
    const result = getAvailableDiscountTypes(mockPerson('volunteer'), mockConfig());
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('percentage');
  });

  it('возвращает все типы для org', () => {
    expect(getAvailableDiscountTypes(mockPerson('org'), mockConfig())).toHaveLength(3);
  });

  it('возвращает пустой массив если все лимиты 0', () => {
    const cfg = mockConfig({
      limits: { ...mockConfig().limits, volunteer: { total: 0, percentage: 0, first_wave_price: 0, minimal_price: 0 } },
    });
    expect(getAvailableDiscountTypes(mockPerson('volunteer'), cfg)).toHaveLength(0);
  });
});

// ============================================================================
// parseTicketscloud
// ============================================================================

describe('parseTicketscloud', () => {
  it('парсит sample.xlsx с фиксированными кодами', async () => {
    const fs = await import('node:fs');
    const buffer = fs.readFileSync('tests/promocodes-fixed.xlsx').buffer as ArrayBuffer;
    const result = await parseTicketscloud(buffer, 'xlsx', 20000);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows[0].code).toBe('abyrvalg');
    expect(result.rows[0].amount).toBe(10200);
  });

  it('парсит sample.xlsx с процентными кодами', async () => {
    const fs = await import('node:fs');
    const buffer = fs.readFileSync('tests/promocodes-percent.xlsx').buffer as ArrayBuffer;
    const result = await parseTicketscloud(buffer, 'xlsx', 20000);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows[0]).toBeDefined();
    expect(result.rows[0].amount).toBe(20); // 0.2 * 100
  });

  it('выбрасывает ошибку при превышении лимита', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Код', 'Скидка'], ['C1', 100]]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    await expect(parseTicketscloud(buf.buffer, 'xlsx', 0)).rejects.toThrow('Слишком много кодов');
  });

  it('возвращает пустой результат для файла без данных', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Код', 'Скидка']]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTicketscloud(buf.buffer, 'xlsx', 20000);
    expect(result.rows).toHaveLength(0);
  });

  it('возвращает skipped строки при невалидной скидке', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([['Код', 'Скидка'], ['C1', 'abc'], ['C2', 100], ['C3', 200]]),
      'Sheet1'
    );
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTicketscloud(buf.buffer, 'xlsx', 20000);
    expect(result.rows).toHaveLength(2);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toContain('Строка 2'); // i=1, строка 2
  });

  it('парсит CSV с кодами', async () => {
    const csv = 'Код,Скидка\nC1,0.2\nC2,500\n';
    const buffer = new TextEncoder().encode(csv).buffer;
    const result = await parseTicketscloud(buffer, 'csv', 20000);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].amount).toBe(20); // 0.2 → 20
    expect(result.rows[1].amount).toBe(500);
  });

  it('пропускает пустые строки в CSV', async () => {
    const csv = 'Код,Скидка\nC1,100\n\nC2,200\n';
    const buffer = new TextEncoder().encode(csv).buffer;
    const result = await parseTicketscloud(buffer, 'csv', 20000);
    expect(result.rows).toHaveLength(2);
  });

  it('возвращает пустой результат для листа без данных', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await parseTicketscloud(buf.buffer, 'xlsx', 20000);
    expect(result.rows).toHaveLength(0);
  });
});

// ============================================================================
// parseAmount
// ============================================================================

describe('parseAmount', () => {
  it('возвращает 800 для строки "800"', () => { expect(parseAmount('800')).toBe(800); });
  it('возвращает 20 для строки "0.2"', () => { expect(parseAmount('0.2')).toBe(20); });
  it('возвращает 50 для строки "0.5"', () => { expect(parseAmount('0.5')).toBe(50); });
  it('возвращает null для "abc"', () => { expect(parseAmount('abc')).toBeNull(); });
});

// ============================================================================
// formatStatsTable
// ============================================================================

describe('formatStatsTable', () => {
  it('форматирует таблицу статистики', () => {
    const result = formatStatsTable([
      { type_id: 'percentage', buttonText: '20%', total: 100, free: 45, used: 55 },
    ]);
    expect(result).toContain('20%');
    expect(result).toContain('100');
    expect(result).toContain('45');
    expect(result).toContain('55');
  });
});

// ============================================================================
// parseAmount — digits extraction fallback
// ============================================================================

describe('parseAmount digits fallback', () => {
  it('извлекает цифры из "100руб"', () => {
    expect(parseAmount('100руб')).toBe(100);
  });

  it('извлекает цифры из "50%скидка"', () => {
    expect(parseAmount('50%скидка')).toBe(50);
  });

  it('возвращает null для строки без цифр', () => {
    expect(parseAmount('abc')).toBeNull();
  });

  it('обрабатывает запятую в числе с текстом', () => {
    expect(parseAmount('0,5 процента')).toBe(50);
  });

  it('извлекает цифры когда parseFloat возвращает NaN (abc123)', () => {
    expect(parseAmount('abc123')).toBe(123);
  });
});

// ============================================================================
// loadPromocodes
// ============================================================================

describe('loadPromocodes', () => {
  const userId = 123;
  const typeId = 'first_wave_price';

  it('загружает коды и возвращает успех', async () => {
    const db = mockDb();
    const result = await loadPromocodes(
      { rows: [{ code: 'C1', amount: 100 }, { code: 'C2', amount: 200 }], skipped: [] },
      userId, typeId, db
    );
    expect(result.success).toBe(true);
    expect(result.loaded).toBe(2);
    expect(db.loadPromocodes).toHaveBeenCalledWith(
      [{ code: 'C1', amount: 100 }, { code: 'C2', amount: 200 }], userId, typeId
    );
  });

  it('возвращает неудачу при пустых строках', async () => {
    const db = mockDb();
    const result = await loadPromocodes(
      { rows: [], skipped: [] }, userId, typeId, db
    );
    expect(result.success).toBe(false);
    expect(result.loaded).toBe(0);
    expect(db.loadPromocodes).not.toHaveBeenCalled();
  });

  it('возвращает неудачу при ошибке БД', async () => {
    const db = mockDb({ loadPromocodes: vi.fn().mockRejectedValue(new Error('DB error')) });
    const result = await loadPromocodes(
      { rows: [{ code: 'C1', amount: 100 }], skipped: [] },
      userId, typeId, db
    );
    expect(result.success).toBe(false);
    expect(result.loaded).toBe(0);
  });

  it('передаёт skipped строки в результат', async () => {
    const db = mockDb();
    const result = await loadPromocodes(
      { rows: [{ code: 'C1', amount: 100 }], skipped: ['Строка 2: ошибка'] },
      userId, typeId, db
    );
    expect(result.success).toBe(true);
    expect(result.skipped).toEqual(['Строка 2: ошибка']);
  });
});

// ============================================================================
// buildStatText
// ============================================================================

describe('buildStatText', () => {
  it('возвращает "нет выданных промокодов" при пустой статистике', async () => {
    const db = mockDb({ getClaimStats: vi.fn().mockResolvedValue([]) });
    const result = await buildStatText(db, mockConfig());
    expect(result).toEqual(['Статистика\n\nНет выданных промокодов.']);
  });

  it('форматирует статистику с одним чанком (≤20 строк)', async () => {
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue([
        { username: 'alice', user_id: 1, claim_count: 5, code_type: 'percentage' },
        { username: 'bob', user_id: 2, claim_count: 3, code_type: 'first_wave_price' },
      ]),
      getTypeStats: vi.fn().mockResolvedValue([
        { type_id: 'percentage', total: 100, free: 45, used: 55 },
        { type_id: 'first_wave_price', total: 50, free: 50, used: 0 },
      ]),
      getTopUsers: vi.fn().mockResolvedValue([
        { username: 'alice', count: 5 },
      ]),
    });
    const result = await buildStatText(db, mockConfig());
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('Статистика');
    expect(result[0]).toContain('alice');
    expect(result[0]).toContain('Лидеры 20%: @alice (5)');
  });

  it('разбивает на несколько чанков при >20 строк', async () => {
    const stats = Array.from({ length: 25 }, (_, i) => ({
      username: `user${i}`, user_id: i, claim_count: 1, code_type: 'percentage',
    }));
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue(stats),
      getTypeStats: vi.fn().mockResolvedValue([
        { type_id: 'percentage', total: 25, free: 0, used: 25 },
      ]),
      getTopUsers: vi.fn().mockResolvedValue([]),
    });
    const result = await buildStatText(db, mockConfig());
    expect(result.length).toBeGreaterThan(1);
    expect(result[0]).toContain('Статистика');
  });

  it('обрабатывает null-поля в статистике', async () => {
    const db = mockDb({
      getClaimStats: vi.fn().mockResolvedValue([
        { username: null, user_id: 1, claim_count: 1, code_type: null },
      ]),
      getTypeStats: vi.fn().mockResolvedValue([]),
    });
    const result = await buildStatText(db, mockConfig());
    expect(result).toHaveLength(1);
  });
});

// ============================================================================
// issueCode
// ============================================================================

describe('issueCode', () => {
  it('возвращает код при успешной выдаче', async () => {
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue({ code: 'PROMO123', id: 1 }) });
    const result = await issueCode(mockPerson(), 'percentage', db);
    expect(result).toBe('PROMO123');
  });

  it('возвращает null если свободных кодов нет', async () => {
    const db = mockDb({ claimAndGetCode: vi.fn().mockResolvedValue(null) });
    const result = await issueCode(mockPerson(), 'percentage', db);
    expect(result).toBeNull();
  });
});

// ============================================================================
// authenticateUser
// ============================================================================

describe('authenticateUser', () => {
  const mockAgreemod = (overrides: Partial<AgreemodClient> = {}): AgreemodClient => ({
    getPerson: vi.fn(),
    ...overrides,
  });

  it('возвращает noUsername при пустом username', async () => {
    const result = await authenticateUser('', 'Test', 1, mockConfig(), mockAgreemod());
    expect(result.errorText).toBeDefined();
    expect(result.person).toBeNull();
  });

  it('пропускает админа без проверки Agreemod', async () => {
    const cfg = mockConfig({ admins: ['admin'] });
    const agreemod = mockAgreemod();
    const result = await authenticateUser('admin', 'Admin', 1, cfg, agreemod);
    expect(result.person).toBeDefined();
    expect(result.person?.role).toBe('org');
    expect(result.person?.name).toContain('[admin]');
    expect(agreemod.getPerson).not.toHaveBeenCalled();
  });

  it('возвращает org при успешном ответе API (организатор)', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: 'http://test' });
    const agreemod = mockAgreemod({
      getPerson: vi.fn().mockResolvedValue({
        uuid: '123', nickname: 'orguser', name: 'Org', lastname: '',
        telegram: 'orguser', email: null, second_email: null, phone_number: null,
        role: 'организатор', volunteer: [], organize: [],
      }),
    });
    const result = await authenticateUser('orguser', 'Org', 1, cfg, agreemod);
    expect(result.person?.role).toBe('org');
    expect(result.person?.name).toContain('[организатор]');
  });

  it('возвращает volunteer при ответе API (волонтёр без HR)', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: 'http://test' });
    const agreemod = mockAgreemod({
      getPerson: vi.fn().mockResolvedValue({
        uuid: '123', nickname: 'voluser', name: 'Vol', lastname: '',
        telegram: 'voluser', email: null, second_email: null, phone_number: null,
        role: 'волонтёр', volunteer: ['OTHER'], organize: [],
      }),
    });
    const result = await authenticateUser('voluser', 'Vol', 1, cfg, agreemod);
    expect(result.person?.role).toBe('volunteer');
  });

  it('повышает волонтёра до HR через hardcoded fallback', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: 'http://test', hrList: ['hruser'] });
    const agreemod = mockAgreemod({
      getPerson: vi.fn().mockResolvedValue({
        uuid: '123', nickname: 'hruser', name: 'HR', lastname: '',
        telegram: 'hruser', email: null, second_email: null, phone_number: null,
        role: 'волонтёр', volunteer: [], organize: [],
      }),
    });
    const result = await authenticateUser('hruser', 'HR', 1, cfg, agreemod);
    expect(result.person?.role).toBe('hr');
  });

  it('отклоняет при неизвестной роли от API', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: 'http://test' });
    const agreemod = mockAgreemod({
      getPerson: vi.fn().mockResolvedValue({
        uuid: '123', nickname: 'unknown', name: 'X', lastname: '',
        telegram: 'unknown', email: null, second_email: null, phone_number: null,
        role: null, volunteer: [], organize: [],
      }),
    });
    const result = await authenticateUser('unknown', 'X', 1, cfg, agreemod);
    expect(result.errorText).toBeDefined();
    expect(result.person).toBeNull();
  });

  it('отклоняет при отсутствии пользователя в API', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: 'http://test' });
    const agreemod = mockAgreemod({
      getPerson: vi.fn().mockResolvedValue(null),
    });
    const result = await authenticateUser('nobody', 'N', 1, cfg, agreemod);
    expect(result.errorText).toBeDefined();
    expect(result.person).toBeNull();
  });

  it('использует hardcoded fallback при ошибке Agreemod', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: 'http://test', orgList: ['fallback_user'] });
    const agreemod = mockAgreemod({
      getPerson: vi.fn().mockRejectedValue(new Error('Network error')),
    });
    const result = await authenticateUser('fallback_user', 'F', 1, cfg, agreemod);
    expect(result.person?.role).toBe('org');
  });

  it('использует hardcoded fallback когда API не настроен', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: '', orgList: ['hardcoded_org'] });
    const result = await authenticateUser('hardcoded_org', 'H', 1, cfg, mockAgreemod());
    expect(result.person?.role).toBe('org');
  });

  it('возвращает userNotFound когда не найден нигде', async () => {
    const cfg = mockConfig({ admins: [], agreemodUrl: '' });
    const result = await authenticateUser('stranger', 'S', 1, cfg, mockAgreemod());
    expect(result.errorText).toBeDefined();
    expect(result.person).toBeNull();
  });
});